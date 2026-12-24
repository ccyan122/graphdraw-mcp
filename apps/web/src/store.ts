import { applyTx, createWorkflow, newId, Ops, traceGraph, type Op, type Tabs, type Trace, type TraceDepth } from "@graph-draw/shared-schema";
import { create } from "zustand";
import { litIds } from "./canvas/lit.ts";
import type { Obstacle } from "./canvas/route.ts";
import type { Replica } from "./replica.ts";
import { toFlow, type FlowEdge, type FlowNode } from "./canvas/toFlow.ts";

export type TextField = "label" | "subtext" | "tags";
export interface Editing { kind: "node" | "edge"; id: string; field: TextField }
export interface ToastAction { label: string; run: () => void }
export type Theme = "light" | "dark";
export type Grid = "dots" | "lines";

/** 적용하면 한 단계 되돌아가는(다시 실행되는) Op과, 그것을 만든 tx */
interface HistoryEntry { txId: string; ops: Op[] }

interface State extends Replica {
  /** choose: 허브와 이 브라우저의 문서가 달라 사용자의 선택을 기다린다 */
  sync: "offline" | "online" | "choose";
  /** 허브의 문서 목록. 연결된 적이 없으면 null */
  tabs: Tabs | null;
  /** 다른 문서로 바뀔 때마다 달라진다. 캔버스를 새로 만들어 끌던 동작이 새 문서에 이어지지 않게 한다 */
  canvasKey: number;
  /** 이 탭에서 만든 변경만 쌓인다 */
  past: HistoryEntry[];
  future: HistoryEntry[];

  nodes: FlowNode[];
  edges: FlowEdge[];
  /** 엣지가 피해 갈 상자. 드래그 중에는 갱신하지 않는다 */
  obstacles: Obstacle[];
  /** 노드 하나만 선택되었을 때 그 ID. 넘친 내용을 펼치는 조건 */
  soloId: string | null;

  /** 켜져 있으면 하나만 선택한 노드의 연결을 강조한다. 문서에는 저장하지 않는다 */
  tracing: boolean;
  traceDepth: TraceDepth;
  trace: Trace | null;
  /** 강조할 노드와 엣지. null이면 모두 평소대로 보인다 */
  lit: ReadonlySet<string> | null;

  dragging: ReadonlySet<string>;
  dropTargetId: string | null;
  /** 배치를 계산하는 중 */
  busy: boolean;
  /** 노드 검색창이 열려 있다 */
  searching: boolean;
  editing: Editing | null;
  theme: Theme;
  grid: Grid;
  toast: { text: string; id: number; action?: ToastAction } | null;
}

const NOBODY: ReadonlySet<string> = new Set();
const HISTORY_LIMIT = 200;

export const useStore = create<State>()(() => ({
  tabId: null,
  base: null,
  pending: [],
  doc: createWorkflow(),
  sync: "offline",
  tabs: null,
  canvasKey: 0,
  past: [],
  future: [],
  nodes: [],
  edges: [],
  obstacles: [],
  soloId: null,
  tracing: false,
  traceDepth: 2,
  trace: null,
  lit: null,
  dragging: NOBODY,
  dropTargetId: null,
  busy: false,
  searching: false,
  editing: null,
  theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
  grid: localStorage.getItem("graph-draw:grid") === "lines" ? "lines" : "dots",
  toast: null,
}));
const { getState, setState } = useStore;

/** 허브의 답을 받은 tx. 다른 탭이 저장해 둔 목록에서 이미 끝난 것을 가려낸다 */
export const settled = new Set<string>();

/** 문서를 바꾸는 유일한 경로. 거부되면 화면을 문서 상태로 되돌리고 이유를 알린다 */
export function dispatch(ops: Op[], select?: readonly string[]): boolean {
  if (ops.length === 0) {
    syncFlow(select);
    return true;
  }
  const valid = Ops.safeParse(ops);
  if (!valid.success) {
    notify("입력값이 허용 범위를 벗어났습니다.");
    syncFlow();
    return false;
  }
  const result = commit(valid.data, select);
  if (!result.ok) {
    notify(`변경하지 못했습니다. ${result.message}`);
    syncFlow();
    return false;
  }
  setState({ past: [...getState().past, result.entry].slice(-HISTORY_LIMIT), future: [] });
  return true;
}

export const undo = () => step("past", "future");
export const redo = () => step("future", "past");

function step(from: "past" | "future", to: "past" | "future"): void {
  const entry = getState()[from].at(-1);
  if (!entry) return;
  const result = commit(entry.ops);
  setState((state) => ({
    [from]: state[from].filter((e) => e !== entry),
    ...(result.ok && { [to]: [...state[to], result.entry] }),
    editing: null,
  }));
  if (!result.ok) notify(`되돌리지 못했습니다. ${result.message}`);
}

