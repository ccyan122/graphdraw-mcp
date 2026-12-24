import { createWorkflow, Workflow } from "@graph-draw/shared-schema";
import { copyFile, open, readFile, rename, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** 워크플로우 파일 하나. 언제 종료되어도 이전 내용이나 새 내용 중 하나가 온전히 남는다 */
export class WorkflowFile {
  readonly path: string;
  /** 마지막으로 읽거나 쓴 파일의 흔적. 달라졌으면 다른 프로그램이 고친 것이다 */
  #stamp: string | null = null;

  constructor(path: string) {
    this.path = path;
  }

  /** 파일이 없으면 빈 문서로 만든다. 내용이 잘못되었으면 덮어쓰지 않도록 오류를 낸다 */
  async load(): Promise<Workflow> {
    let text: string;
    try {
      this.#stamp = await this.#readStamp();
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      const doc = createWorkflow();
      await this.save(doc);
      return doc;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new Error(`${this.path}은(는) 올바른 JSON이 아닙니다. ${(error as Error).message}`);
    }
    const parsed = Workflow.safeParse(json);
    if (parsed.success) return parsed.data;
    const [issue] = parsed.error.issues;
    throw new Error(`${this.path}은(는) 워크플로우 파일이 아닙니다. ${issue!.path.join(".")}: ${issue!.message}`);
  }

  async save(doc: Workflow): Promise<void> {
    const current = await this.#readStamp();
    if (current !== null && current !== this.#stamp) {
      const time = new Date().toISOString().replace(/[:.]/g, "-");
      const copy = `${this.path.replace(/\.json$/, "")}.conflict-${time}.json`;
      await copyFile(this.path, copy);
      console.warn(`파일이 외부에서 수정되어 사본을 남겼습니다: ${copy}`);
    }
    await writeAtomic(this.path, JSON.stringify(doc, null, 2));
    try {
      this.#stamp = await this.#readStamp();
    } catch (error) {
      // 이미 저장했으므로 실패로 알리면 안 된다. 다음 저장 때 사본이 하나 더 생길 뿐이다
      console.warn(`저장한 파일의 상태를 읽지 못했습니다: ${(error as Error).message}`);
    }
  }

  async #readStamp(): Promise<string | null> {
    try {
      const { mtimeMs, size } = await stat(this.path);
      return `${mtimeMs}:${size}`;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }
}

/** 임시 파일에 다 쓴 뒤 교체한다 */
export async function writeAtomic(path: string, text: string): Promise<void> {
  const temporary = `${path}.tmp`;
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await replace(temporary, path);
}

/** Windows에서는 백신이나 편집기가 파일을 잠깐 잡고 있으면 교체가 실패하므로 몇 번 다시 시도한다 */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt === 6 || !["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "")) throw error;
      await sleep(attempt * 20);
    }
  }
}
