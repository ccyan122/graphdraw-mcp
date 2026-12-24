import { applyTx, newId, PROTOCOL, ServerMessage, type ClientMessage, type Op } from "@graph-draw/shared-schema";
import { downloadWorkflow, fitView } from "./actions.ts";
import { hubReplica, isElsewhere, onApplied, onRejected, onWelcome, type Tx } from "./replica.ts";
import { adopt, dispatch, dropHistory, notify, settled, switchTo, useStore } from "./store.ts";

const { getState, setState } = useStore;
const clientId = newId();
const RETRY = { first: 500, max: 5000 };
const BACKUP_KEY = "graph-draw:backup";

const url = `ws://${import.meta.env.DEV ? `127.0.0.1:${import.meta.env.VITE_HUB_PORT ?? 4517}` : location.host}/ws`;

let socket: WebSocket | null = null;
let retry = RETRY.first;
/** 마지막 hello 이후에 이미 보낸 tx */
const sent = new Set<string>();
/** 연결이 끊긴 동안 쌓였다가 다시 보낸 변경과, 거부될 때를 위한 그 시점의 문서 */
let resent: { ids: Set<string>; doc: ReturnType<typeof getState>["doc"] } | null = null;
let choice: "hub" | "local" | null = null;

export function connect(): void {
  const current = new WebSocket(url);
  socket = current;
  current.onopen = hello;
  current.onmessage = ({ data }) => {
    const parsed = ServerMessage.safeParse(JSON.parse(data));
    if (parsed.success) receive(parsed.data);
    else console.error("허브가 보낸 메시지를 해석하지 못했습니다", parsed.error);
  };
  current.onclose = () => {
    setState({ sync: "offline" });
    choice = null;
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, RETRY.max);
  };
}

useStore.subscribe((state, before) => {
  if (state.pending !== before.pending || state.sync !== before.sync) flush();
});

const send = (message: ClientMessage) => socket?.send(JSON.stringify(message));
const hello = () => {
  sent.clear();
  send({ t: "hello", protocol: PROTOCOL, clientId });
};

function flush(): void {
  const { sync, tabId, pending } = getState();
  if (sync === "online") sendAll(tabId!, pending);
}

function sendAll(tabId: string, txs: readonly Tx[]): void {
  for (const tx of txs) {
    if (sent.has(tx.txId)) continue;
    sent.add(tx.txId);
    send({ t: "tx", tabId, ...tx });
  }
}

/** 허브에 없는 문서를 편집하고 있었을 때 사용자의 선택. 답으로 온 welcome에서 허브의 탭으로 옮겨 간다 */
export function choose(selected: "hub" | "local"): void {
  choice = selected;
  if (selected === "hub") hello();
  else send({ t: "tab.create", doc: getState().doc });
}

export const createTab = () => sendTab({ t: "tab.create" });
export const goToTab = (tabId: string) => sendTab({ t: "tab.goto", tabId });
export const closeTab = (tabId: string) => sendTab({ t: "tab.close", tabId });

function sendTab(message: ClientMessage): void {
  if (getState().sync === "online") send(message);
}

