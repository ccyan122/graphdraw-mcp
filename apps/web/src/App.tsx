import { Cloud, CloudOff, X } from "lucide-react";
import { useEffect } from "react";
import { deleteSelected, openSample, saveFile } from "./actions.ts";
import { Canvas } from "./canvas/Canvas.tsx";
import { navigateByKey } from "./canvas/navigate.ts";
import { Inspector } from "./panels/Inspector.tsx";
import { Sidebar, TabBar } from "./panels/Tabs.tsx";
import { Toolbar } from "./panels/Toolbar.tsx";
import { choose } from "./socket.ts";
import { useDraft } from "./useDraft.ts";
import { dispatch, redo, setEditing, toggleTracing, undo, useStore } from "./store.ts";

export function App() {
  const canvasKey = useStore((s) => s.canvasKey);
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", blurOnOutsideClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", blurOnOutsideClick, true);
    };
  }, []);
  return (
    <main className="fixed inset-0 flex">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TabBar />
        <div className="relative min-h-0 flex-1">
          <Canvas key={canvasKey} />
          <Title key={`title-${canvasKey}`} />
          <EmptyHint />
          <Toolbar />
          <Inspector key={`inspector-${canvasKey}`} />
          <ChooseDocument />
          <Toast />
        </div>
      </div>
    </main>
  );
}

const isTyping = (element: Element | null) => element?.matches("input, textarea, select") ?? false;

function onKeyDown(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === "s") {
    e.preventDefault();
    if (isTyping(document.activeElement)) (document.activeElement as HTMLElement).blur();
    saveFile();
    return;
  }
  // 포커스가 있는 노드의 방향키 이동은 React Flow가 이미 처리했다
  if (isTyping(e.target as Element) || e.defaultPrevented) return;
  if (mod && key === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (mod && key === "y") {
    e.preventDefault();
    redo();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteSelected(e.shiftKey);
  } else if (e.key === "F2") {
    const { soloId } = useStore.getState();
    if (soloId !== null) setEditing({ kind: "node", id: soloId, field: "label" });
  } else if (e.code === "KeyT" && !mod && !e.altKey && !e.repeat) { // 한글 입력 상태에서는 key가 달라진다
    e.preventDefault();
    toggleTracing();
  } else if (navigateByKey(e)) e.preventDefault();
}

/** 캔버스는 mousedown의 기본 동작을 막아 입력창의 포커스가 풀리지 않는다. 직접 풀어 입력을 확정한다 */
function blurOnOutsideClick(e: PointerEvent) {
  const active = document.activeElement;
  if (isTyping(active) && !active!.contains(e.target as globalThis.Node)) (active as HTMLElement).blur();
}

function Title() {
  const title = useStore((s) => s.doc.title);
  const draft = useDraft(title, (text) => {
    const next = text.trim();
    if (next && next !== title) dispatch([{ op: "doc.update", patch: { title: next } }]);
  });
  return (
    <div className="absolute top-4 left-4 w-72">
      <input className="title-input w-full" aria-label="문서 제목" maxLength={200} {...draft} />
      <SyncStatus />
    </div>
  );
}

function SyncStatus() {
  const sync = useStore((s) => s.sync);
  const waiting = useStore((s) => s.pending.length);
  const text = sync === "online" ? "파일에 저장됨"
    : waiting > 0 ? `허브 연결 끊김 · 보낼 변경 ${waiting}개` : "허브 연결 안 됨 · 이 브라우저에만 저장";
  return (
    <p className="flex items-center gap-1.5 px-2 text-[11px] text-muted" data-sync={sync}>
      {sync === "online" ? <Cloud size={12} aria-hidden /> : <CloudOff size={12} aria-hidden />}{text}
    </p>
  );
}

/** 자동으로 합치면 한쪽을 잃을 수 있어 사용자에게 묻는다 */
function ChooseDocument() {
  const asking = useStore((s) => s.sync === "choose");
  const title = useStore((s) => s.doc.title);
  if (!asking) return null;
  return (
    <section role="alertdialog" aria-label="문서 선택" className="panel absolute top-4 left-1/2 flex w-96 -translate-x-1/2 flex-col gap-3 p-4 text-[12px]">
      <p>허브에 연결했지만 이 브라우저에서 편집하던 "{title}"이(가) 없습니다. 어떻게 할까요?</p>
      <button type="button" className="button" onClick={() => choose("hub")}>허브 문서 열기 (이 문서는 백업)</button>
      <button type="button" className="button" onClick={() => choose("local")}>이 문서를 새 탭으로 열기</button>
    </section>
  );
}

function EmptyHint() {
  const empty = useStore((s) => s.doc.nodes.length === 0);
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center gap-3 text-center text-[13px] text-muted">
      <p>빈 곳을 더블클릭하거나 아래 도구에서 모양을 골라 시작하세요.</p>
      <button type="button" className="button pointer-events-auto" onClick={() => void openSample()}>예제 열기</button>
    </div>
  );
}

function Toast() {
  const toast = useStore((s) => s.toast);
  const close = () => useStore.setState({ toast: null });
  useEffect(() => {
    if (!toast) return;
    // 할 일이 있는 알림은 놓치지 않도록 직접 닫을 때까지 둔다
    if (toast.action) return;
    const timer = setTimeout(close, 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div role="status" className="absolute bottom-20 left-1/2 -translate-x-1/2">
      {toast && (
        <div className="panel flex max-w-lg items-center gap-3 px-3 py-2 text-[12px]">
          <p>{toast.text}</p>
          {toast.action && (
            <>
              <button type="button" className="button shrink-0" onClick={toast.action.run}>{toast.action.label}</button>
              <button type="button" className="tool" aria-label="알림 닫기" onClick={close}><X size={14} aria-hidden /></button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
