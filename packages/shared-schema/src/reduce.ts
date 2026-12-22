import type { Op } from "./ops.ts";
import type { ErrorCode } from "./protocol.ts";
import { MAX_EDGES, MAX_NODES, type GraphEdge, type GraphNode, type Workflow } from "./schema.ts";

export type TxResult =
  | { ok: true; doc: Workflow; /** 적용하면 원래 문서로 돌아가는 Op */ inverse: Op[] }
  | { ok: false; code: ErrorCode; message: string; opIndex: number };

class OpError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Op 묶음을 전부 적용하거나 전혀 적용하지 않는다. 입력 문서는 바꾸지 않는다.
 * revision과 updatedAt은 호출자가 관리하므로 그대로 둔다.
 * Op의 형태는 신뢰 경계에서 Zod로 이미 검증되었다고 가정한다.
 */
export function applyTx(doc: Workflow, ops: readonly Op[]): TxResult {
  const draft: Workflow = { ...doc, nodes: [...doc.nodes], edges: [...doc.edges] };
  const inverses: Op[][] = [];
  let opIndex = 0;
  try {
    for (const op of ops) {
      inverses.push(applyOp(draft, op));
      opIndex++;
    }
    opIndex = Math.max(0, ops.length - 1);
    if (draft.nodes.length > MAX_NODES || draft.edges.length > MAX_EDGES) {
      throw new OpError("LIMIT_EXCEEDED", `최대 노드 ${MAX_NODES}개, 엣지 ${MAX_EDGES}개`);
    }
  } catch (error) {
    if (!(error instanceof OpError)) throw error;
    return { ok: false, code: error.code, message: error.message, opIndex };
  }
  return { ok: true, doc: draft, inverse: inverses.reverse().flat() };
}

/** draft의 배열은 바꾸지만 원본과 공유하는 노드/엣지 객체는 새 객체로 교체한다 */
function applyOp(draft: Workflow, op: Op): Op[] {
  switch (op.op) {
    case "node.add": {
      assertNewId(draft, op.node.id);
      assertParent(draft, op.node.id, op.node.parentId);
      draft.nodes.splice(op.index ?? draft.nodes.length, 0, op.node);
      return [{ op: "node.delete", id: op.node.id, children: "promote" }];
    }
    case "node.update": {
      const i = indexOf(draft.nodes, op.id);
      const node = draft.nodes[i]!;
      if (node.type === "group" ? op.patch.type !== undefined : op.patch.collapsed !== undefined) {
        throw new OpError("TYPE_MISMATCH", `${node.type} 노드에 쓸 수 없는 변경: ${op.id}`);
      }
      const { next, previous } = patched(node, op.patch);
      draft.nodes[i] = next;
      return [{ op: "node.update", id: op.id, patch: previous }];
    }
    case "node.place": {
      const i = indexOf(draft.nodes, op.id);
      const { parentId, position } = draft.nodes[i]!;
      assertParent(draft, op.id, op.parentId);
      draft.nodes[i] = { ...draft.nodes[i]!, parentId: op.parentId, position: op.position };
      return [{ op: "node.place", id: op.id, parentId, position }];
    }
    case "node.delete":
      return deleteNode(draft, op.id, op.children);
    case "edge.add": {
      assertNewId(draft, op.edge.id);
      assertEnds(draft, op.edge);
      draft.edges.splice(op.index ?? draft.edges.length, 0, op.edge);
      return [{ op: "edge.delete", id: op.edge.id }];
    }
    case "edge.update": {
      const i = indexOf(draft.edges, op.id);
      const { next, previous } = patched(draft.edges[i]!, op.patch);
      assertEnds(draft, next);
      draft.edges[i] = next;
      return [{ op: "edge.update", id: op.id, patch: previous }];
    }
    case "edge.delete": {
      const i = indexOf(draft.edges, op.id);
      const [edge] = draft.edges.splice(i, 1);
      return [{ op: "edge.add", edge: edge!, index: i }];
    }
    case "layout.apply": {
      const at = new Map(draft.nodes.map((n, i) => [n.id, i]));
      const entries: typeof op.entries = [];
      for (const { id, parentId, position, size } of op.entries) {
        const i = at.get(id);
        const node = i === undefined ? undefined : draft.nodes[i]!;
        if (i === undefined || node?.parentId !== parentId) continue; // 계산 이후 구조가 바뀐 노드
        entries.push({ id, parentId, position: node.position, ...(size && { size: node.size }) });
        draft.nodes[i] = { ...node, position, ...(size && { size }) };
      }
      return [{ op: "layout.apply", entries: entries.reverse() }];
    }
    case "doc.update": {
      const { next, previous } = patched(draft, op.patch);
      Object.assign(draft, next);
      return [{ op: "doc.update", patch: previous }];
    }
    case "doc.replace": {
      const previous = { ...draft };
      const { revision, updatedAt } = draft;
      // 이후 Op가 배열을 바꾸므로 op.doc과 배열을 공유하지 않는다
      Object.assign(draft, op.doc, {
        nodes: [...op.doc.nodes], edges: [...op.doc.edges], revision, updatedAt,
      });
      return [{ op: "doc.replace", doc: previous }];
    }
  }
}

