import type { Tabs } from "@graph-draw/shared-schema";
import { Plus, X } from "lucide-react";
import { closeTab, createTab, goToTab } from "../socket.ts";
import { useStore } from "../store.ts";

type Tab = Tabs["items"][number];

/** 폴더의 모든 그래프 파일. 누르면 열고, 열린 파일은 닫을 수 있다 */
export function Sidebar() {
  const tabs = useStore((s) => s.tabs);
  if (!tabs) return null;
  const files = tabs.items.toSorted((a, b) => a.title.localeCompare(b.title, "ko") || a.tabId.localeCompare(b.tabId));
  return (
    <nav aria-label="그래프 파일" className="flex w-52 shrink-0 flex-col gap-1 border-r border-line bg-(--surface) p-2">
      <div className="flex items-center justify-between pl-2 text-[12px] font-semibold">
        그래프<NewTab />
      </div>
      <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
        {files.map((tab) => <li key={tab.tabId}><Item tab={tab} active={tab.tabId === tabs.active} /></li>)}
      </ul>
    </nav>
  );
}

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  if (!tabs) return null;
  return (
    <nav aria-label="열린 탭" className="flex shrink-0 items-center gap-1 border-b border-line bg-(--surface) px-2 py-1">
      <ul className="flex min-w-0 gap-1 overflow-x-auto">
        {tabs.items.filter((tab) => tab.opened).map((tab) => (
          <li key={tab.tabId} className="max-w-60 min-w-24 shrink"><Item tab={tab} active={tab.tabId === tabs.active} /></li>
        ))}
      </ul>
      <NewTab />
    </nav>
  );
}

function Item({ tab: { tabId, title, opened }, active }: { tab: Tab; active: boolean }) {
  const online = useStore((s) => s.sync === "online");
  // 마지막 빈 탭은 닫아도 다시 빈 탭이 된다
  const last = useStore((s) => s.doc.nodes.length === 0 && s.tabs!.items.filter((tab) => tab.opened).length === 1);
  return (
    <div className="doc-item" data-opened={opened || undefined} data-active={active || undefined}>
      <button type="button" className="doc-open" title={online ? title : `${title}\n허브에 연결되면 탭을 바꿀 수 있습니다`} aria-current={active || undefined} disabled={!online} onClick={() => { if (!active) goToTab(tabId); }}>
        {title}
      </button>
      {opened && (
        <button type="button" className="doc-close" aria-label={`${title} 닫기`} title={last ? "마지막 빈 탭은 닫을 수 없습니다" : "닫기"} disabled={!online || last} onClick={() => closeTab(tabId)}>
          <X size={13} aria-hidden />
        </button>
      )}
    </div>
  );
}

function NewTab() {
  const online = useStore((s) => s.sync === "online");
  return (
    <button type="button" className="tool" aria-label="새 그래프" title="새 그래프" disabled={!online} onClick={createTab}>
      <Plus size={15} aria-hidden />
    </button>
  );
}
