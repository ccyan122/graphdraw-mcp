import { GROUP_PADDING, type Size } from "@graph-draw/shared-schema";
import type { NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { memo } from "react";
import { resizeNode, toggleGroup } from "../actions.ts";
import { CategoryIcon } from "../category.tsx";
import { useStore } from "../store.ts";
import { Tags } from "./NodeCard.tsx";
import { Ports, Resizer } from "./Ports.tsx";
import { Editable } from "./TextEditor.tsx";
import type { ContainerNode } from "./toFlow.ts";

export const GroupCard = memo(function GroupCard({ id, data: { node, summary } }: NodeProps<ContainerNode>) {
  const editing = useStore((s) => (s.editing?.kind === "node" && s.editing.id === id ? s.editing.field : null));
  const solo = useStore((s) => s.soloId === id);
  const dim = useStore((s) => s.lit !== null && !s.lit.has(id));
  const isTarget = useStore((s) => s.dropTargetId === id);
  const open = solo || editing !== null;
  const target = { kind: "node", id } as const;
  const Chevron = summary ? ChevronRight : ChevronDown;

  return (
    <div className="group-card" data-category={node.category} data-collapsed={summary !== null || undefined} data-drop={isTarget || undefined} data-open={open || undefined} data-dim={dim || undefined}>
      <header>
        <button
          type="button"
          className="toggle nodrag nopan"
          aria-expanded={summary === null}
          aria-label={`${node.label || "그룹"} ${summary ? "펼치기" : "접기"}`}
          onClick={(e) => {
            e.stopPropagation();
            void toggleGroup(id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Chevron size={16} aria-hidden />
        </button>
        <div className="group-text">
          <Editable target={{ ...target, field: "label" }} active={editing}>
            <p className="label" data-field="label">{node.label}</p>
          </Editable>
          <Editable target={{ ...target, field: "subtext" }} active={editing}>
            {node.subtext && (!summary || open) && <p className="subtext" data-field="subtext">{node.subtext}</p>}
          </Editable>
          {summary && <p className="summary">노드 {summary.hiddenNodes}{summary.hiddenEdges > 0 && ` · 내부 연결 ${summary.hiddenEdges}`}</p>}
          <Editable target={{ ...target, field: "tags" }} active={editing}>
            {(!summary || open) && <Tags tags={open ? node.tags : node.tags.slice(0, 2)} hidden={open ? 0 : Math.max(0, node.tags.length - 2)} />}
          </Editable>
        </div>
        <CategoryIcon category={node.category} className="card-icon" />
      </header>
      <Ports />
      {solo && !summary && <GroupResizer id={id} />}
    </div>
  );
});

/** 자식을 자르는 크기로는 줄일 수 없다 */
function GroupResizer({ id }: { id: string }) {
  const nodes = useStore((s) => s.nodes);
  const min: Size = { width: 200, height: 120 };
  for (const child of nodes) {
    if (child.parentId !== id) continue;
    min.width = Math.max(min.width, child.position.x + child.width! + GROUP_PADDING.right);
    min.height = Math.max(min.height, child.position.y + child.height! + GROUP_PADDING.bottom);
  }
  return <Resizer min={min} onEnd={(size) => resizeNode(id, size)} />;
}