function deleteNode(draft: Workflow, id: string, children: "promote" | "cascade"): Op[] {
  const target = draft.nodes[indexOf(draft.nodes, id)]!;
  const doomed = new Set([id]);
  const moved: Op[] = [];

  if (children === "cascade") {
    for (const descendant of descendantsOf(draft.nodes, id)) doomed.add(descendant);
  } else {
    draft.nodes.forEach((node, i) => {
      if (node.parentId !== id) return;
      moved.push({ op: "node.place", id: node.id, parentId: id, position: node.position });
      draft.nodes[i] = {
        ...node,
        parentId: target.parentId,
        position: { x: node.position.x + target.position.x, y: node.position.y + target.position.y },
      };
    });
  }

  // 원래 순서대로 원래 자리에 되돌려 넣는다. 부모가 자식보다 뒤에 있을 수 있어
  // 그런 자식은 우선 최상위에 넣고, 모두 돌아온 뒤 제자리로 옮긴다.
  const restored: Op[] = [];
  const reparent: Op[] = [];
  const added = new Set<string>();
  draft.nodes.forEach((node, index) => {
    if (!doomed.has(node.id)) return;
    const { id: nodeId, parentId, position } = node;
    const parentMissing = parentId !== null && doomed.has(parentId) && !added.has(parentId);
    restored.push({ op: "node.add", node: parentMissing ? { ...node, parentId: null } : node, index });
    if (parentMissing) reparent.push({ op: "node.place", id: nodeId, parentId, position });
    added.add(nodeId);
  });
  const edges: Op[] = [];
  const cut = (edge: GraphEdge) => doomed.has(edge.source) || doomed.has(edge.target);
  draft.edges.forEach((edge, index) => {
    if (cut(edge)) edges.push({ op: "edge.add", edge, index });
  });

  draft.nodes = draft.nodes.filter((node) => !doomed.has(node.id));
  draft.edges = draft.edges.filter((edge) => !cut(edge));
  return [...restored, ...reparent, ...moved, ...edges];
}

export function descendantsOf(nodes: readonly GraphNode[], id: string): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const { id: child, parentId } of nodes) {
    if (parentId === null) continue;
    const list = childrenOf.get(parentId);
    if (list) list.push(child);
    else childrenOf.set(parentId, [child]);
  }
  const found = new Set<string>();
  const stack = [id];
  for (let current; (current = stack.pop()) !== undefined; ) {
    for (const child of childrenOf.get(current) ?? []) {
      found.add(child);
      stack.push(child);
    }
  }
  return found;
}

/** 값이 undefined인 키는 "변경 없음"으로 취급한다 */
function patched<T extends object, P extends object>(target: T, patch: P): { next: T; previous: P } {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  return {
    next: { ...target, ...Object.fromEntries(entries) },
    previous: Object.fromEntries(entries.map(([key]) => [key, target[key as keyof T]])) as P,
  };
}

function indexOf(items: readonly { id: string }[], id: string): number {
  const i = items.findIndex((item) => item.id === id);
  if (i < 0) throw new OpError("NOT_FOUND", `존재하지 않음: ${id}`);
  return i;
}

function assertNewId(draft: Workflow, id: string): void {
  if (draft.nodes.some((n) => n.id === id) || draft.edges.some((e) => e.id === id)) {
    throw new OpError("DUPLICATE_ID", `이미 사용 중인 ID: ${id}`);
  }
}

function assertEnds(draft: Workflow, edge: GraphEdge): void {
  indexOf(draft.nodes, edge.source);
  indexOf(draft.nodes, edge.target);
}

function assertParent(draft: Workflow, id: string, parentId: string | null): void {
  for (let p = parentId; p !== null; ) {
    if (p === id) throw new OpError("CYCLE", `자기 자신이나 자손 안으로 옮길 수 없음: ${id}`);
    const parent = draft.nodes.find((n) => n.id === p);
    if (parent?.type !== "group") throw new OpError("INVALID_PARENT", `부모가 그룹이 아님: ${p}`);
    p = parent.parentId;
  }
}
