import { BaseEdge, EdgeLabelRenderer, useInternalNode, type ConnectionLineComponentProps, type EdgeProps, type InternalNode } from "@xyflow/react";
import { memo, useLayoutEffect, useRef } from "react";
import { setEditing, syncFlow, useStore } from "../store.ts";
import { Tags } from "./NodeCard.tsx";
import { anchor, facingSides, route, type Box } from "./route.ts";
import { Editable } from "./TextEditor.tsx";
import type { FlowEdge, FlowNode } from "./toFlow.ts";

export const LinkEdge = memo(function LinkEdge({ id, source, target, data, selected }: EdgeProps<FlowEdge>) {
  const start = useInternalNode<FlowNode>(source);
  const end = useInternalNode<FlowNode>(target);
  const from = start ? boxOf(start) : null;
  const to = end ? boxOf(end) : null;
  const editing = useStore((s) => (s.editing?.kind === "edge" && s.editing.id === id ? s.editing.field : null));
  const lit = useStore((s) => s.lit?.has(id));
  const dim = lit === false;
  // 다른 그룹으로 가는 선은 여러 카드를 가로지르므로, 추적하거나 끝을 선택할 때만 진하게 그린다
  const faint = lit === undefined && !selected && start?.parentId !== end?.parentId && !start?.selected && !end?.selected;
  const obstacles = useStore((s) => s.obstacles);
  const line = useRef<SVGGElement>(null);
  const geometry = from && to && data ? route(from, to, data.projected, data.labelAt, obstacles) : null;
  // React Flow는 재연결 손잡이를 자기 핸들 위치에 두므로 실제 선의 끝으로 옮긴다(theme.css의 edgeupdater)
  useLayoutEffect(() => {
    const style = line.current?.closest<SVGGElement>(".react-flow__edge")?.style;
    if (!style || !geometry) return;
    const [start, end] = geometry.grips;
    style.setProperty("--source-x", `${start.x}px`);
    style.setProperty("--source-y", `${start.y}px`);
    style.setProperty("--target-x", `${end.x}px`);
    style.setProperty("--target-y", `${end.y}px`);
  });
  if (!geometry || !data) return null;

  const { projected } = data;
  const { path, x, y } = geometry;
  const single = projected.members.length === 1 ? projected.members[0]! : null;
  const arrow = selected ? "url(#arrow-selected)" : "url(#arrow)";
  const ends = single?.arrow ?? "end";
  const ref = { kind: "edge", id } as const;
  const open = selected || editing !== null;
  const hasText = single !== null && (single.label || single.subtext || single.tags.length > 0);

  return (
    <>
      <g ref={line} data-dim={dim || undefined} data-faint={faint || undefined}>
        <BaseEdge
          path={path}
          className="link"
          data-line={single?.line ?? "solid"}
          {...(ends !== "none" && { markerEnd: arrow })}
          {...(ends === "both" && { markerStart: arrow })}
        />
      </g>
      {(single === null || hasText || editing) && (
        <EdgeLabelRenderer>
          <div
            className="link-label nodrag nopan"
            data-selected={selected || undefined}
            data-id={id}
            data-open={(open && single !== null) || undefined}
            data-dim={dim || undefined}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
            onClick={() => syncFlow([id])}
            onDoubleClick={(e) => {
              if (!single) return;
              const field = (e.target as Element).closest<HTMLElement>("[data-field]")?.dataset.field;
              setEditing({ ...ref, field: field === "subtext" || field === "tags" ? field : "label" });
            }}
          >
            {single === null ? (
              <span className="count" data-faint={faint || undefined} title="접힌 그룹으로 모인 연결">{projected.members.length}</span>
            ) : (
              <>
                <Editable target={{ ...ref, field: "label" }} active={editing}>
                  {single.label && <p className="label" data-field="label">{single.label}</p>}
                </Editable>
                <Editable target={{ ...ref, field: "subtext" }} active={editing}>
                  {single.subtext && <p className="subtext" data-field="subtext">{single.subtext}</p>}
                </Editable>
                <Editable target={{ ...ref, field: "tags" }} active={editing}>
                  <Tags tags={open ? single.tags : single.tags.slice(0, 2)} hidden={open ? 0 : Math.max(0, single.tags.length - 2)} />
                </Editable>
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

function boxOf(node: InternalNode<FlowNode>): Box {
  return {
    ...node.internals.positionAbsolute,
    width: node.width ?? node.measured.width ?? 0,
    height: node.height ?? node.measured.height ?? 0,
    shape: node.data.node.type,
  };
}

/** 연결하는 동안의 미리 보기. 완성된 엣지처럼 포인터를 마주 보는 면에서 시작한다 */
export function ConnectionLine({ fromNode, toX, toY }: ConnectionLineComponentProps<FlowNode>) {
  const box = boxOf(fromNode);
  const [side] = facingSides(box, { x: toX, y: toY, width: 0, height: 0, shape: "process" });
  const { x, y } = anchor(box, side, 0);
  return <path className="connection-line" d={`M ${x} ${y} L ${toX} ${toY}`} />;
}

export const ArrowMarkers = () => (
  <svg className="markers" aria-hidden>
    <defs>
      {["arrow", "arrow-selected"].map((id) => (
        <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M0 0.8 L10 5 L0 9.2Z" />
        </marker>
      ))}
    </defs>
  </svg>
);
