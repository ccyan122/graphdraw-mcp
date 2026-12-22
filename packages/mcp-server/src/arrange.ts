import {
  applyTx, displaySize, GROUP_PADDING, growToFit, layoutOp, makeRoom,
  type Layouter, type Op, type State, type Workflow,
} from "@graph-draw/shared-schema";
import { Refusal } from "./hub.ts";

const GAP = 48;
const MIN_ROW = 312;

/**
 * ops에 자리 배치를 덧붙인다. loose 노드는 같은 그룹의 기존 노드 아래에 줄지어 놓고,
 * 내용이 넘치는 그룹은 키우며, 커진 그룹과 겹치는 이웃은 밀어낸다.
 */
export async function arrange(elk: Layouter, doc: Workflow, ops: Op[], loose: ReadonlySet<string>, touched: Iterable<string>): Promise<Op[]> {
  const result = applyTx(doc, ops);
  if (!result.ok) throw new Refusal(result.code, result.message);
  const state: State = new Map(result.doc.nodes.map((n) => [n.id, n]));
  const existing = new Set(doc.nodes.map((n) => n.id));

  const depth = (id: string | null) => {
    let n = 0;
    for (let p = id; p !== null; p = state.get(p)!.parentId) n++;
    return n;
  };
  const containers = new Set<string | null>();
  for (const id of touched) {
    if (state.get(id)!.type === "group") containers.add(id);
    for (let p = state.get(id)!.parentId; ; p = state.get(p)!.parentId) {
      containers.add(p);
      if (p === null) break;
    }
  }
  // 안쪽부터 처리해야 바깥에서 그룹의 최종 크기를 알 수 있다
  const grown: string[] = [];
  for (const container of [...containers].sort((a, b) => depth(b) - depth(a))) {
    placeBelow(state, container, loose);
    if (container !== null && growToFit(state, container) && existing.has(container)) grown.push(container);
  }
  for (const id of grown) {
    const group = state.get(id)!;
    if (group.type === "group" && !group.collapsed) await makeRoom(elk, state, id);
  }
  return [...ops, ...layoutOp(result.doc, state)];
}

function placeBelow(state: State, container: string | null, loose: ReadonlySet<string>): void {
  const children = [...state.values()].filter((n) => n.parentId === container);
  const waiting = children.filter((n) => loose.has(n.id));
  const settled = children.filter((n) => !loose.has(n.id));
  if (waiting.length === 0) return;
  const origin = container === null ? { x: 0, y: 0 } : { x: GROUP_PADDING.left, y: GROUP_PADDING.top };
  const left = settled.length > 0 && container === null ? Math.min(...settled.map((n) => n.position.x)) : origin.x;
  const right = Math.max(left, ...settled.map((n) => n.position.x + displaySize(n).width));
  const rowWidth = Math.max(MIN_ROW, right - left, Math.ceil(Math.sqrt(waiting.length)) * (200 + GAP));

  let x = left;
  let y = Math.max(origin.y, ...settled.map((n) => n.position.y + displaySize(n).height + GAP));
  let rowHeight = 0;
  for (const node of waiting) {
    const { width, height } = displaySize(node);
    if (x > left && x + width > left + rowWidth) {
      x = left;
      y += rowHeight + GAP;
      rowHeight = 0;
    }
    state.set(node.id, { ...node, position: { x: Math.round(x), y: Math.round(y) } });
    x += width + GAP;
    rowHeight = Math.max(rowHeight, height);
  }
}
