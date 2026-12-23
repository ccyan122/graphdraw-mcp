import type { GraphNode, ProjectedEdge, Trace } from "@graph-draw/shared-schema";

/** 추적한 노드와 그것을 담은 그룹, 추적한 선을 대표하는 화면의 선 */
export function litIds(nodes: readonly GraphNode[], edges: readonly ProjectedEdge[], trace: Trace): ReadonlySet<string> {
  const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
  const lit = new Set<string>();
  for (const id of trace.nodes) {
    for (let p: string | null = id; p !== null && !lit.has(p); p = parentOf.get(p) ?? null) lit.add(p);
  }
  for (const { id, members } of edges) if (members.some((edge) => trace.edges.has(edge.id))) lit.add(id);
  return lit;
}
