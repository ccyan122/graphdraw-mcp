import type { GraphNode } from "@graph-draw/shared-schema";
import type { ReactFlowInstance } from "@xyflow/react";
import { flowInstance, toggleGroup } from "../actions.ts";
import { dispatch, syncFlow, useStore } from "../store.ts";
import { absolutePosition, placeOps } from "./place.ts";
import type { FlowEdge, FlowNode } from "./toFlow.ts";

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const NODE_STEP = 5;
const VIEW_STEP = 60;
/** 목록에서 이동했을 때 글자를 읽을 수 있는 최소 배율 */
const READABLE_ZOOM = 0.8;

/** 처리한 키면 true */
export function navigateByKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const target = e.target as Element;
  if (e.key === "Escape") {
    syncFlow([]);
    return true;
  }
  // 패널 안에서는 Tab과 방향키가 원래대로 동작해야 한다
  if (target.closest(".panel, nav")) return false;
  if (e.key === "Tab") return selectNext(e.shiftKey ? -1 : 1);
  const arrow = ARROWS[e.key];
  if (!arrow) return false;
  move(arrow, e.shiftKey ? 4 : 1);
  return true;
}

/** 선택한 노드를 옮긴다. 선택이 없으면 화면을 옮긴다 */
function move([dx, dy]: readonly [number, number], factor: number): void {
  const { nodes, doc } = useStore.getState();
  const selected = nodes.filter((n) => n.selected);
  if (selected.length === 0) return panBy(-dx * VIEW_STEP * factor, -dy * VIEW_STEP * factor);
  const step = NODE_STEP * factor;
  dispatch(placeOps(doc, selected.map(({ id, position }) => ({ id, position: { x: position.x + dx * step, y: position.y + dy * step } }))));
}

export function panBy(dx: number, dy: number): void {
  const flow = flowInstance();
  if (!flow) return;
  const { x, y, zoom } = flow.getViewport();
  void flow.setViewport({ x: x + dx, y: y + dy, zoom });
}

/** 선택이 없으면 false를 돌려주어 Tab이 원래대로 화면의 다음 요소로 가게 한다 */
function selectNext(step: 1 | -1): boolean {
  const { nodes, doc } = useStore.getState();
  const order = readingOrder(nodes, doc.direction);
  const indexes = order.flatMap((n, i) => (n.selected ? [i] : []));
  if (indexes.length === 0) return false;
  const from = step === 1 ? indexes.at(-1)! : indexes[0]!;
  const { id } = order[(from + step + order.length) % order.length]!;
  const flow = flowInstance();
  if (flow) reveal(flow, id);
  syncFlow([id]);
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.focus({ preventScroll: true });
  return true;
}

/** 흐름 방향을 따라, 그룹 다음에 그 안의 노드가 오는 순서 */
export function readingOrder(nodes: readonly FlowNode[], direction: "RIGHT" | "DOWN"): FlowNode[] {
  const [main, cross] = direction === "RIGHT" ? (["x", "y"] as const) : (["y", "x"] as const);
  const within = (parentId: string | undefined): FlowNode[] => nodes
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.position[main] - b.position[main] || a.position[cross] - b.position[cross])
    .flatMap((n) => [n, ...(n.type === "container" ? within(n.id) : [])]);
  return within(undefined);
}

function reveal(flow: ReactFlowInstance<FlowNode, FlowEdge>, id: string): void {
  const center = centerOf(id);
  const screen = flow.flowToScreenPosition(center);
  const { left, top, right, bottom } = document.querySelector(".react-flow")!.getBoundingClientRect();
  if (screen.x > left && screen.y > top && screen.x < right && screen.y < bottom) return;
  void flow.setCenter(center.x, center.y, { zoom: flow.getZoom() });
}

function centerOf(id: string): { x: number; y: number } {
  const { doc, nodes } = useStore.getState();
  const node = nodes.find((n) => n.id === id)!;
  const at = absolutePosition(new Map(doc.nodes.map((n) => [n.id, n])), id);
  return { x: at.x + node.width! / 2, y: at.y + node.height! / 2 };
}

/** 접힌 조상을 바깥쪽부터 펼치고, 노드를 선택해 화면 가운데에 보여 준다 */
export async function goToNode(id: string): Promise<void> {
  const { canvasKey } = useStore.getState();
  for (let last: string | null = null; ; ) {
    const state = useStore.getState();
    if (state.canvasKey !== canvasKey || !state.doc.nodes.some((n) => n.id === id)) return;
    const collapsed = outermostCollapsed(state.doc.nodes, id);
    if (collapsed === null) break;
    if (collapsed === last) return; // 펼치지 못했다. 이유는 toggleGroup이 알렸다
    toggleGroup(collapsed);
    last = collapsed;
  }
  const flow = flowInstance();
  const { x, y } = centerOf(id);
  if (flow) void flow.setCenter(x, y, { zoom: Math.max(flow.getZoom(), READABLE_ZOOM) });
  syncFlow([id]); // 속성 패널이 옮긴 화면을 보고 자리를 고르도록 마지막에 선택한다
}

function outermostCollapsed(nodes: readonly GraphNode[], id: string): string | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let found: string | null = null;
  for (let p = byId.get(id)!.parentId; p !== null; p = byId.get(p)!.parentId) {
    const group = byId.get(p)!;
    if (group.type === "group" && group.collapsed) found = p;
  }
  return found;
}

/** 오른쪽 버튼으로 끌어 화면을 옮긴다. 노드나 엣지 위에서 시작해도 된다 */
export function startRightPan(e: React.PointerEvent<HTMLDivElement>): void {
  if (e.button !== 2 || e.pointerType !== "mouse" || (e.target as Element).closest(".editor")) return;
  const surface = e.currentTarget;
  let { clientX, clientY } = e;
  surface.setPointerCapture(e.pointerId);
  surface.classList.add("panning");
  const stop = new AbortController();
  const { signal } = stop;
  surface.addEventListener("pointermove", (next: PointerEvent) => {
    panBy(next.clientX - clientX, next.clientY - clientY);
    ({ clientX, clientY } = next);
  }, { signal });
  surface.addEventListener("lostpointercapture", () => {
    surface.classList.remove("panning");
    stop.abort();
  }, { signal });
}
