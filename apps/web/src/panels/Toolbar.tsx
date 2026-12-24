import type { GraphNode } from "@graph-draw/shared-schema";
import {
  Cylinder, Diamond, FolderOpen, Grid3x3, Group, Hexagon, LoaderCircle, Maximize, Moon, MoveDown, MoveRight,
  Network, Redo2, Save, Search, Square, StickyNote, Sun, Undo2, Waypoints, type LucideIcon,
} from "lucide-react";
import { useRef } from "react";
import { addNode, autoLayout, fitView, NODE_NAMES, openFile, saveFile } from "../actions.ts";
import { NODE_DRAG_TYPE } from "../canvas/Canvas.tsx";
import { dispatch, redo, setGrid, setTheme, toggleTracing, undo, useStore } from "../store.ts";

const SHAPES: [GraphNode["type"], LucideIcon][] = [
  ["process", Square], ["decision", Diamond], ["database", Cylinder],
  ["service", Hexagon], ["note", StickyNote], ["group", Group],
];

export function Toolbar() {
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const direction = useStore((s) => s.doc.direction);
  const theme = useStore((s) => s.theme);
  const grid = useStore((s) => s.grid);
  const tracing = useStore((s) => s.tracing);
  const busy = useStore((s) => s.busy);
  const file = useRef<HTMLInputElement>(null);

  return (
    <div role="toolbar" aria-label="편집 도구" className="panel absolute bottom-4 left-1/2 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto p-1">
      {SHAPES.map(([type, Icon]) => (
        <Tool
          key={type}
          label={`${NODE_NAMES[type]} 추가`}
          Icon={Icon}
          onClick={() => addNode(type)}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(NODE_DRAG_TYPE, type);
            e.dataTransfer.effectAllowed = "copy";
          }}
        />
      ))}
      <Divider />
      <Tool label="실행 취소 (Ctrl+Z)" Icon={Undo2} onClick={undo} disabled={!canUndo} />
      <Tool label="다시 실행 (Ctrl+Shift+Z)" Icon={Redo2} onClick={redo} disabled={!canRedo} />
      <Divider />
      <Tool label="연결 추적 (T)" Icon={Waypoints} aria-pressed={tracing} onClick={toggleTracing} />
      <Tool label={busy ? "정렬하는 중" : "자동 정렬"} Icon={busy ? LoaderCircle : Network} aria-busy={busy} disabled={busy} onClick={() => void autoLayout()} />
      <Tool
        label={direction === "RIGHT" ? "자동 정렬 방향: 오른쪽" : "자동 정렬 방향: 아래"}
        Icon={direction === "RIGHT" ? MoveRight : MoveDown}
        onClick={() => dispatch([{ op: "doc.update", patch: { direction: direction === "RIGHT" ? "DOWN" : "RIGHT" } }])}
      />
      <Tool label="노드 검색 (Ctrl+K)" Icon={Search} onClick={() => useStore.setState({ searching: true })} />
      <Tool label="화면에 맞추기" Icon={Maximize} onClick={fitView} />
      <Divider />
      <Tool label={grid === "dots" ? "블루프린트 격자로 바꾸기" : "점 격자로 바꾸기"} Icon={Grid3x3} onClick={() => setGrid(grid === "dots" ? "lines" : "dots")} />
      <Tool label={theme === "dark" ? "라이트 모드" : "다크 모드"} Icon={theme === "dark" ? Sun : Moon} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} />
      <Tool label="JSON 열기" Icon={FolderOpen} onClick={() => file.current!.click()} />
      <Tool label="JSON 저장 (Ctrl+S)" Icon={Save} onClick={saveFile} />
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const [selected] = e.currentTarget.files ?? [];
          e.currentTarget.value = ""; // 같은 파일을 다시 열 수 있게 한다
          if (selected) void openFile(selected);
        }}
      />
    </div>
  );
}

function Tool({ label, Icon, ...props }: { label: string; Icon: LucideIcon } & React.ComponentProps<"button">) {
  return (
    <button type="button" className="tool" aria-label={label} title={label} {...props}>
      <Icon size={17} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

const Divider = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />;
