import {
  applyTx, createEdge, createNode, DEFAULT_SIZE, displaySize, expandGroup, layoutGraph,
  settledOps, type GraphNode, type Op, type Workflow,
} from "@graph-draw/shared-schema";
import type { ReactFlowInstance } from "@xyflow/react";
import ELK from "elkjs/lib/elk-api.js";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";
import { absolutePosition, copyNodes, pasteOps, placeOps, withGrowth } from "./canvas/place.ts";
import type { FlowEdge, FlowNode } from "./canvas/toFlow.ts";
import { parseWorkflow } from "./persist.ts";
import { dispatch, notify, setEditing, syncFlow, useStore, type Editing } from "./store.ts";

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

function canvasCenter(): { x: number; y: number } {
  const { x, y, width, height } = document.querySelector(".react-flow")!.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
}

/** 보이는 노드와 정확히 포개지지 않으려면 오른쪽 아래로 옮겨야 하는 거리 */
function freeShift(positions: readonly { x: number; y: number }[]): number {
  const { doc, nodes } = getState();
  const state = new Map(doc.nodes.map((n) => [n.id, n]));
  const taken = nodes.map((n) => absolutePosition(state, n.id));
  let shift = 0;
  while (positions.some((p) => taken.some(({ x, y }) => Math.abs(x - p.x - shift) < 1 && Math.abs(y - p.y - shift) < 1))) shift += 24;
  return shift;
}

/** 화면 좌표를 중심으로 노드를 만든다. 좌표가 없으면 화면 한가운데 */
export function addNode(type: GraphNode["type"], screen?: { x: number; y: number }): void {
  if (!flow) return;
  const { doc } = getState();
  const center = flow.screenToFlowPosition(screen ?? canvasCenter());
  const size = DEFAULT_SIZE[type];
  const position = { x: Math.round(center.x - size.width / 2), y: Math.round(center.y - size.height / 2) };
  // 버튼을 연달아 눌러도 정확히 포개지지 않게 한다
  const shift = freeShift([position]);
  position.x += shift;
  position.y += shift;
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

export function selectAll(): void {
  syncFlow(getState().nodes.map((n) => n.id));
}

/** 선택한 노드를 클립보드에 넣을 글자로 바꾼다. 선택이 없으면 null */
export function copySelected(): string | null {
  const { doc, nodes } = getState();
  const ids = nodes.filter((n) => n.selected).map((n) => n.id);
  return ids.length > 0 ? JSON.stringify(copyNodes(doc, ids)) : null;
}

/** 원래 자리에서 조금 비켜 넣고, 그 자리가 화면 밖이면 화면 한가운데에 넣는다 */
export function paste(text: string): void {
  const copied = parseWorkflow(text);
  if (!flow || !copied) return;
  const roots = copied.nodes.filter((n) => n.parentId === null);
  if (roots.length === 0) return;
  const sizes = roots.map(displaySize);
  const middle = (axis: "x" | "y", side: "width" | "height") =>
    (Math.min(...roots.map((n) => n.position[axis])) + Math.max(...roots.map((n, i) => n.position[axis] + sizes[i]![side]))) / 2;
  const center = { x: middle("x", "width"), y: middle("y", "height") };
  const screen = flow.flowToScreenPosition(center);
  const { left, top, right, bottom } = document.querySelector(".react-flow")!.getBoundingClientRect();
  const visible = screen.x > left && screen.y > top && screen.x < right && screen.y < bottom;
  const goal = visible ? center : flow.screenToFlowPosition(canvasCenter());
  const by = { x: goal.x - center.x, y: goal.y - center.y };
  const shift = freeShift(roots.map(({ position: { x, y } }) => ({ x: x + by.x, y: y + by.y })));
  const { ops, roots: added } = pasteOps(getState().doc, copied, { x: by.x + shift, y: by.y + shift });
  dispatch(ops, added);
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

export function toggleGroup(id: string): void {
  const { doc } = getState();
  const group = doc.nodes.find((n) => n.id === id);
  if (group?.type !== "group") return;
  dispatch(group.collapsed ? expandGroup(doc, id) : [{ op: "node.update", id, patch: { collapsed: true } }]);
}

export async function autoLayout(groupId?: string): Promise<void> {
  if (await whileBusy(() => compute((doc) => layoutGraph(elk, doc, groupId === undefined ? {} : { groupId }))) && groupId === undefined) fitView();
}

/** 큰 그래프는 배치 계산이 몇 초 걸린다. 그동안 버튼을 막고 겹쳐 실행하지 않는다 */
async function whileBusy<T>(run: () => Promise<T>): Promise<T | undefined> {
  if (getState().busy) return undefined;
  useStore.setState({ busy: true });
  try {
    return await run();
  } finally {
    useStore.setState({ busy: false });
  }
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
  const { canvasKey, doc: before } = getState();
  const doc = parseWorkflow(await file.text());
  if (!doc) notify(`"${file.name}"은(는) 이 편집기의 워크플로우 파일이 아닙니다.`);
  else if (replaceDoc(doc, canvasKey) && before.nodes.length > 0) notify("파일을 열었습니다. Ctrl+Z를 누르면 이전 문서로 돌아갑니다.");
}

/** 파일을 읽거나 정렬하는 동안 탭이 바뀌었으면 그 탭을 덮어쓰지 않는다 */
function replaceDoc(doc: Workflow, canvasKey: number): boolean {
  if (getState().canvasKey !== canvasKey || !dispatch([{ op: "doc.replace", doc }], [])) return false;
  fitView();
  return true;
}

export const openSample = () => whileBusy(async () => {
  const { canvasKey } = getState();
  const { sample } = await import("./sample.ts");
  const doc = sample();
  const result = applyTx(doc, await layoutGraph(elk, doc));
  if (result.ok) replaceDoc(result.doc, canvasKey);
});
