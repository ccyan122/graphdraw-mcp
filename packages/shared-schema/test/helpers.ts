import { createEdge, createNode, createWorkflow, type GraphNode, type Workflow } from "../src/index.ts";

/** 실패를 재현할 수 있도록 시드를 고정한 난수 */
export function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(items: readonly T[]): T => items[int(items.length)]! };
}
export type Rng = ReturnType<typeof rng>;

export const leaf = (id: string, parentId: string | null = null, x = 0, y = 0) =>
  createNode({ id, type: "process", label: id, parentId, position: { x, y } });
export const group = (id: string, parentId: string | null = null, collapsed = false, x = 0, y = 0) =>
  createNode({ id, type: "group", label: id, parentId, collapsed, position: { x, y } });
export const edge = (source: string, target: string, id = `${source}-${target}`) =>
  createEdge({ id, source, target, label: "calls" });
export const workflow = (nodes: GraphNode[], edges: Workflow["edges"] = []) =>
  createWorkflow({ id: "doc", nodes, edges, updatedAt: "2026-01-01T00:00:00.000Z" });

export function randomWorkflow(r: Rng, leaves: number, groups: number, edges: number): Workflow {
  const parents: (string | null)[] = [null];
  const nodes: GraphNode[] = [];
  const at = () => [r.int(2000), r.int(2000)] as const;
  for (let i = 0; i < groups; i++) {
    nodes.push(group(`g${i}`, r.pick(parents), r.next() < 0.3, ...at()));
    parents.push(`g${i}`);
  }
  for (let i = 0; i < leaves; i++) nodes.push(leaf(`n${i}`, r.pick(parents), ...at()));
  // 부모가 자식보다 뒤에 오는 배열도 유효하므로 섞는다
  for (let i = nodes.length - 1; i > 0; i--) {
    const j = r.int(i + 1);
    [nodes[i], nodes[j]] = [nodes[j]!, nodes[i]!];
  }
  return workflow(
    nodes,
    nodes.length === 0 ? [] : Array.from({ length: edges }, (_, i) => edge(r.pick(nodes).id, r.pick(nodes).id, `e${i}`)),
  );
}

export function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
