import type { GraphNode, Size } from "@graph-draw/shared-schema";
import type { NodeProps } from "@xyflow/react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { resizeNode } from "../actions.ts";
import { useStore } from "../store.ts";
import { CategoryIcon } from "../category.tsx";
import { fit, insets } from "./fit.ts";
import { Ports, Resizer } from "./Ports.tsx";
import { HEXAGON_CUT } from "./route.ts";
import { Editable } from "./TextEditor.tsx";
import type { CardNode } from "./toFlow.ts";

export const NodeCard = memo(function NodeCard({ id, data: { node }, selected, dragging, width, height }: NodeProps<CardNode>) {
  const editing = useStore((s) => (s.editing?.kind === "node" && s.editing.id === id ? s.editing.field : null));
  const solo = useStore((s) => s.soloId === id);
  const dim = useStore((s) => s.lit !== null && !s.lit.has(id));
  // 리사이즈 중에는 문서보다 React Flow의 값이 앞선다
  const size: Size = { width: width ?? node.size.width, height: height ?? node.size.height };

  const body = useRef<HTMLDivElement>(null);
  // 내용이 잘린 것을 확인한 노드. 내용이 바뀌면 객체도 바뀌므로 줄인 상태에서 다시 확인한다
  const [clipped, setClipped] = useState<GraphNode | null>(null);
  const [resizing, setResizing] = useState(false);
  const open = editing !== null || (solo && !dragging && !resizing && clipped === node);
  useLayoutEffect(() => {
    if (solo && !dragging && !open && isClipped(body.current!)) setClipped(node);
  }, [solo, dragging, open, node, size.width, size.height]);

  const [grown, setGrown] = useState(0);
  useLayoutEffect(() => {
    if (!open) return;
    const element = body.current!;
    const measure = () => {
      setGrown(element.offsetHeight);
      if (element.offsetHeight > size.height + 1) setClipped(node);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [open, node, size.height]);

  // 마름모는 세로로 늘려도 글자 자리가 거의 늘지 않아, 내용이 넘칠 때만 사각형으로 바꾼다
  const type = open && clipped === node && node.type === "decision" ? "process" : node.type;
  const shape: Size = open
    ? { width: type === "decision" ? size.width : Math.max(size.width, 220), height: Math.max(size.height, grown) }
    : size;
  const pad = insets(type, size);
  const lines = fit(node, size);
  const tags = open ? node.tags : node.tags.slice(0, lines.tags);
  const target = { kind: "node", id } as const;

  return (
    <div className="card" data-type={type} data-category={node.category} data-open={open || undefined} data-dim={dim || undefined}>
      <div className="card-face" style={{ ...(open ? { width: shape.width } : shape), left: (size.width - shape.width) / 2 }}>
        <Outline type={type} {...shape} />
        <div
          ref={body}
          className="card-body"
          style={{ padding: `${pad.top}px ${pad.x}px ${pad.bottom}px`, [open ? "minHeight" : "height"]: size.height }}
        >
          <Editable target={{ ...target, field: "label" }} active={editing}>
            <p className="label" data-field="label" data-clamp style={{ WebkitLineClamp: open ? "none" : lines.labelLines }}>{node.label}</p>
          </Editable>
          <Editable target={{ ...target, field: "subtext" }} active={editing}>
            {node.subtext && (open || lines.subtextLines > 0) && (
              <p className="subtext" data-field="subtext" data-clamp style={{ WebkitLineClamp: open ? "none" : lines.subtextLines }}>{node.subtext}</p>
            )}
            {node.subtext && !open && lines.subtextLines === 0 && <span data-clipped hidden />}
          </Editable>
          <Editable target={{ ...target, field: "tags" }} active={editing}>
            <Tags tags={tags} hidden={node.tags.length - tags.length} />
          </Editable>
        </div>
        <CategoryIcon category={node.category} className="card-icon" />
        <Ports />
        {selected && solo && editing === null && (
          <Resizer
            min={{ width: 100, height: 48 }}
            onStart={() => setResizing(true)}
            onEnd={(next) => {
              setResizing(false);
              resizeNode(id, next);
            }}
          />
        )}
      </div>
    </div>
  );
});

export function Tags({ tags, hidden }: { tags: readonly string[]; hidden: number }) {
  if (tags.length === 0 && hidden === 0) return null;
  return (
    <ul className="tags" data-field="tags">
      {tags.map((tag) => <li key={tag}>{tag}</li>)}
      {hidden > 0 && <li data-clipped aria-label={`태그 ${hidden}개 더 있음`}>+{hidden}</li>}
    </ul>
  );
}

function isClipped(body: HTMLElement): boolean {
  if (body.querySelector("[data-clipped]")) return true;
  return [...body.querySelectorAll<HTMLElement>("[data-clamp]")].some((e) => e.scrollHeight > e.clientHeight + 1);
}

function Outline({ type, width: w, height: h }: Size & { type: Exclude<GraphNode["type"], "group"> }) {
  // 1.5px 선이 잘리지 않도록 반만큼 안쪽에 그린다
  const o = 0.75, r = w - o, b = h - o;
  return (
    <svg className="shape" width={w} height={h} aria-hidden>
      {type === "process" && <rect x={o} y={o} width={w - 2 * o} height={h - 2 * o} rx={5} />}
      {type === "decision" && <path d={`M${w / 2} ${o} L${r} ${h / 2} L${w / 2} ${b} L${o} ${h / 2}Z`} />}
      {type === "service" && <path d={`M${HEXAGON_CUT} ${o} H${w - HEXAGON_CUT} L${r} ${h / 2} L${w - HEXAGON_CUT} ${b} H${HEXAGON_CUT} L${o} ${h / 2}Z`} />}
      {type === "database" && (
        <>
          <path d={`M${o} 9 A${w / 2 - o} 8 0 0 1 ${r} 9 V${h - 9} A${w / 2 - o} 8 0 0 1 ${o} ${h - 9}Z`} />
          <path className="detail" d={`M${o} 9 A${w / 2 - o} 8 0 0 0 ${r} 9`} />
        </>
      )}
      {type === "note" && (
        <>
          <path d={`M${o} ${o} H${w - 16} L${r} 16 V${b} H${o}Z`} />
          <path className="detail" d={`M${w - 16} ${o} V16 H${r}`} />
        </>
      )}
    </svg>
  );
}
