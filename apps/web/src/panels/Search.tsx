import type { GraphNode } from "@graph-draw/shared-schema";
import { useState } from "react";
import { goToNode } from "../canvas/navigate.ts";
import { searchNodes } from "../canvas/search.ts";
import { useStore } from "../store.ts";

const LIMIT = 50;
const close = () => useStore.setState({ searching: false });
/** 컴포넌트 밖에 두어 처음 열릴 때만 실행한다 */
const show = (dialog: HTMLDialogElement | null) => dialog?.showModal();

export function Search() {
  return useStore((s) => s.searching) ? <SearchDialog /> : null;
}

/** 라벨, 설명, 태그로 노드를 찾아 이동한다. 접힌 그룹 안의 노드도 찾는다 */
function SearchDialog() {
  const nodes = useStore((s) => s.doc.nodes);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const found = searchNodes(nodes, query);
  const shown = found.slice(0, LIMIT);
  const active = shown[Math.min(index, shown.length - 1)];
  const parents = new Map(nodes.map((n) => [n.id, n.label]));
  const go = (node: GraphNode) => {
    close();
    void goToNode(node.id);
  };
  return (
    <dialog
      ref={show}
      aria-label="노드 검색"
      className="panel mx-auto mt-24 w-96 max-w-[calc(100%-2rem)] p-2 text-(--ink) backdrop:bg-black/20"
      onClose={close}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <input
        className="search-input"
        role="combobox"
        aria-label="검색어"
        aria-expanded={shown.length > 0}
        aria-controls="search-results"
        aria-activedescendant={active && `found-${active.id}`}
        placeholder="이름, 설명, 태그로 찾기"
        value={query}
        onChange={(e) => {
          setQuery(e.currentTarget.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return; // 한글 조합을 끝내는 Enter
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (step !== 0 && shown.length > 0) {
            e.preventDefault();
            const next = (shown.indexOf(active!) + step + shown.length) % shown.length;
            setIndex(next);
            document.getElementById(`found-${shown[next]!.id}`)?.scrollIntoView({ block: "nearest" });
          } else if (e.key === "Enter" && active) {
            e.preventDefault();
            go(active);
          }
        }}
      />
      <ul id="search-results" role="listbox" aria-label="검색 결과" className="mt-2 max-h-80 overflow-y-auto text-[12px]">
        {shown.map((node) => (
          <li key={node.id} id={`found-${node.id}`} role="option" aria-selected={node === active} className="trace-link cursor-pointer" onClick={() => go(node)}>
            <span className="min-w-0 flex-1 break-words">
              {node.label || "이름 없음"}
              {node.subtext && <span className="line-clamp-1 text-[11px] text-muted">{node.subtext}</span>}
            </span>
            {node.parentId !== null && <span className="max-w-32 shrink-0 truncate text-muted">{parents.get(node.parentId)}</span>}
          </li>
        ))}
      </ul>
      <p role="status" className="px-1.5 pt-1 text-[11px] text-muted">
        {found.length === 0 ? "찾는 노드가 없습니다." : found.length > LIMIT ? `${found.length}개 중 ${LIMIT}개만 표시합니다. 검색어를 더 입력하세요.` : `${found.length}개`}
      </p>
    </dialog>
  );
}
