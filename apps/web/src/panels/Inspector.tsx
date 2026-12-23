import type { GraphEdge, GraphNode, Op } from "@graph-draw/shared-schema";
import { Trash2 } from "lucide-react";
import { autoLayout, deleteSelected, NODE_NAMES, readText, toggleGroup, writeText } from "../actions.ts";
import { CATEGORIES } from "../category.tsx";
import { dispatch, useStore, type Editing, type TextField } from "../store.ts";
import { useDraft } from "../useDraft.ts";
import { TracePanel } from "./TracePanel.tsx";

/** 선택했을 때만 나타나는 속성 패널 */
export function Inspector() {
  const doc = useStore((s) => s.doc);
  const flowNodes = useStore((s) => s.nodes);
  const flowEdges = useStore((s) => s.edges);
  const dragging = useStore((s) => s.dragging.size > 0);

  const selected = new Set(flowNodes.filter((n) => n.selected).map((n) => n.id));
  const nodes = doc.nodes.filter((n) => selected.has(n.id));
  const edges = flowEdges.filter((e) => e.selected).map((e) => e.data!.projected);
  if (dragging || nodes.length + edges.length === 0) return null;

  const [node] = nodes;
  const [edge] = edges;
  let title = `${nodes.length + edges.length}개 선택`;
  let content = nodes.length > 0 ? <CategoryPicker nodes={nodes} /> : null;
  if (nodes.length === 1 && edges.length === 0) {
    title = NODE_NAMES[node!.type];
    content = <NodeFields key={node!.id} node={node!} />;
  } else if (edges.length === 1 && nodes.length === 0) {
    if (edge!.members.length > 1) {
      return <Panel title={`묶인 연결 ${edge!.members.length}개`}><Bundle members={edge!.members} nodes={doc.nodes} /></Panel>;
    }
    title = "연결";
    content = <EdgeFields key={edge!.id} edge={edge!.members[0]!} />;
  }
  return (
    <Panel title={title}>
      {content}
      <button type="button" className="button danger" onClick={() => deleteSelected(false)}>
        <Trash2 size={14} aria-hidden />삭제
      </button>
      {nodes.some((n) => n.type === "group") && (
        <button type="button" className="button danger" onClick={() => deleteSelected(true)}>
          <Trash2 size={14} aria-hidden />안에 있는 노드까지 삭제
        </button>
      )}
    </Panel>
  );
}

const Panel = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <aside aria-label="속성" className="panel absolute top-4 right-4 flex max-h-[calc(100%-7rem)] w-64 flex-col gap-3 overflow-y-auto p-3">
    <h2 className="text-[13px] font-semibold">{title}</h2>
    {children}
  </aside>
);

function NodeFields({ node }: { node: GraphNode }) {
  return (
    <>
      <TracePanel />
      <TextFields kind="node" item={node} />
      <CategoryPicker nodes={[node]} />
      {node.type === "group" ? (
        <>
          <button type="button" className="button" onClick={() => void toggleGroup(node.id)}>{node.collapsed ? "펼치기" : "접기"}</button>
          {!node.collapsed && <button type="button" className="button" onClick={() => void autoLayout(node.id)}>내부 정렬</button>}
        </>
      ) : (
        <Select
          label="모양"
          value={node.type}
          options={(["process", "decision", "database", "service", "note"] as const).map((t) => [t, NODE_NAMES[t]])}
          onChange={(type) => dispatch([{ op: "node.update", id: node.id, patch: { type } }])}
        />
      )}
    </>
  );
}

const SIDES = [["", "자동"], ["top", "위"], ["right", "오른쪽"], ["bottom", "아래"], ["left", "왼쪽"]] as const;

function EdgeFields({ edge }: { edge: GraphEdge }) {
  const update = (patch: Extract<Op, { op: "edge.update" }>["patch"]) => dispatch([{ op: "edge.update", id: edge.id, patch }]);
  return (
    <>
      <TextFields kind="edge" item={edge} />
      <Select label="선" value={edge.line} options={[["solid", "실선"], ["dashed", "파선"], ["dotted", "점선"]]} onChange={(line) => update({ line })} />
      <Select label="화살표" value={edge.arrow} options={[["end", "끝"], ["both", "양쪽"], ["none", "없음"]]} onChange={(arrow) => update({ arrow })} />
      <Select label="시작 면" value={edge.sourceSide ?? ""} options={SIDES} onChange={(side) => update({ sourceSide: side || null })} />
      <Select label="끝 면" value={edge.targetSide ?? ""} options={SIDES} onChange={(side) => update({ targetSide: side || null })} />
    </>
  );
}

function Bundle({ members, nodes }: { members: GraphEdge[]; nodes: GraphNode[] }) {
  const name = (id: string) => nodes.find((n) => n.id === id)?.label || "이름 없음";
  return (
    <ul className="flex flex-col gap-1 text-[12px]">
      {members.map((edge) => (
        <li key={edge.id} className="flex items-start justify-between gap-2 border-t border-line pt-1">
          <span className="min-w-0 py-1.5 break-words">
            {name(edge.source)} → {name(edge.target)}
            {edge.label && <span className="block text-muted">{edge.label}</span>}
          </span>
          <button type="button" className="tool shrink-0" aria-label={`${name(edge.source)}에서 ${name(edge.target)} 연결 삭제`} onClick={() => dispatch([{ op: "edge.delete", id: edge.id }])}>
            <Trash2 size={14} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

function TextFields({ kind, item }: { kind: Editing["kind"]; item: GraphNode | GraphEdge }) {
  const target = (field: TextField): Editing => ({ kind, id: item.id, field });
  return (
    <>
      <TextArea label="라벨" target={target("label")} rows={2} maxLength={500} />
      <TextArea label="설명" target={target("subtext")} rows={3} maxLength={2000} />
      <TextArea label="태그 (쉼표로 구분)" target={target("tags")} rows={1} maxLength={840} />
    </>
  );
}

function TextArea({ label, target, ...props }: { label: string; target: Editing; rows: number; maxLength: number }) {
  return <label className="field">{label}<textarea {...props} {...useDraft(readText(target), (text) => writeText(target, text))} /></label>;
}

function CategoryPicker({ nodes }: { nodes: GraphNode[] }) {
  const common = nodes.every((n) => n.category === nodes[0]!.category) ? nodes[0]!.category : null;
  return (
    <fieldset className="field">
      <legend>분류{common && `: ${CATEGORIES[common].name}`}</legend>
      <div className="mt-1 grid grid-cols-8 gap-1">
        {(Object.keys(CATEGORIES) as GraphNode["category"][]).map((category) => {
          const { name, Icon } = CATEGORIES[category];
          return (
            <button
              key={category}
              type="button"
              className="swatch"
              data-category={category}
              aria-label={name}
              title={name}
              aria-pressed={category === common}
              onClick={() => dispatch(nodes.filter((n) => n.category !== category).map((n) => ({ op: "node.update", id: n.id, patch: { category } })))}
            >
              <Icon size={13} aria-hidden />
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function Select<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void;
}) {
  return (
    <label className="field row">
      {label}
      <select value={value} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      </select>
    </label>
  );
}
