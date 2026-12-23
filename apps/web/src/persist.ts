import { Id, Op, Workflow } from "@graph-draw/shared-schema";
import { z } from "zod";
import { replay, type Replica } from "./replica.ts";
import { load, notify, settled, useStore } from "./store.ts";

const KEY = "graph-draw:doc";
const SAVE_DELAY = 300;

/** 허브와 연결된 적이 있으면 확정본과 보낼 변경을, 없으면 문서만 저장한다 */
const Linked = z.strictObject({
  tabId: Id.nullable().default(null),
  base: Workflow,
  pending: z.array(z.strictObject({ txId: Id, label: z.string(), ops: z.array(Op) })),
});

/** localStorage에서 복원하고, 이후의 변경을 자동 저장한다 */
export function startPersistence(): void {
  const { getState, subscribe } = useStore;
  const loadedText = localStorage.getItem(KEY);
  if (loadedText !== null) {
    const stored = parseStored(loadedText);
    if (stored) load(stored);
    else setAside(loadedText, "unreadable", "저장된 문서를 읽지 못했습니다.");
  }

  /** 여러 탭이 서로의 저장 내용을 덮어쓰지 않도록 한 탭만 기록한다 */
  let isWriter = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saved: Replica = getState();
  const isDirty = () => getState().doc !== saved.doc || getState().pending !== saved.pending || getState().base !== saved.base;
  const save = () => {
    clearTimeout(timer);
    const state = getState();
    if (!isWriter || !isDirty()) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(state.base ? { tabId: state.tabId, base: state.base, pending: state.pending } : state.doc));
      saved = state;
    } catch {
      notify("브라우저 저장 공간이 부족해 자동 저장하지 못했습니다. JSON 파일로 저장해 주세요.");
    }
  };
  subscribe((state, before) => {
    if (state.doc === before.doc && state.pending === before.pending && state.base === before.base) return;
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY);
  });
  window.addEventListener("pagehide", save);
  window.addEventListener("beforeunload", (e) => {
    const { base, pending } = getState();
    // 기록 권한이 없는 탭의 변경은 허브에 닿지 않으면 닫을 때 사라진다
    if (!isWriter && isDirty() && (base === null || pending.length > 0)) e.preventDefault();
  });

  // 앞선 탭이 닫히면 권한이 넘어온다. 이 탭이 열린 뒤 그 탭이 남긴 내용을 먼저 받아들인다
  void navigator.locks.request("graph-draw:writer", () => {
    const text = localStorage.getItem(KEY);
    if (text !== null && text !== loadedText) mergeStored(text, isDirty());
    isWriter = true;
    save();
    return new Promise(() => {}); // 탭이 닫힐 때까지 놓지 않는다
  });
}

function mergeStored(text: string, dirty: boolean): void {
  const stored = parseStored(text);
  const { tabId, base, pending } = useStore.getState();
  if (stored?.base && base && stored.base.id === base.id && stored.tabId === tabId) {
    const known = new Set([...settled, ...pending.map((tx) => tx.txId)]);
    const missing = stored.pending.filter((tx) => !known.has(tx.txId));
    if (missing.length === 0) return;
    const merged = [...missing, ...pending];
    load({ tabId, base, pending: merged, doc: replay(base, merged) });
  } else if (stored && !dirty) load(stored);
  else setAside(text, "other-tab", "다른 탭에서 편집하던 문서가 이 탭의 문서와 다릅니다.");
}

function setAside(text: string, suffix: string, reason: string): void {
  localStorage.setItem(`${KEY}:${suffix}`, text);
  notify(`${reason} 원본은 localStorage의 "${KEY}:${suffix}"에 보관했습니다.`);
}

function parseStored(text: string): Replica | null {
  const doc = parseWorkflow(text);
  if (doc) return { tabId: null, base: null, pending: [], doc };
  try {
    const { tabId, base, pending } = Linked.parse(JSON.parse(text));
    return { tabId, base, pending, doc: replay(base, pending) };
  } catch {
    return null;
  }
}

export function parseWorkflow(text: string): Workflow | null {
  try {
    return Workflow.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