function receive(message: ServerMessage): void {
  // 입력 중이던 내용은 보던 탭에 확정한다
  if (message.t === "welcome" && message.tabId !== getState().tabId) (document.activeElement as HTMLElement | null)?.blur();
  const state = getState();
  if (message.t === "welcome") {
    retry = RETRY.first;
    // 연결된 채로 탭이 바뀐 것이면 보던 탭의 변경은 이미 모두 보냈다
    const settledOnHub = choice !== null || state.sync === "online";
    const next = settledOnHub ? hubReplica(message) : onWelcome(state, message);
    if (next === "choose") return setState({ sync: "choose", tabs: message.tabs });
    const switched = next.tabId !== state.tabId || next.doc.id !== state.doc.id;
    if (switched && announced && state.toast?.id === announced.toastId) setState({ toast: null }); // 되돌리기가 다른 탭에 적용되지 않게 한다
    if (choice === "hub") backUp(state.doc, "이 브라우저에 있던 문서는 백업해 두었습니다.");
    choice = null;
    if (!settledOnHub) {
      const elsewhere = isElsewhere(state, message);
      const unsent = elsewhere ? state.pending : next.pending;
      resent = unsent.length > 0 ? { ids: new Set(unsent.map((tx) => tx.txId)), doc: state.doc } : null;
      if (elsewhere) sendAll(state.tabId!, unsent);
    }
    // 이 브라우저의 문서를 그대로 이어 가면 화면도 그대로 둔다
    if (next.doc.id === state.doc.id && (state.tabId === null || state.tabId === next.tabId)) adopt(next);
    else switchTo(next);
    setState({ sync: "online", tabs: message.tabs });
    return;
  }
  if (message.t === "tabs") return setState({ tabs: message.tabs });
  if (message.t === "failed") {
    if (choice === "local") choice = null;
    return notify(`탭을 바꾸지 못했습니다. ${message.message}`);
  }
  if (state.sync !== "online") return;
  if (message.t === "applied") {
    settled.add(message.txId);
    resent?.ids.delete(message.txId);
    if (message.tabId !== state.tabId) {
      const title = state.tabs?.items.find((tab) => tab.tabId === message.tabId)?.title;
      if (message.origin.kind === "mcp" && !state.toast?.action) notify(`Claude: ${message.label} ("${title}" 탭)`);
      return;
    }
    const next = onApplied(state, message);
    if (next) {
      adopt(next);
      if (message.origin.kind === "mcp") announce(state, message);
    }
    else {
      setState({ sync: "offline" }); // 전체 문서를 다시 받을 때까지 보내지 않는다
      hello();
    }
    return;
  }
  settled.add(message.txId);
  dropHistory(message.txId);
  adopt(onRejected(state, message.txId));
  if (resent?.ids.delete(message.txId)) backUp(resent.doc, "연결이 끊긴 동안의 변경 일부를 적용하지 못했습니다.");
  else if (message.code === "PERSIST_FAILED") notify(`허브가 파일에 저장하지 못해 변경을 되돌렸습니다. ${message.message}`);
  else notify(`다른 곳에서 먼저 바뀌어 적용하지 못했습니다. ${message.message}`);
}

/** 아직 닫지 않은 알림에 모인 Claude의 변경 */
let announced: { toastId: number; count: number; inverse: Op[] } | null = null;

function announce({ base, doc, toast, dragging, editing }: ReturnType<typeof getState>, { label, ops }: Extract<ServerMessage, { t: "applied" }>): void {
  const result = applyTx(base!, ops);
  if (!result.ok) return;
  const earlier = announced && toast?.id === announced.toastId ? announced : null;
  const count = (earlier?.count ?? 0) + 1;
  // 나중 변경부터 거꾸로 되돌린다
  const inverse = [...result.inverse, ...(earlier?.inverse ?? [])];
  notify(count === 1 ? `Claude: ${label}` : `Claude의 변경 ${count}건 (마지막: ${label})`, {
    label: count === 1 ? "되돌리기" : "모두 되돌리기",
    run: () => {
      setState({ toast: null });
      dispatch(inverse);
    },
  });
  announced = { toastId: getState().toast!.id, count, inverse };
  // 빈 화면이 채워졌거나 전체가 재배치되면 보던 위치가 의미를 잃는다. 작업 중이면 건드리지 않는다
  const rearranged = doc.nodes.length === 0 || ops[0]!.op === "layout.apply";
  if (rearranged && dragging.size === 0 && !editing) fitView();
}

function backUp(doc: ReturnType<typeof getState>["doc"], reason: string): void {
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(doc));
  } catch { /* 공간이 없어도 알림에서 내려받을 수 있다 */ }
  notify(reason, { label: "백업 내려받기", run: () => downloadWorkflow(doc) });
}
