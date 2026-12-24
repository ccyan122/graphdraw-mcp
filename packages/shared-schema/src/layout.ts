import type { ELK, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import type { Op } from "./ops.ts";
import { projectGraph, type ProjectedEdge } from "./project.ts";
import { descendantsOf } from "./reduce.ts";
import { COLLAPSED_SIZE, type GraphNode, type Size, type Workflow } from "./schema.ts";

/** 웹은 workerUrl을 지정한 인스턴스를, 허브는 기본 인스턴스를 넘긴다 */
export type Layouter = Pick<ELK, "layout">;

/** 그룹 안쪽 여백. 위쪽은 헤더 높이를 포함한다 */
export const GROUP_PADDING = { top: 64, left: 24, bottom: 24, right: 24 };

/** ELK는 간격을 하위 그룹에 물려주지 않으므로 그룹마다 지정한다 */
const SPACING = {
  "elk.spacing.nodeNode": "48",
  "elk.layered.spacing.nodeNodeBetweenLayers": "88",
};
const LAYERED = (direction: Workflow["direction"]) => ({
  "elk.algorithm": "layered",
  "elk.direction": direction,
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.edgeRouting": "ORTHOGONAL",
  ...SPACING,
});
const PADDING = {
  "elk.padding": `[top=${GROUP_PADDING.top},left=${GROUP_PADDING.left},bottom=${GROUP_PADDING.bottom},right=${GROUP_PADDING.right}]`,
};
/** 밀어낸 형제와의 간격 */
const PUSH_GAP = 24;

/** 전체 또는 그룹 하나의 내부를 정렬한다. 접힌 그룹 안의 좌표는 건드리지 않는다. */
export async function layoutGraph(
  elk: Layouter,
  doc: Workflow,
  options: { groupId?: string; direction?: Workflow["direction"] } = {},
): Promise<Op[]> {
  const { groupId, direction = doc.direction } = options;
  const layoutOptions = LAYERED(direction);
  const state = new Map(doc.nodes.map((n) => [n.id, n]));
  const scope = groupId === undefined ? null : requireGroup(state, groupId).id;

  // 접힌 그룹의 내부를 지정해 정렬할 때는 그 그룹과 조상만 펼친 것으로 보고 계산한다
  const open = new Set<string>();
  for (let p = scope; p !== null; p = state.get(p)!.parentId) open.add(p);
  const view = projectGraph({
    nodes: doc.nodes.map((n) => (n.type === "group" && open.has(n.id) ? { ...n, collapsed: false } : n)),
    edges: doc.edges,
  });
  const inScope = scope === null ? null : descendantsOf(doc.nodes, scope);
  const included = (id: string) => inScope === null || inScope.has(id);

  const root: ElkNode = {
    id: "layout:root", // 노드 ID에 쓸 수 없는 문자를 넣어 충돌을 막는다
    layoutOptions: scope === null ? layoutOptions : { ...layoutOptions, ...PADDING },
    children: [],
    edges: view.edges.filter((e) => included(e.source) && included(e.target)).map(toElkEdge),
  };
  const elkNodes = new Map<string, ElkNode>();
  for (const { node, displaySize, summary } of view.nodes) {
    if (!included(node.id)) continue;
    const isOpenGroup = node.type === "group" && summary === null;
    elkNodes.set(node.id, {
      id: node.id, ...displaySize,
      ...(isOpenGroup && { layoutOptions: { ...SPACING, ...PADDING }, children: [] }),
    });
  }
  if (elkNodes.size === 0) return [];
  for (const [id, elkNode] of elkNodes) {
    const parentId = state.get(id)!.parentId;
    (parentId === scope ? root : elkNodes.get(parentId!)!).children!.push(elkNode);
  }

  const result = await elk.layout(root);
  const read = (elkNode: ElkNode) => {
    for (const child of elkNode.children ?? []) {
      const node = state.get(child.id)!;
      state.set(child.id, {
        ...node,
        position: { x: Math.round(child.x!), y: Math.round(child.y!) },
        ...(child.children?.length && { size: ceilSize(child) }),
      });
      read(child);
    }
  };
  read(result);
  if (scope !== null) {
    const group = state.get(scope)!;
    state.set(scope, { ...group, size: ceilSize(result) });
    makeRoom(state, scope, displaySize(group));
  }
  return layoutOp(doc, state);
}

/**
 * 그룹을 펼친다. 내부 배치는 그대로 두고, 형제와 겹칠 때만 형제를 밀어낸다.
 * 접는 동작은 주변을 움직이지 않으므로 node.update 하나로 충분하다.
 */
export function expandGroup(doc: Workflow, groupId: string): Op[] {
  const state = new Map(doc.nodes.map((n) => [n.id, n]));
  const group = requireGroup(state, groupId);
  if (!group.collapsed) return [];
  state.set(groupId, { ...group, collapsed: false });
  // 접혀 있는 동안 자식이 추가되어 저장된 크기를 넘었을 수 있다
  growToFit(state, groupId);
  makeRoom(state, groupId, COLLAPSED_SIZE);
  return [{ op: "node.update", id: groupId, patch: { collapsed: false } }, ...layoutOp(doc, state)];
}

const MAX_ATTEMPTS = 3;

/**
 * 계산하는 동안 그래프의 구조가 바뀌면 새 문서로 다시 계산한다.
 * 계속 바뀌면 마지막 결과를 쓰며, 그사이 삭제되거나 옮겨진 노드는 layout.apply가 건너뛴다.
 */
export async function settledOps(read: () => Workflow, run: (doc: Workflow) => Promise<Op[]>): Promise<Op[]> {
  for (let attempt = 1; ; attempt++) {
    const doc = read();
    const ops = await run(doc);
    if (attempt === MAX_ATTEMPTS || structure(read()) === structure(doc)) return ops;
  }
}

const structure = ({ nodes, edges }: Workflow) => JSON.stringify([
  nodes.map((n) => [n.id, n.parentId, n.type === "group" && n.collapsed]),
  edges.map((e) => [e.id, e.source, e.target]),
]);

export type State = Map<string, GraphNode>;

/** 커진 그룹의 자리를 만든다. before는 커지기 전의 크기다. 부모도 커지면 한 단계씩 올라가며 반복한다. 접힌 그룹은 화면에서 커지지 않으므로 거기서 멈춘다. */
export function makeRoom(state: State, groupId: string, before: Size): void {
  let id = groupId;
  while (true) {
    const group = state.get(id)!;
    if (group.type === "group" && group.collapsed) return;
    const siblings = [...state.values()].filter((n) => n.parentId === group.parentId && n.id !== id);
    if (siblings.some((s) => overlaps(group, s))) pushAway(state, group, siblings, before);
    if (group.parentId === null) return;
    before = state.get(group.parentId)!.size;
    if (!growToFit(state, group.parentId)) return;
    id = group.parentId;
  }
}

/** 커진 그룹은 제자리에 두고, 원래 오른쪽에 있던 형제는 오른쪽으로, 나머지는 아래로만 민다. */
function pushAway(state: State, group: GraphNode, siblings: GraphNode[], before: Size): void {
  const right = siblings.filter((s) => s.position.x >= group.position.x + before.width);
  const blocked = right.filter((s) => overlaps(group, s)).map((s) => s.position.x);
  // 세로줄이 흐트러지지 않도록 오른쪽 형제는 모두 같은 거리만큼 민다
  const shift = blocked.length > 0 ? group.position.x + displaySize(group).width + PUSH_GAP - Math.min(...blocked) : 0;
  for (const s of right) state.set(s.id, { ...s, position: { ...s.position, x: s.position.x + shift } });

  const placed = [group];
  for (let node of siblings.map((s) => state.get(s.id)!).sort((a, b) => a.position.y - b.position.y)) {
    for (let hit; (hit = placed.find((p) => overlaps(p, node))); ) {
      node = { ...node, position: { ...node.position, y: hit.position.y + displaySize(hit).height + PUSH_GAP } };
    }
    placed.push(node);
    state.set(node.id, node);
  }
}

/** 자식이 모두 들어가도록 오른쪽과 아래로 늘린다. 줄이지는 않는다. */
export function growToFit(state: State, groupId: string): boolean {
  const group = state.get(groupId)!;
  let { width, height } = group.size;
  for (const child of state.values()) {
    if (child.parentId !== groupId) continue;
    const size = displaySize(child);
    width = Math.max(width, child.position.x + size.width + GROUP_PADDING.right);
    height = Math.max(height, child.position.y + size.height + GROUP_PADDING.bottom);
  }
  if (width === group.size.width && height === group.size.height) return false;
  state.set(groupId, { ...group, size: { width, height } });
  return true;
}

/** doc과 state의 좌표·크기 차이만 담은 Op */
export function layoutOp(doc: Workflow, state: State): Op[] {
  const entries = doc.nodes.flatMap((before) => {
    const { id, parentId, position, size } = state.get(before.id)!;
    const resized = size.width !== before.size.width || size.height !== before.size.height;
    const moved = position.x !== before.position.x || position.y !== before.position.y;
    return resized || moved ? [{ id, parentId, position, ...(resized && { size }) }] : [];
  });
  return entries.length > 0 ? [{ op: "layout.apply", entries }] : [];
}

function requireGroup(state: State, id: string) {
  const node = state.get(id);
  if (node?.type !== "group") throw new Error(`그룹이 아님: ${id}`);
  return node;
}

export function displaySize(node: GraphNode): Size {
  return node.type === "group" && node.collapsed ? COLLAPSED_SIZE : node.size;
}

function overlaps(a: GraphNode, b: GraphNode): boolean {
  const [p, q, s, t] = [a.position, b.position, displaySize(a), displaySize(b)];
  return p.x < q.x + t.width && q.x < p.x + s.width && p.y < q.y + t.height && q.y < p.y + s.height;
}

const ceilSize = (n: ElkNode): Size => ({ width: Math.ceil(n.width!), height: Math.ceil(n.height!) });

function toElkEdge(edge: ProjectedEdge): ElkExtendedEdge {
  const box = labelBox(edge);
  return {
    id: edge.id,
    sources: [edge.source],
    targets: [edge.target],
    ...(box && { labels: [{ text: edge.id, ...box }] }),
  };
}

// ponytail: 글자 폭 추정치. 브라우저 측정값과 어긋나 라벨이 겹치면 실측 크기를 넘기도록 바꾼다
function labelBox(edge: ProjectedEdge): Size | null {
  if (edge.members.length > 1) return { width: 28, height: 20 }; // 개수 배지
  const { label, subtext, tags } = edge.members[0]!;
  const lines = [...label.split("\n"), ...subtext.split("\n"), tags.join("  ")].filter((l) => l !== "");
  if (lines.length === 0) return null;
  // 한글과 한자는 라틴 문자의 약 두 배 폭이다
  const columns = Math.max(...lines.map((l) => [...l].reduce((n, c) => n + (c > "\u1100" ? 2 : 1), 0)));
  return { width: Math.min(columns * 8, 220) + 12, height: lines.length * 18 + 6 };
}
