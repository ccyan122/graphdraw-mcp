import type { GraphNode } from "@graph-draw/shared-schema";

/** 띄어 쓴 단어를 모두 포함하는 노드. 라벨이 검색어로 시작하면 먼저, 라벨에 들어 있으면 그다음 */
export function searchNodes(nodes: readonly GraphNode[], query: string): GraphNode[] {
  const text = query.trim().toLowerCase();
  const words = text.split(/\s+/);
  const rank = ({ label }: GraphNode) => {
    const at = label.toLowerCase().indexOf(text);
    return at === 0 ? 0 : at > 0 ? 1 : 2;
  };
  return nodes
    .filter((n) => {
      const all = [n.label, n.subtext, ...n.tags].join("\n").toLowerCase();
      return words.every((word) => all.includes(word));
    })
    .sort((a, b) => rank(a) - rank(b));
}
