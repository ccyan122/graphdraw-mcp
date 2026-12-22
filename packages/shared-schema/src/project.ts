import type { GraphEdge, GraphNode, Workflow } from "./schema.ts";
import { COLLAPSED_SIZE, type Size } from "./schema.ts";

export interface ProjectedNode {
  node: GraphNode;
  /** 접힌 그룹은 COLLAPSED_SIZE, 그 외는 node.size */
  displaySize: Size;
  /** 접힌 그룹의 요약 배지. 접히지 않았으면 null */
  summary: { hiddenNodes: number; hiddenEdges: number } | null;
}

export interface ProjectedEdge {
  /** 원본 하나를 대표하면 원본 ID, 묶음이면 "bundle:<source>:<target>" */
  id: string;
  /** 화면에 실제로 연결되는 노드 */
  source: string;
  target: string;
  /** 대표하는 원본 엣지. 2개 이상이면 개수 배지를 표시 */
  members: GraphEdge[];
  /** 접힌 그룹으로 옮겨진 끝점. 옮겨진 쪽은 고정된 연결 면을 무시 */
  rerouted: { source: boolean; target: boolean };
  /** 같은 두 노드 사이의 엣지를 벌려 그리기 위한 순번 */
  lane: { index: number; count: number };
}

export interface ProjectedGraph {
  nodes: ProjectedNode[];
  edges: ProjectedEdge[];
}

export function projectGraph(doc: Pick<Workflow, "nodes" | "edges">): ProjectedGraph {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));

  /** 가장 바깥쪽의 접힌 조상. 없으면 자기 자신 */
  const anchors = new Map<string, string>();
  for (const node of doc.nodes) {
    let anchor = node.id;
    for (let p = node.parentId; p !== null; ) {
      const parent = byId.get(p)!;
      if (parent.type === "group" && parent.collapsed) anchor = parent.id;
      p = parent.parentId;
    }
    anchors.set(node.id, anchor);
  }

  const hiddenNodes = new Map<string, number>();
  const hiddenEdges = new Map<string, number>();
  const bump = (map: Map<string, number>, id: string) => map.set(id, (map.get(id) ?? 0) + 1);
  for (const [id, anchor] of anchors) if (id !== anchor) bump(hiddenNodes, anchor);

  const edges = new Map<string, ProjectedEdge>();
  for (const edge of doc.edges) {
    const source = anchors.get(edge.source)!;
    const target = anchors.get(edge.target)!;
    const rerouted = { source: source !== edge.source, target: target !== edge.target };
    const moved = rerouted.source || rerouted.target;
    if (moved && source === target) {
      bump(hiddenEdges, source); // 양 끝이 같은 접힌 그룹 안에 있음
      continue;
    }
    const key = moved ? `bundle:${source}:${target}` : edge.id;
    const bundle = edges.get(key);
    if (bundle) {
      bundle.members.push(edge);
      bundle.rerouted.source ||= rerouted.source;
      bundle.rerouted.target ||= rerouted.target;
    } else {
      edges.set(key, { id: key, source, target, members: [edge], rerouted, lane: { index: 0, count: 1 } });
    }
  }

  const lanes = new Map<string, ProjectedEdge[]>();
  for (const edge of edges.values()) {
    if (edge.members.length === 1) edge.id = edge.members[0]!.id;
    const pair = [edge.source, edge.target].sort().join(":");
    lanes.set(pair, [...(lanes.get(pair) ?? []), edge]);
  }
  for (const group of lanes.values()) {
    group.forEach((edge, index) => { edge.lane = { index, count: group.length }; });
  }

  return {
    nodes: doc.nodes
      .filter((node) => anchors.get(node.id) === node.id)
      .map((node) => {
        const collapsed = node.type === "group" && node.collapsed;
        return {
          node,
          displaySize: collapsed ? COLLAPSED_SIZE : node.size,
          summary: collapsed
            ? { hiddenNodes: hiddenNodes.get(node.id) ?? 0, hiddenEdges: hiddenEdges.get(node.id) ?? 0 }
            : null,
        };
      }),
    edges: [...edges.values()],
  };
}
