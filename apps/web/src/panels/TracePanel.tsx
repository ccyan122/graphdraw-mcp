import type { GraphNode, TraceDepth, TracedNode } from "@graph-draw/shared-schema";
import { goToNode } from "../canvas/navigate.ts";
import { setTracing, useStore } from "../store.ts";

const DEPTHS: [TraceDepth, string][] = [[1, "1"], [2, "2"], ["all", "전체"]];

/** 추적 중인 노드로 들어오고 나가는 연결. 접힌 그룹 안의 노드도 보여 준다 */
export function TracePanel() {
  const trace = useStore((s) => s.trace);
  const depth = useStore((s) => s.traceDepth);
  const nodes = useStore((s) => s.doc.nodes);
  if (!trace) return null;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <section aria-label="연결 추적" className="flex flex-col gap-2 border-b border-line pb-3 text-[12px]">
      <div role="group" aria-label="추적 단계" className="flex items-center gap-1">
        <span className="mr-auto text-muted">단계</span>
        {DEPTHS.map(([value, name]) => (
          <button key={name} type="button" className="button" aria-pressed={value === depth} onClick={() => setTracing({ traceDepth: value })}>{name}</button>
        ))}
      </div>
      <Links title="들어오는 연결" found={trace.incoming} byId={byId} />
      <Links title="나가는 연결" found={trace.outgoing} byId={byId} />
    </section>
  );
}

function Links({ title, found, byId }: { title: string; found: TracedNode[]; byId: ReadonlyMap<string, GraphNode> }) {
  const items = found
    .map((n) => {
      const { label, parentId } = byId.get(n.id)!;
      return { ...n, label: label || "이름 없음", parent: parentId === null ? "" : byId.get(parentId)!.label };
    })
    .sort((a, b) => a.step - b.step || a.label.localeCompare(b.label) || a.parent.localeCompare(b.parent));
  const heading = `${title} ${items.length}`;
  return (
    <div>
      <h3 className="font-semibold">{heading}</h3>
      {items.length > 0 && (
        <ul aria-label={heading}>
          {items.map(({ id, label, parent, step, guessed }) => (
            <li key={id}>
              <button type="button" className="trace-link" onClick={() => void goToNode(id)}>
                <span className="min-w-0 flex-1 break-words">{label}{parent && <span className="block text-[11px] text-muted">{parent}</span>}</span>
                <span className="shrink-0 text-muted">{guessed && "추정 · "}{step}단계</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
