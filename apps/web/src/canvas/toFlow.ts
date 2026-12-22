import type { Edge, Node } from "@xyflow/react";
import { absolutePosition } from "./place.ts";
import type { LabelAt, Obstacle } from "./route.ts";
import { projectGraph, type GraphNode, type GroupNode, type ProjectedEdge, type ProjectedNode, type Workflow } from "@graph-draw/shared-schema";

type LeafNode = Exclude<GraphNode, GroupNode>;
export type CardNode = Node<{ node: LeafNode }, "card">;
export type ContainerNode = Node<{ node: GroupNode; summary: ProjectedNode["summary"] }, "container">;
export type FlowNode = CardNode | ContainerNode;
export type FlowEdge = Edge<{ projected: ProjectedEdge; labelAt: LabelAt }, "link">;

/** 펼친 그룹 < 엣지 < 카드 순으로 쌓는다. 선택된 카드는 theme.css에서 맨 위로 올린다 */
const EDGE_Z = 500;
const CARD_Z = 1000;

interface Previous {
  nodes: readonly FlowNode[];
  edges: readonly FlowEdge[];
  /** 사용자가 끌고 있는 노드. 문서가 바뀌어도 손에 쥔 위치를 유지한다 */
  dragging: ReadonlySet<string>;
  /** 지정하면 선택을 이 ID들로 바꾼다 */
  select?: readonly string[] | undefined;
}

/**
 * 문서 모델을 React Flow 모델로 바꾸는 유일한 지점.
 * React Flow가 측정한 값(measured)과 선택 상태는 이전 객체에서 이어받는다.
 */
export function toFlow(doc: Workflow, previous: Previous): { nodes: FlowNode[]; edges: FlowEdge[]; obstacles: Obstacle[] } {
  const view = projectGraph(doc);
  const oldNodes = new Map(previous.nodes.map((n) => [n.id, n]));
  const oldEdges = new Map(previous.edges.map((e) => [e.id, e]));
  const parentOf = new Map(doc.nodes.map((n) => [n.id, n.parentId]));
  const isSelected = (id: string, old?: { selected?: boolean }) =>
    previous.select ? previous.select.includes(id) : (old?.selected ?? false);

  const nodes = view.nodes.map(({ node, displaySize, summary }): FlowNode => {
    const old = oldNodes.get(node.id);
    const selected = isSelected(node.id, old);
    const held = old !== undefined && previous.dragging.has(node.id) && old.parentId === (node.parentId ?? undefined);
    const position = held ? old.position : node.position;
    if (
      old && old.data.node === node && old.selected === selected &&
      old.position.x === position.x && old.position.y === position.y &&
      old.width === displaySize.width && old.height === displaySize.height &&
      sameSummary(old, summary)
    ) return old;

    let depth = 0;
    for (let p = node.parentId; p !== null; p = parentOf.get(p) ?? null) depth++;
    const base = {
      ...(old?.measured && { measured: old.measured }),
      ...(old?.dragging !== undefined && { dragging: old.dragging }),
      ...(node.parentId !== null && { parentId: node.parentId }),
      id: node.id,
      position,
      ...displaySize,
      selected,
      ariaLabel: node.label || node.type,
    };
    return node.type === "group"
      ? { ...base, type: "container", data: { node, summary }, zIndex: summary ? CARD_Z : depth }
      : { ...base, type: "card", data: { node }, zIndex: CARD_Z };
  });

  const degree = new Map<string, number>();
  const count = (key: string) => degree.set(key, (degree.get(key) ?? 0) + 1);
  for (const { source, target } of view.edges) {
    count(`from ${source}`);
    count(`to ${target}`);
  }
  const labelAt = ({ source, target }: ProjectedEdge): LabelAt => {
    const fan = degree.get(`from ${source}`)! - degree.get(`to ${target}`)!;
    return fan > 0 ? "target" : fan < 0 ? "source" : "middle";
  };

  const edges = view.edges.map((projected): FlowEdge => ({
    id: projected.id,
    type: "link",
    source: projected.source,
    target: projected.target,
    selected: isSelected(projected.id, oldEdges.get(projected.id)),
    zIndex: EDGE_Z,
    // 접힌 그룹으로 옮겨 그린 끝점은 원본이 아니므로 옮길 수 없다
    reconnectable: projected.members.length === 1 && !projected.rerouted.source && !projected.rerouted.target,
    data: { projected, labelAt: labelAt(projected) },
  }));
  // 펼친 그룹은 선이 지나가도 되는 영역이라 뺀다
  const state = new Map(doc.nodes.map((n) => [n.id, n]));
  const obstacles = view.nodes
    .filter(({ node, summary }) => node.type !== "group" || summary)
    .map(({ node, displaySize }) => ({ id: node.id, ...absolutePosition(state, node.id), ...displaySize }));
  return { nodes, edges, obstacles };
}

function sameSummary(old: FlowNode, summary: ProjectedNode["summary"]): boolean {
  const before = old.type === "container" ? old.data.summary : null;
  return before?.hiddenNodes === summary?.hiddenNodes && before?.hiddenEdges === summary?.hiddenEdges;
}
