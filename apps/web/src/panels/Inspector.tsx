import type { GraphEdge, GraphNode, Op, ProjectedEdge } from "@graph-draw/shared-schema";
import { Trash2 } from "lucide-react";
import { useMemo } from "react";
import { autoLayout, deleteSelected, flowInstance, NODE_NAMES, readText, toggleGroup, writeText } from "../actions.ts";
import { goToNode } from "../canvas/navigate.ts";
import { absolutePosition } from "../canvas/place.ts";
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
  const only = nodes.length + edges.length === 1 ? (nodes[0] ?? edges[0])!.id : null;
  // 선택한 순간에만 자리를 고른다. 화면을 옮길 때마다 패널이 뛰지 않게 한다
  const left = useMemo(() => only !== null && !dragging && isUnderPanel(only), [only, dragging]);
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
      return <Panel left={left} title={`묶인 연결 ${edge!.members.length}개`}><Bundle members={edge!.members} nodes={doc.nodes} /></Panel>;
    }
    title = "연결";
    content = <EdgeFields key={edge!.id} projected={edge!} />;
  }
  const hasGroup = nodes.some((n) => n.type === "group");
  return (
    <Panel left={left} title={title}>
      {content}
      <button type="button" className="button danger" onClick={() => deleteSelected(false)}>
        <Trash2 size={14} aria-hidden />{!hasGroup ? "삭제" : nodes.length === 1 ? "그룹만 삭제" : "선택한 항목만 삭제"}
      </button>
      {hasGroup && (
        <button type="button" className="button danger" onClick={() => deleteSelected(true)}>
          <Trash2 size={14} aria-hidden />그룹과 내부 노드 모두 삭제
        </button>
      )}
    </Panel>
  );
}

const PANEL_SPACE = 16 + 256;

/** 오른쪽 패널이 덮을 자리인지. 덮으면 더블클릭의 두 번째 클릭이 패널에 떨어진다 */
function isUnderPanel(id: string): boolean {
  const flow = flowInstance();
  if (!flow) return false;
  const canvas = document.querySelector(".react-flow")!.getBoundingClientRect();
  const { doc, nodes } = useStore.getState();
  const node = nodes.find((n) => n.id === id);
  let from: number, to: number;
  if (node) {
    const at = absolutePosition(new Map(doc.nodes.map((n) => [n.id, n])), id);
    from = flow.flowToScreenPosition(at).x;
    to = from + node.width! * flow.getZoom();
  } else {
    const label = document.querySelector(`.link-label[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    if (!label) return false;
    ({ left: from, right: to } = label);
  }
  // 양쪽에 다 걸치는 큰 그룹은 옮겨도 가려진다
  return to > canvas.right - PANEL_SPACE && from < canvas.right && from > canvas.left + PANEL_SPACE;
}

const Panel = ({ left, title, children }: { left: boolean; title: string; children: React.ReactNode }) => (
  <aside aria-label="속성" className={`panel absolute flex w-64 ${left ? "top-20 left-4 max-h-[calc(100%-11rem)]" : "top-4 right-4 max-h-[calc(100%-7rem)]"} flex-col gap-3 overflow-y-auto p-3`}>
    <h2 className="text-[13px] font-semibold">{title}</h2>
    {children}
  </aside>
);

function NodeFields({ node }: { node: GraphNode }) {
  const busy = useStore((s) => s.busy);
  return (
    <>
      <TracePanel />
      <TextFields kind="node" item={node} />
      <CategoryPicker nodes={[node]} />
      {node.type === "group" ? (
        <>
          <button type="button" className="button" onClick={() => toggleGroup(node.id)}>{node.collapsed ? "펼치기" : "접기"}</button>
          {!node.collapsed && <button type="button" className="button" disabled={busy} onClick={() => void autoLayout(node.id)}>내부 정렬</button>}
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

function EdgeFields({ projected: { members, rerouted } }: { projected: ProjectedEdge }) {
  const edge = members[0]!;
  const update = (patch: Extract<Op, { op: "edge.update" }>["patch"]) => dispatch([{ op: "edge.update", id: edge.id, patch }]);
  return (
    <>
      <TextFields kind="edge" item={edge} />
      <Select label="선" value={edge.line} options={[["solid", "실선"], ["dashed", "파선"], ["dotted", "점선"]]} onChange={(line) => update({ line })} />
      <Select label="화살표" value={edge.arrow} options={[["end", "끝"], ["both", "양쪽"], ["none", "없음"]]} onChange={(arrow) => update({ arrow })} />
      <Select label="시작 면" disabled={rerouted.source} value={edge.sourceSide ?? ""} options={SIDES} onChange={(side) => update({ sourceSide: side || null })} />
      <Select label="끝 면" disabled={rerouted.target} value={edge.targetSide ?? ""} options={SIDES} onChange={(side) => update({ targetSide: side || null })} />
      {(rerouted.source || rerouted.target) && (
        <p className="text-[11px] text-muted">접힌 그룹에 연결된 쪽은 면이 자동으로 정해집니다. 면이나 끝점을 바꾸려면 그룹을 펼치세요.</p>
      )}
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
            <NodeLink id={edge.source} name={name(edge.source)} /> → <NodeLink id={edge.target} name={name(edge.target)} />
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

/** 접힌 그룹 안에 있으면 펼치고 이동한다 */
const NodeLink = ({ id, name }: { id: string; name: string }) => (
  <button type="button" className="text-left underline underline-offset-2" aria-label={`${name}(으)로 이동`} onClick={() => void goToNode(id)}>{name}</button>
);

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

function Select<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; disabled?: boolean; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void;
}) {
  return (
    <label className="field row">
      {label}
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      </select>
    </label>
  );
}
