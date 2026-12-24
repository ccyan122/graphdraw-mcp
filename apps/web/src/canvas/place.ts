import {
  applyTx, createWorkflow, descendantsOf, displaySize, GROUP_PADDING, growToFit, layoutOp, newId,
  type GraphNode, type Op, type State, type Workflow,
} from "@graph-draw/shared-schema";

type Point = { x: number; y: number };
export interface Move { id: string; /** 현재 부모 기준 좌표 */ position: Point }

export function absolutePosition(state: State, id: string | null): Point {
  const at = { x: 0, y: 0 };
  for (let p = id; p !== null; ) {
    const node = state.get(p)!;
    at.x += node.position.x;
    at.y += node.position.y;
    p = node.parentId;
  }
  return at;
}

/** 노드 중심점을 포함하는 가장 안쪽의 펼친 그룹 */
export function dropTarget(state: State, id: string, moving: ReadonlySet<string>): string | null {
  const node = state.get(id)!;
  const at = absolutePosition(state, id);
  const size = displaySize(node);
  const center = { x: at.x + size.width / 2, y: at.y + size.height / 2 };
  const excluded = descendantsOf([...state.values()], id).add(id);
  let best: string | null = null;
  let bestDepth = -1;
  for (const group of state.values()) {
    if (group.type !== "group" || excluded.has(group.id) || moving.has(group.id)) continue;
    let depth = 0;
    let visible = !group.collapsed;
    for (let p = group.parentId; p !== null && visible; depth++) {
      const parent = state.get(p)!;
      visible = parent.type === "group" && !parent.collapsed;
      p = parent.parentId;
    }
    if (!visible || depth < bestDepth) continue;
    const g = absolutePosition(state, group.id);
    if (center.x < g.x || center.y < g.y || center.x > g.x + group.size.width || center.y > g.y + group.size.height) continue;
    best = group.id;
    bestDepth = depth;
  }
  return best;
}

/** 끌어 놓은 노드들의 새 부모와 좌표. 화면상 위치는 그룹 여백을 침범할 때만 달라진다 */
export function placeOps(doc: Workflow, dragged: readonly Move[]): Op[] {
  const state: State = new Map(doc.nodes.map((n) => [n.id, n]));
  const moves = dragged.filter((m) => state.has(m.id)); // 끄는 동안 다른 곳에서 지웠을 수 있다
  const moving = new Set(moves.map((m) => m.id));
  for (const { id, position } of moves) state.set(id, { ...state.get(id)!, position });

  const ops = moves.flatMap(({ id }): Op[] => {
    // 함께 끌린 그룹의 자식은 그룹을 따라가므로 따로 처리하지 않는다
    for (let p = state.get(id)!.parentId; p !== null; p = state.get(p)!.parentId) if (moving.has(p)) return [];
    const before = doc.nodes.find((n) => n.id === id)!;
    const parentId = dropTarget(state, id, moving);
    const at = absolutePosition(state, id);
    const origin = absolutePosition(state, parentId);
    let [x, y] = [Math.round(at.x - origin.x), Math.round(at.y - origin.y)];
    if (parentId !== null) {
      x = Math.max(x, GROUP_PADDING.left);
      y = Math.max(y, GROUP_PADDING.top);
    }
    if (parentId === before.parentId && x === before.position.x && y === before.position.y) return [];
    return [{ op: "node.place", id, parentId, position: { x, y } }];
  });
  return withGrowth(doc, ops);
}

/** 고른 노드와 그 자손, 그 사이의 엣지만 담은 문서. ID는 그대로 두고 맨 바깥 노드는 캔버스 좌표로 바꾼다 */
export function copyNodes(doc: Workflow, ids: readonly string[]): Workflow {
  const copied = new Set(ids);
  for (const id of ids) for (const child of descendantsOf(doc.nodes, id)) copied.add(child);
  const state: State = new Map(doc.nodes.map((n) => [n.id, n]));
  return createWorkflow({
    nodes: doc.nodes.filter((n) => copied.has(n.id)).map((n) => (
      n.parentId !== null && copied.has(n.parentId) ? n : { ...n, parentId: null, position: absolutePosition(state, n.id) }
    )),
    edges: doc.edges.filter((e) => copied.has(e.source) && copied.has(e.target)),
  });
}

/**
 * copyNodes의 결과를 by만큼 옮겨 새 ID로 넣는다. roots는 새로 선택할 노드.
 * 끌어 놓을 때처럼 그 자리의 그룹에 들어간다. 단, 그룹은 겹쳐 놓인 원본이나
 * 먼저 붙인 사본 안으로 들어가지 않도록 자기보다 큰 그룹에만 넣는다.
 */
export function pasteOps(doc: Workflow, copied: Workflow, by: Point): { ops: Op[]; roots: string[] } {
  const state: State = new Map(doc.nodes.map((n) => [n.id, n]));
  const idOf = new Map(copied.nodes.map((n) => [n.id, newId()]));
  const adds: Op[] = [];
  const moves: Move[] = [];
  const roots: string[] = [];
  const largerGroupAt = (group: GraphNode) => {
    const tooSmall = doc.nodes.filter((n) => n.size.width <= group.size.width || n.size.height <= group.size.height);
    return dropTarget(new Map(state).set(group.id, group), group.id, new Set(tooSmall.map((n) => n.id)));
  };
  const add = (node: GraphNode, parentId: string | null, position: Point) => {
    const id = idOf.get(node.id)!;
    adds.push({ op: "node.add", node: { ...node, id, parentId, position } });
    // 부모가 먼저 있어야 자식을 넣을 수 있다
    for (const child of copied.nodes) if (child.parentId === node.id) add(child, id, child.position);
    return id;
  };
  for (const node of copied.nodes) {
    if (node.parentId !== null) continue;
    const at = { x: Math.round(node.position.x + by.x), y: Math.round(node.position.y + by.y) };
    const parentId = node.type === "group" ? largerGroupAt({ ...node, id: idOf.get(node.id)!, position: at }) : null;
    const origin = absolutePosition(state, parentId);
    const id = add(node, parentId, parentId === null ? at : {
      x: Math.max(Math.round(at.x - origin.x), GROUP_PADDING.left), y: Math.max(Math.round(at.y - origin.y), GROUP_PADDING.top),
    });
    roots.push(id);
    if (node.type !== "group") moves.push({ id, position: at });
  }
  adds.push(...copied.edges.map((edge): Op => ({
    op: "edge.add", edge: { ...edge, id: newId(), source: idOf.get(edge.source)!, target: idOf.get(edge.target)! },
  })));
  const grown = withGrowth(doc, adds);
  const result = applyTx(doc, grown);
  return { ops: result.ok ? [...grown, ...placeOps(result.doc, moves)] : grown, roots }; // 거부 사유는 dispatch가 알린다
}

/** ops를 적용한 뒤 자식이 넘치게 된 조상 그룹을 늘리는 Op을 덧붙인다 */
export function withGrowth(doc: Workflow, ops: Op[]): Op[] {
  const result = applyTx(doc, ops);
  if (!result.ok) return ops; // 거부 사유는 dispatch가 알린다
  const state: State = new Map(result.doc.nodes.map((n) => [n.id, n]));
  for (const op of ops) {
    const id = op.op === "node.place" || op.op === "node.update" ? op.id : op.op === "node.add" ? op.node.id : null;
    if (id === null) continue;
    for (let p = state.get(id)?.parentId ?? null; p !== null && growToFit(state, p); ) p = state.get(p)!.parentId;
  }
  return [...ops, ...layoutOp(result.doc, state)];
}
