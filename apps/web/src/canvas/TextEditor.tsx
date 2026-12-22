import { useRef, useState } from "react";
import { readText, writeText } from "../actions.ts";
import { setEditing, type Editing, type TextField } from "../store.ts";

const FIELDS: TextField[] = ["label", "subtext", "tags"];
const NAMES: Record<TextField, string> = { label: "라벨", subtext: "설명", tags: "태그 (쉼표로 구분)" };
const LIMIT: Record<TextField, number> = { label: 500, subtext: 2000, tags: 840 };

/** 컴포넌트 밖에 두어 처음 열릴 때만 실행한다. 인라인 ref는 다시 렌더링할 때마다 불려 입력 중인 글을 선택해 버린다 */
const focusAll = (element: HTMLTextAreaElement | null) => {
  element?.focus({ preventScroll: true });
  element?.select();
};

/** 캔버스 안에서 바로 고치는 입력창. Enter 확정, Shift+Enter 줄바꿈, Esc 취소, Tab 다음 항목 */
export function TextEditor({ target }: { target: Editing }) {
  const closed = useRef(false);
  // 입력하는 동안 다른 곳에서 값이 바뀌어도 입력창은 그대로 두고, 고치지 않았으면 그 값을 덮어쓰지 않는다
  const [initial] = useState(() => readText(target));
  const close = (element: HTMLTextAreaElement, save: boolean, next: Editing | null) => {
    if (closed.current) return; // 닫히면서 발생하는 blur가 다시 저장하지 않게 한다
    closed.current = true;
    if (save && element.value !== initial) writeText(target, element.value);
    setEditing(next);
  };
  return (
    <textarea
      // React Flow가 드래그, 이동, 확대로 처리하지 않게 하는 클래스
      className={`editor nodrag nopan nowheel ${target.field}`}
      aria-label={NAMES[target.field]}
      placeholder={NAMES[target.field]}
      maxLength={LIMIT[target.field]}
      rows={1}
      defaultValue={initial}
      ref={focusAll}
      onBlur={(e) => close(e.currentTarget, true, null)}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return; // 한글 조합을 끝내는 Enter
        if (e.key === "Escape") close(e.currentTarget, false, null);
        else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          close(e.currentTarget, true, null);
        } else if (e.key === "Tab") {
          e.preventDefault();
          const step = e.shiftKey ? FIELDS.length - 1 : 1;
          const field = FIELDS[(FIELDS.indexOf(target.field) + step) % FIELDS.length]!;
          close(e.currentTarget, true, { ...target, field });
        }
      }}
    />
  );
}

/** 편집 중이면 입력창을, 아니면 내용을 보여 준다 */
export function Editable({ target, active, children }: {
  target: Editing; active: TextField | null; children: React.ReactNode;
}) {
  return active === target.field ? <TextEditor key={target.field} target={target} /> : children;
}
