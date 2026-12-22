import { useState } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * 포커스를 잃을 때 저장하는 입력창의 속성. 입력하는 동안에는 다른 곳에서 바뀐 값이 끼어들지 않는다.
 * Enter 확정, Shift+Enter 줄바꿈, Esc 취소.
 */
export function useDraft(value: string, save: (text: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? value,
    onChange: (e: React.ChangeEvent<Field>) => setDraft(e.currentTarget.value),
    onBlur: (e: React.FocusEvent<Field>) => {
      setDraft(null);
      if (draft !== null && e.currentTarget.dataset.cancelled === undefined) save(draft);
      delete e.currentTarget.dataset.cancelled;
    },
    onKeyDown: (e: React.KeyboardEvent<Field>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") e.currentTarget.dataset.cancelled = "";
      if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        e.currentTarget.blur();
      }
    },
  };
}
