import { applyTx, newId, type Op, type ServerMessage, type Workflow } from "@graph-draw/shared-schema";

type Message<T extends ServerMessage["t"]> = Extract<ServerMessage, { t: T }>;
export interface Tx { txId: string; label: string; ops: Op[] }

/** 허브 문서의 사본과 아직 확인받지 못한 자기 변경 */
export interface Replica {
  /** 허브가 확정한 마지막 문서. null이면 허브와 연결된 적이 없는 로컬 문서다 */
  base: Workflow | null;
  pending: Tx[];
  /** 화면에 보이는 문서. base가 있으면 base에 pending을 적용한 결과다 */
  doc: Workflow;
}

/** 다른 변경과 부딪혀 적용되지 않는 tx는 건너뛴다. 실제로 거부할지는 허브가 정한다 */
export function replay(base: Workflow, pending: readonly Tx[]): Workflow {
  return pending.reduce((doc, { ops }) => {
    const result = applyTx(doc, ops);
    return result.ok ? result.doc : doc;
  }, base);
}

/** 중간 변경을 놓쳤으면 null. 이때는 문서 전체를 다시 받아야 한다 */
export function onApplied(replica: Replica, message: Message<"applied">): Replica | null {
  const { base } = replica;
  const { txId, revision, updatedAt } = message;
  if (!base) return null;
  const own = replica.pending.find((tx) => tx.txId === txId);
  const pending = own ? replica.pending.filter((tx) => tx !== own) : replica.pending;
  // 다시 보낸 tx를 허브가 이미 처리했다면 그 결과는 welcome에 들어 있다
  if (revision <= base.revision) return own ? { base, pending, doc: replay(base, pending) } : replica;
  if (revision !== base.revision + 1) return null;

  const result = applyTx(base, own?.ops ?? message.ops);
  if (!result.ok) return null;
  const next = { ...result.doc, revision, updatedAt };
  // 자기 변경이 순서대로 확정된 것이면 화면의 내용은 그대로다
  const doc = own && own === replica.pending[0] ? { ...replica.doc, revision, updatedAt } : replay(next, pending);
  return { base: next, pending, doc };
}

export function onRejected(replica: Replica, txId: string): Replica {
  const pending = replica.pending.filter((tx) => tx.txId !== txId);
  return { ...replica, pending, doc: replica.base ? replay(replica.base, pending) : replica.doc };
}

/**
 * 허브 문서와 합친다. 서로 다른 문서이고 잃을 내용이 있으면 "choose"를 돌려주며,
 * 사용자가 고른 뒤 choice를 넣어 다시 부른다.
 */
export function onWelcome(replica: Replica, hub: Workflow, choice: "hub" | "local" | null): Replica | "choose" {
  const { base, pending, doc } = replica;
  const takeHub = { base: hub, pending: [], doc: hub };
  if (choice === "hub") return takeHub;
  if (choice === null) {
    if (base?.id === hub.id) return { base: hub, pending, doc: replay(hub, pending) };
    const nothingToLose = base ? pending.length === 0 : doc.nodes.length === 0;
    if (nothingToLose) return takeHub;
    const hubIsNew = hub.revision === 0 && hub.nodes.length === 0;
    if (!hubIsNew) return "choose";
  }
  const replace: Tx = { txId: newId(), label: "문서 교체", ops: [{ op: "doc.replace", doc }] };
  return { base: hub, pending: [replace], doc: replay(hub, [replace]) };
}
