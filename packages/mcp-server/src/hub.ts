import { applyTx, newId, Ops, type ErrorCode, type Op, type ServerMessage, type Workflow } from "@graph-draw/shared-schema";
import type { WorkflowFile } from "./file.ts";

export type Applied = Extract<ServerMessage, { t: "applied" }>;
export type Rejected = Extract<ServerMessage, { t: "rejected" }>;
export interface Tx { txId: string; label: string; ops: Op[]; origin: Applied["origin"] }
/** 문서를 보고 Op을 만들어야 하는 변경. 큐 안에서 실행되므로 만드는 동안 문서가 바뀌지 않는다 */
export interface Edit {
  label: string;
  build: (doc: Workflow) => Op[] | Promise<Op[]>;
  origin: Applied["origin"];
  /** 지정하면 문서가 이 리비전일 때만 적용한다 */
  expectedRevision?: number | undefined;
}

/** 적용할 수 없는 변경 */
export class Refusal extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const REMEMBERED = 1000;

/** 탭 하나의 문서를 담당하는 유일한 기준. 모든 변경을 하나씩 순서대로 처리한다 */
export class Hub {
  readonly tabId: string;
  readonly #file: WorkflowFile;
  readonly #listeners = new Set<(message: Applied) => void>();
  readonly #recent = new Map<string, Applied>();
  #doc: Workflow;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(tabId: string, file: WorkflowFile, doc: Workflow) {
    this.tabId = tabId;
    this.#file = file;
    this.#doc = doc;
  }

  static async open(tabId: string, file: WorkflowFile): Promise<Hub> {
    return new Hub(tabId, file, await file.load());
  }

  get doc(): Workflow {
    return this.#doc;
  }

  /** 문서 읽기와 구독 사이에 await를 두지 않으면 변경을 놓치지 않는다 */
  subscribe(listener: (message: Applied) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 적용된 변경은 파일에 저장된 뒤 모든 구독자에게 전달된다. repeated는 이미 처리한 tx라는 뜻이다 */
  submit(tx: Tx): Promise<{ message: Applied | Rejected; repeated: boolean }> {
    return this.#enqueue(() => this.#process(tx));
  }

  /** 바꿀 것이 없으면 현재 문서를 그대로 돌려준다. 적용할 수 없으면 Refusal을 던진다 */
  edit({ label, build, origin, expectedRevision }: Edit): Promise<Workflow> {
    return this.#enqueue(async () => {
      const { revision } = this.#doc;
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new Refusal("REVISION_CONFLICT", `문서가 그사이 바뀌었습니다. 현재 리비전: ${revision}`);
      }
      const ops = await build(this.#doc);
      if (ops.length === 0) return this.#doc;
      const valid = Ops.safeParse(ops);
      if (!valid.success) throw new Refusal("INVALID_MESSAGE", valid.error.issues[0]!.message);
      const { message } = await this.#process({ txId: newId(), label, ops: valid.data, origin });
      if (message.t === "rejected") throw new Refusal(message.code, message.message);
      return this.#doc;
    });
  }

  #enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(job);
    this.#queue = result.catch(() => {});
    return result;
  }

  /** 받은 변경을 모두 처리할 때까지 기다린다 */
  async idle(): Promise<void> {
    await this.#queue;
  }

  async #process({ txId, label, ops, origin }: Tx): Promise<{ message: Applied | Rejected; repeated: boolean }> {
    // 응답을 받기 전에 연결이 끊긴 클라이언트는 같은 tx를 다시 보낸다
    const done = this.#recent.get(txId);
    if (done) return { message: done, repeated: true };

    const reject = (code: Rejected["code"], message: string, opIndex: number | null) =>
      ({ message: { t: "rejected", txId, code, message, opIndex } as const, repeated: false });
    const result = applyTx(this.#doc, ops);
    if (!result.ok) return reject(result.code, result.message, result.opIndex);

    const revision = this.#doc.revision + 1;
    const updatedAt = new Date().toISOString();
    const doc = { ...result.doc, revision, updatedAt };
    try {
      await this.#file.save(doc);
    } catch (error) {
      console.error("저장 실패", error);
      return reject("PERSIST_FAILED", (error as Error).message, null);
    }
    this.#doc = doc;
    const message: Applied = { t: "applied", tabId: this.tabId, txId, revision, updatedAt, origin, label, ops };
    this.#recent.set(txId, message);
    if (this.#recent.size > REMEMBERED) this.#recent.delete(this.#recent.keys().next().value!);
    for (const listener of this.#listeners) listener(message);
    return { message, repeated: false };
  }
}
