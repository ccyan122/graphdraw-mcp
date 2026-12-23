import { descendantsOf } from "./reduce.ts";
import type { GraphEdge, Workflow } from "./schema.ts";

export type TraceDepth = 1 | 2 | "all";
export interface TracedNode {
  id: string;
  step: number;
  /** 가장 짧은 경로마다 점선이 하나 이상 있다 */
  guessed: boolean;
}
export interface Trace {
  incoming: TracedNode[];
  outgoing: TracedNode[];
  /** 기준과 그 자손, 양쪽에서 닿은 노드 */
  nodes: ReadonlySet<string>;
  /** 지나간 선과 기준 그룹 내부의 선 */
  edges: ReadonlySet<string>;
}

type Links = Map<string, { next: string; edge: GraphEdge }[]>;

/** 노드에서 선을 거슬러 간 쪽과 따라간 쪽을 찾는다. 그룹이면 안의 노드가 모두 출발점이다 */
export function traceGraph(doc: Pick<Workflow, "nodes" | "edges">, focusId: string, depth: TraceDepth): Trace {
  const starts = descendantsOf(doc.nodes, focusId).add(focusId);
  const forward: Links = new Map();
  const backward: Links = new Map();
  const link = (links: Links, from: string, next: string, edge: GraphEdge) => {
    const list = links.get(from);
    if (list) list.push({ next, edge });
    else links.set(from, [{ next, edge }]);
  };
  for (const edge of doc.edges) {
    link(forward, edge.source, edge.target, edge);
    link(backward, edge.target, edge.source, edge);
    if (edge.arrow === "both") {
      link(forward, edge.target, edge.source, edge);
      link(backward, edge.source, edge.target, edge);
    }
  }
  const edges = new Set<string>();
  const limit = depth === "all" ? Infinity : depth;
  const incoming = walk(backward, starts, limit, edges);
  const outgoing = walk(forward, starts, limit, edges);
  return { incoming, outgoing, nodes: new Set([...starts, ...[...incoming, ...outgoing].map((n) => n.id)]), edges };
}

function walk(links: Links, starts: ReadonlySet<string>, limit: number, edges: Set<string>): TracedNode[] {
  const found = new Map<string, TracedNode>();
  let frontier: { id: string; guessed: boolean }[] = [...starts].map((id) => ({ id, guessed: false }));
  for (let step = 1; step <= limit && frontier.length > 0; step++) {
    const reached: TracedNode[] = [];
    for (const from of frontier) {
      for (const { next, edge } of links.get(from.id) ?? []) {
        edges.add(edge.id);
        if (starts.has(next)) continue;
        const guessed = from.guessed || edge.line === "dotted";
        const known = found.get(next);
        if (!known) {
          const node = { id: next, step, guessed };
          found.set(next, node);
          reached.push(node);
        } else if (known.step === step) known.guessed &&= guessed;
      }
    }
    frontier = reached;
  }
  return [...found.values()];
}
