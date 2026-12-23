import {
  applyTx, createEdge, createNode, DEFAULT_SIZE, expandGroup, layoutGraph,
  settledOps, type GraphNode, type Op, type Workflow,
} from "@graph-draw/shared-schema";
import type { ReactFlowInstance } from "@xyflow/react";
import ELK from "elkjs/lib/elk-api.js";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";
import { placeOps, withGrowth } from "./canvas/place.ts";
import type { FlowEdge, FlowNode } from "./canvas/toFlow.ts";
import { parseWorkflow } from "./persist.ts";
import { dispatch, notify, setEditing, useStore, type Editing } from "./store.ts";

const elk = new ELK({ workerUrl: elkWorkerUrl });
const { getState } = useStore;

/** Canvas가 준비되면 채운다. 화면 좌표 변환과 화면 맞춤에만 쓴다 */
let flow: ReactFlowInstance<FlowNode, FlowEdge> | null = null;
export const flowInstance = () => flow;
export const setFlowInstance = (instance: typeof flow) => { flow = instance; };

export function fitView(): void {
  // 방금 바뀐 노드가 React Flow에 반영된 다음 프레임에 맞춘다
  requestAnimationFrame(() => {
    const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200;
    void flow?.fitView({ padding: "12%", maxZoom: 1, duration });
  });
}

/** 화면 좌표를 중심으로 노드를 만든다. 좌표가 없으면 화면 한가운데 */
export function addNode(type: GraphNode["type"], screen?: { x: number; y: number }): void {
  if (!flow) return;
  const { doc } = getState();
  const canvas = document.querySelector(".react-flow")!.getBoundingClientRect();
  const center = flow.screenToFlowPosition(screen ?? { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 });
  const size = DEFAULT_SIZE[type];
  const position = { x: Math.round(center.x - size.width / 2), y: Math.round(center.y - size.height / 2) };
  // 버튼을 연달아 눌러도 정확히 포개지지 않게 한다
  while (doc.nodes.some((n) => n.parentId === null && n.position.x === position.x && n.position.y === position.y)) {
    position.x += 24;
    position.y += 24;
  }
  const node = createNode({ type, label: NODE_NAMES[type], position });
  const added = { ...doc, nodes: [...doc.nodes, node] };
  if (dispatch([{ op: "node.add", node }, ...placeOps(added, [{ id: node.id, position }])], [node.id])) {
    setEditing({ kind: "node", id: node.id, field: "label" });
  }
}

export const NODE_NAMES: Record<GraphNode["type"], string> = {
  process: "프로세스", decision: "조건", database: "데이터베이스", service: "서비스", note: "메모", group: "그룹",
};

export function connect(source: string, target: string): void {
  const edge = createEdge({ source, target });
  dispatch([{ op: "edge.add", edge }], [edge.id]);
}

/** 그룹은 자식을 남기고 지운다. cascade면 자식까지 지운다 */
export function deleteSelected(cascade: boolean): void {
  const { nodes, edges, doc } = getState();
  const selected = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
  const parentOf = new Map(doc.nodes.map((n) => [n.id, n.parentId]));
  const underSelected = (id: string) => {
    for (let p = parentOf.get(id) ?? null; p !== null; p = parentOf.get(p) ?? null) if (selected.has(p)) return true;
    return false;
  };
  const bundles = edges.filter((e) => e.selected && e.data!.projected.members.length > 1);
  const ops: Op[] = [
    ...edges.filter((e) => e.selected && !bundles.includes(e)).map((e): Op => ({ op: "edge.delete", id: e.id })),
    ...[...selected]
      .filter((id) => !(cascade && underSelected(id)))
      .map((id): Op => ({ op: "node.delete", id, children: cascade ? "cascade" : "promote" })),
  ];
  if (ops.length > 0) dispatch(ops, []);
  // 범위로 노드를 선택하면 연결된 묶음도 함께 선택되므로, 묶음만 지우려 했을 때 알린다
  if (bundles.length > 0 && ops.length === 0) notify("묶인 엣지는 그룹을 펼치거나 오른쪽 목록에서 하나씩 삭제할 수 있습니다.");
}

export async function toggleGroup(id: string): Promise<void> {
  const group = getState().doc.nodes.find((n) => n.id === id);
  if (group?.type !== "group") return;
  if (!group.collapsed) dispatch([{ op: "node.update", id, patch: { collapsed: true } }]);
  else await compute((doc) => expandGroup(elk, doc, id));
}

export async function autoLayout(groupId?: string): Promise<void> {
  if (await compute((doc) => layoutGraph(elk, doc, groupId === undefined ? {} : { groupId })) && groupId === undefined) fitView();
}

async function compute(run: (doc: Workflow) => Promise<Op[]>): Promise<boolean> {
  const { canvasKey } = getState();
  try {
    const ops = await settledOps(() => getState().doc, run);
    return getState().canvasKey === canvasKey && dispatch(ops);
  } catch (error) {
    if (getState().canvasKey !== canvasKey) return false; // 계산하는 동안 다른 탭으로 옮겼다
    console.error(error);
    notify("배치를 계산하지 못했습니다.");
    return false;
  }
}

export function resizeNode(id: string, size: { width: number; height: number }): void {
  const rounded = { width: Math.round(size.width), height: Math.round(size.height) };
  dispatch(withGrowth(getState().doc, [{ op: "node.update", id, patch: { size: rounded } }]));
}

export function readText({ kind, id, field }: Editing): string {
  const { doc } = getState();
  const value = (kind === "node" ? doc.nodes : doc.edges).find((item) => item.id === id)?.[field] ?? "";
  return typeof value === "string" ? value : value.join(", ");
}

export function writeText(target: Editing, raw: string): void {
  const { kind, id, field } = target;
  const value = field === "tags" ? parseTags(raw) : raw.trim();
  if (readText(target) === (typeof value === "string" ? value : value.join(", "))) return;
  dispatch([{ op: `${kind}.update`, id, patch: { [field]: value } }]);
}

const parseTags = (raw: string) =>
  [...new Set(raw.split(/[,\n]/).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);

export const saveFile = () => downloadWorkflow(getState().doc);

export function downloadWorkflow(doc: Workflow): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
  const name = doc.title.replace(/[\\/:*?"<>|]/g, "-");
  Object.assign(document.createElement("a"), { href: url, download: `${name}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function openFile(file: File): Promise<void> {
  const { canvasKey } = getState();
  const doc = parseWorkflow(await file.text());
  if (!doc) notify(`"${file.name}"은(는) 이 편집기의 워크플로우 파일이 아닙니다.`);
  else replaceDoc(doc, canvasKey);
}

/** 파일을 읽거나 정렬하는 동안 탭이 바뀌었으면 그 탭을 덮어쓰지 않는다 */
function replaceDoc(doc: Workflow, canvasKey: number): void {
  if (getState().canvasKey !== canvasKey) return;
  if (dispatch([{ op: "doc.replace", doc }], [])) fitView();
}

export async function openSample(): Promise<void> {
  const { canvasKey } = getState();
  const { sample } = await import("./sample.ts");
  const doc = sample();
  const result = applyTx(doc, await layoutGraph(elk, doc));
  if (result.ok) replaceDoc(result.doc, canvasKey);
}
