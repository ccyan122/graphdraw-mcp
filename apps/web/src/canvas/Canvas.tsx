import { Side, type GraphNode } from "@graph-draw/shared-schema";
import { Background, BackgroundVariant, ConnectionMode, ReactFlow, useViewport, type Connection, type OnNodeDrag } from "@xyflow/react";
import { addNode, connect, setFlowInstance } from "../actions.ts";
import { dispatch, setDragging, setEditing, setFlow, useStore, type TextField } from "../store.ts";
import { GroupCard } from "./GroupCard.tsx";
import { ArrowMarkers, ConnectionLine, LinkEdge } from "./LinkEdge.tsx";
import { startRightPan } from "./navigate.ts";
import { NodeCard } from "./NodeCard.tsx";
import { dropTarget, placeOps } from "./place.ts";
import type { FlowEdge, FlowNode } from "./toFlow.ts";

const nodeTypes = { card: NodeCard, container: GroupCard };
const edgeTypes = { link: LinkEdge };
const { getState, setState } = useStore;
const MIDDLE_BUTTON = [1];

export const NODE_DRAG_TYPE = "application/x-graph-draw-node";

function onDragStart(_: unknown, nodes: FlowNode[]) {
  setDragging(nodes.map((n) => n.id));
}

function onDrag(node: FlowNode, nodes: FlowNode[]) {
  const { doc, dropTargetId, dragging } = getState();
  const state = new Map(doc.nodes.map((n) => [n.id, n]));
  if (!state.has(node.id)) return; // 끄는 동안 다른 곳에서 지웠다
  for (const { id, position } of nodes) {
    const current = state.get(id);
    if (current) state.set(id, { ...current, position });
  }
  // 여러 개를 끌 때는 잡은 노드를 기준으로 안내한다
  const next = dropTarget(state, node.id, dragging);
  if (next !== dropTargetId) setState({ dropTargetId: next });
}

function onDragStop(nodes: FlowNode[]) {
  if (getState().dragging.size === 0) return; // 끄는 동안 탭이 바뀌었다
  setDragging([]);
  dispatch(placeOps(getState().doc, nodes.map(({ id, position }) => ({ id, position }))));
}

const onNodeDrag: OnNodeDrag<FlowNode> = (_, node, nodes) => onDrag(node, nodes);

let movedEnd: "source" | "target" = "target";

/** 끝점을 같은 노드의 다른 점으로 옮기면 그 면에 고정한다. 새 연결과 다른 노드로 옮긴 연결은 면을 자동으로 고른다 */
function reconnectPatch(edge: FlowEdge, { source, target, sourceHandle, targetHandle }: Connection) {
  const sameNode = edge.source === source && edge.target === target;
  const side = Side.safeParse(movedEnd === "source" ? sourceHandle : targetHandle);
  return { source, target, ...(sameNode && side.success && { [`${movedEnd}Side`]: side.data }) };
}

export function Canvas() {
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const theme = useStore((s) => s.theme);
  const grid = useStore((s) => s.grid);

  return (
    <ReactFlow<FlowNode, FlowEdge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onInit={setFlowInstance}
      onNodesChange={(changes) => {
        setFlow({ nodes: changes.applyTo(getState().nodes) });
        // 방향키 이동은 드래그 이벤트 없이 위치만 바뀌므로 여기서 문서에 반영한다
        if (getState().dragging.size > 0) return;
        const moved = changes.getByType("position").filter((c) => c.position && !c.dragging);
        if (moved.length > 0) dispatch(placeOps(getState().doc, moved.map((c) => ({ id: c.id, position: c.position! }))));
      }}
      onEdgesChange={(changes) => setFlow({ edges: changes.applyTo(getState().edges) })}
      onNodeDragStart={(e, _, dragged) => onDragStart(e, dragged)}
      onNodeDrag={onNodeDrag}
      onNodeDragStop={(_, __, dragged) => onDragStop(dragged)}
      onSelectionDragStart={onDragStart}
      onSelectionDrag={(_, dragged) => onDrag(dragged[0]!, dragged)}
      onSelectionDragStop={(_, dragged) => onDragStop(dragged)}
      onConnect={({ source, target }) => connect(source, target)}
      onReconnectStart={(_, __, fixedEnd) => { movedEnd = fixedEnd === "source" ? "target" : "source"; }}
      onReconnect={(edge, connection) => dispatch([{ op: "edge.update", id: edge.id, patch: reconnectPatch(edge, connection) }], [edge.id])}
      onNodeDoubleClick={(e, node) => {
        // 펼친 그룹의 본문은 빈 캔버스처럼 다룬다
        const inBody = node.type === "container" && !node.data.summary && !(e.target as Element).closest("header");
        if (inBody) addNode("process", { x: e.clientX, y: e.clientY });
        else setEditing({ kind: "node", id: node.id, field: fieldAt(e.target) });
      }}
      onEdgeDoubleClick={(_, edge) => {
        if (edge.data!.projected.members.length === 1) setEditing({ kind: "edge", id: edge.id, field: "label" });
      }}
      onDoubleClick={(e) => {
        const onPane = (e.target as Element).classList.contains("react-flow__pane");
        if (onPane) addNode("process", { x: e.clientX, y: e.clientY });
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(NODE_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        const type = e.dataTransfer.getData(NODE_DRAG_TYPE);
        if (type) addNode(type as GraphNode["type"], { x: e.clientX, y: e.clientY });
      }}
      onPointerDownCapture={startRightPan}
      onContextMenu={(e) => {
        // 글자를 편집할 때는 붙여넣기 메뉴가 필요하다
        if (!(e.target as Element).closest(".editor")) e.preventDefault();
      }}
      selectionOnDrag
      panOnDrag={MIDDLE_BUTTON}
      connectionMode={ConnectionMode.Loose}
      connectionLineComponent={ConnectionLine}
      zIndexMode="manual"
      elevateNodesOnSelect={false}
      elevateEdgesOnSelect={false}
      reconnectRadius={8}
      zoomOnDoubleClick={false}
      deleteKeyCode={null}
      minZoom={0.1}
      nodeDragThreshold={3}
      forceColorMode={theme}
      fitView
      fitViewOptions={{ padding: "12%", maxZoom: 1 }}
      aria-label="다이어그램 캔버스"
    >
      <ArrowMarkers />
      {grid === "dots" ? (
        <Background gap={20} size={1.5} />
      ) : (
        <LineGrid />
      )}
    </ReactFlow>
  );
}

/** 선 굵기는 배율을 따르지 않으므로, 축소할 때 직접 줄여야 촘촘해진 선이 노드를 덮지 않는다 */
function LineGrid() {
  const lineWidth = Math.min(1, useViewport().zoom);
  return (
    <>
      <Background id="minor" variant={BackgroundVariant.Lines} gap={20} lineWidth={lineWidth} className="grid-minor" />
      <Background id="major" variant={BackgroundVariant.Lines} gap={100} lineWidth={lineWidth} className="grid-major" />
    </>
  );
}

function fieldAt(target: EventTarget): TextField {
  const field = (target as Element).closest<HTMLElement>("[data-field]")?.dataset.field;
  return field === "subtext" || field === "tags" ? field : "label";
}