/** 화면에 바로 적용하고, 허브와 연결된 문서면 보낼 목록에 넣는다(socket.ts가 보낸다) */
function commit(ops: Op[], select?: readonly string[]): { ok: true; entry: HistoryEntry } | { ok: false; message: string } {
  const { tabId, doc, base, pending } = getState();
  const result = applyTx(doc, ops);
  if (!result.ok) return result;
  const txId = newId();
  if (base) adopt({ tabId, base, pending: [...pending, { txId, label: ops[0]!.op, ops }], doc: result.doc }, select);
  else adopt({ tabId, base, pending, doc: { ...result.doc, revision: doc.revision + 1, updatedAt: new Date().toISOString() } }, select);
  return { ok: true, entry: { txId, ops: result.inverse } };
}

/** 문서 상태를 통째로 바꾸고 화면을 맞춘다 */
export function adopt({ tabId, base, pending, doc }: Replica, select?: readonly string[]): void {
  const { editing } = getState();
  // 편집하던 항목을 다른 곳에서 지웠으면 입력창을 닫는다
  const gone = editing && !(editing.kind === "node" ? doc.nodes : doc.edges).some((item) => item.id === editing.id);
  setState({ tabId, base, pending, doc, ...(gone && { editing: null }) });
  syncFlow(select);
}

/** 거부된 변경 하나, 또는 전부를 실행 취소 목록에서 뺀다 */
export function dropHistory(txId?: string): void {
  const keep = (entry: HistoryEntry) => txId !== undefined && entry.txId !== txId;
  setState((state) => ({ past: state.past.filter(keep), future: state.future.filter(keep) }));
}

const histories = new Map<string, Pick<State, "past" | "future">>();

/** 다른 문서로 바꾼다. 실행 취소 목록은 탭마다 따로 이어진다 */
export function switchTo(replica: Replica): void {
  const { tabId, past, future, canvasKey } = getState();
  if (tabId !== null) histories.set(tabId, { past, future });
  const kept = tabId === replica.tabId ? undefined : histories.get(replica.tabId!);
  setState({
    past: kept?.past ?? [], future: kept?.future ?? [],
    editing: null, searching: false, dragging: NOBODY, dropTargetId: null, canvasKey: canvasKey + 1,
  });
  adopt(replica, []);
}

/** 저장된 문서를 불러온다. 히스토리에는 남지 않는다 */
export function load(replica: Replica): void {
  dropHistory();
  setState({ editing: null });
  adopt(replica, []);
}

export function syncFlow(select?: readonly string[]): void {
  const { doc, nodes, edges, dragging } = getState();
  setFlow(toFlow(doc, { nodes, edges, dragging, select }));
}

export function setFlow(flow: Partial<Pick<State, "nodes" | "edges" | "obstacles">>): void {
  const { nodes, edges } = { ...getState(), ...flow };
  const selected = nodes.filter((n) => n.selected);
  const solo = selected.length === 1 && !edges.some((e) => e.selected) ? selected[0]!.id : null;
  setState({ ...flow, soloId: solo });
  retrace();
}

export function setTracing(patch: Partial<Pick<State, "tracing" | "traceDepth">>): void {
  setState(patch);
  retrace();
}

export function toggleTracing(): void {
  const { tracing, soloId } = getState();
  setTracing({ tracing: !tracing });
  if (!tracing && soloId === null) notify(TRACE_HINT);
}

const TRACE_HINT = "노드를 하나 선택하면 연결을 추적합니다.";

let traced: readonly unknown[] = [];

/** 드래그 중에는 setFlow가 매 프레임 불리므로 입력이 바뀌었을 때만 다시 계산한다 */
function retrace(): void {
  const { doc, soloId, tracing, traceDepth, edges, trace: old, toast } = getState();
  if (toast?.text === TRACE_HINT && (!tracing || soloId !== null)) setState({ toast: null });
  if (!tracing || soloId === null) {
    traced = [];
    if (old) setState({ trace: null, lit: null });
    return;
  }
  const inputs = [doc, soloId, traceDepth];
  if (inputs.every((value, i) => value === traced[i])) return;
  traced = inputs;
  const trace = traceGraph(doc, soloId, traceDepth);
  setState({ trace, lit: litIds(doc.nodes, edges.map((e) => e.data!.projected), trace) });
}

export const setDragging = (ids: readonly string[]) =>
  setState({ dragging: ids.length ? new Set(ids) : NOBODY, dropTargetId: null });

export const setEditing = (editing: Editing | null) => setState({ editing });

let toastId = 0;
export const notify = (text: string, action?: ToastAction) =>
  setState({ toast: { text, id: ++toastId, ...(action && { action }) } });

export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("graph-draw:theme", theme);
  setState({ theme });
}

export function setGrid(grid: Grid): void {
  localStorage.setItem("graph-draw:grid", grid);
  setState({ grid });
}
