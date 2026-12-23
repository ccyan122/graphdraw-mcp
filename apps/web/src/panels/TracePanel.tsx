import type { TraceDepth, TracedNode } from "@graph-draw/shared-schema";
import { goToNode } from "../canvas/navigate.ts";
import { setTracing, useStore } from "../store.ts";

const DEPTHS: [TraceDepth, string][] = [[1, "1"], [2, "2"], ["all", "전체"]];

/** 추적 중인 노드로 들어오고 나가는 연결. 접힌 그룹 안의 노드도 보여 준다 */
export function TracePanel() {
  const trace = useStore((s) => s.trace);
  const depth = useStore((s) => s.traceDepth);
  const nodes = useStore((s) => s.doc.nodes);
  if (!trace) return null;
  const labels = new Map(nodes.map((n) => [n.id, n.label || "이름 없음"]));
  return (
    <section aria-label="연결 추적" className="flex flex-col gap-2 border-b border-line pb-3 text-[12px]">
      <div role="group" aria-label="추적 단계" className="flex items-center gap-1">
        <span className="mr-auto text-muted">단계</span>
        {DEPTHS.map(([value, name]) => (
          <button key={name} type="button" className="button" aria-pressed={value === depth} onClick={() => setTracing({ traceDepth: value })}>{name}</button>
        ))}
      </div>
      <Links title="들어오는 연결" found={trace.incoming} labels={labels} />
      <Links title="나가는 연결" found={trace.outgoing} labels={labels} />
    </section>
  );
}

function Links({ title, found, labels }: { title: string; found: TracedNode[]; labels: ReadonlyMap<string, string> }) {
  const items = found
    .map((n) => ({ ...n, label: labels.get(n.id)! }))
    .sort((a, b) => a.step - b.step || a.label.localeCompare(b.label));
  const heading = `${title} ${items.length}`;
  return (
    <div>
      <h3 className="font-semibold">{heading}</h3>
      {items.length > 0 && (
        <ul aria-label={heading}>
          {items.map(({ id, label, step, guessed }) => (
            <li key={id}>
              <button type="button" className="trace-link" onClick={() => void goToNode(id)}>
                <span className="min-w-0 flex-1 break-words">{label}</span>
                <span className="shrink-0 text-muted">{guessed && "추정 · "}{step}단계</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
