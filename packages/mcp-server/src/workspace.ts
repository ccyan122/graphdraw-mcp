import { createWorkflow, Id, newId, PROTOCOL, type ServerMessage, type Tabs, type Workflow } from "@graph-draw/shared-schema";
import { access, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { WorkflowFile, writeAtomic } from "./file.ts";
import { Hub, Refusal } from "./hub.ts";

const OPENED_TABS = "opened-tabs-id.data";
const View = z.strictObject({ active: Id, opened: z.array(Id) });
type View = z.infer<typeof View>;

/** 문서 폴더 하나. `<tabId>.json`마다 Hub를 두고, 열린 탭과 활성 탭을 관리한다 */
export class Workspace {
  readonly #dir: string;
  readonly #hubs = new Map<string, Hub>();
  readonly #listeners = new Set<(message: ServerMessage) => void>();
  #view: View;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(dir: string, hubs: Hub[], view: View) {
    this.#dir = dir;
    this.#view = view;
    for (const hub of hubs) this.#add(hub);
  }

  // ponytail: 문서를 시작할 때 모두 읽는다. 실행 중에 폴더에 넣은 파일은 다시 시작해야 보인다
  static async open(dir: string): Promise<Workspace> {
    await mkdir(dir, { recursive: true });
    const names = (await readdir(dir)).filter((name) => name.endsWith(".json") && !name.includes(".conflict-"));
    const ids = names.map((name) => name.slice(0, -".json".length)).filter((id) => {
      if (Id.safeParse(id).success) return true;
      console.warn(`파일 이름에 영문, 숫자, -, _만 쓸 수 있어 건너뜁니다: ${join(dir, `${id}.json`)}`);
      return false;
    });
    if (ids.length === 0) ids.push(await createFirst(dir));
    const hubs: Hub[] = [];
    for (const id of ids) hubs.push(await Hub.open(id, new WorkflowFile(join(dir, `${id}.json`))));
    const view = await readView(dir, ids);
    await writeView(dir, view);
    return new Workspace(dir, hubs, view);
  }

  /** 닫힌 탭도 찾는다. 닫기 직전에 웹이 보낸 변경을 받아야 하기 때문이다 */
  hub(tabId = this.#view.active): Hub {
    const hub = this.#hubs.get(tabId);
    if (!hub) throw new Refusal("NOT_FOUND", `존재하지 않는 탭: ${tabId}`);
    return hub;
  }

  /** 생략하면 활성 탭 */
  openedHub(tabId?: string): Hub {
    const hub = this.hub(tabId);
    if (!this.#view.opened.includes(hub.tabId)) throw new Refusal("NOT_FOUND", `닫힌 탭입니다. goto_tab으로 먼저 여세요: ${hub.tabId}`);
    return hub;
  }

  /** 열린 탭을 순서대로, 그다음 닫힌 문서 */
  get tabs(): Tabs {
    const { active, opened } = this.#view;
    const closed = [...this.#hubs.keys()].filter((id) => !opened.includes(id));
    return {
      active,
      items: [...opened, ...closed].map((tabId, i) => {
        const { id, title } = this.hub(tabId).doc;
        return { tabId, docId: id, title, opened: i < opened.length };
      }),
    };
  }

  welcome(): ServerMessage {
    const { tabId, doc } = this.hub();
    return { t: "welcome", protocol: PROTOCOL, tabId, doc, tabs: this.tabs };
  }

  /** 모든 탭의 변경과 탭 목록의 변화를 받는다. 활성 탭이 바뀌면 welcome이 온다 */
  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 새 탭을 만들어 활성화한다 */
  create(doc: Workflow = createWorkflow()): Promise<string> {
    return this.#change(async ({ opened }) => {
      const tabId = await this.#createFile(doc);
      return { active: tabId, opened: [...opened, tabId] };
    });
  }

  /** 닫힌 문서면 열고, 활성 탭으로 만든다 */
  goto(tabId: string): Promise<string> {
    return this.#change(({ opened }) => {
      this.hub(tabId);
      return { active: tabId, opened: opened.includes(tabId) ? opened : [...opened, tabId] };
    });
  }

  /** 목록에서만 빼고 파일은 남긴다. 마지막 탭을 닫으면 빈 탭을 만들되, 이미 비어 있으면 그대로 둔다 */
  close(tabId?: string): Promise<string> {
    return this.#change(async ({ active, opened }) => {
      const { tabId: target, doc } = this.hub(tabId);
      const index = opened.indexOf(target);
      if (index === -1) return { active, opened };
      const rest = opened.toSpliced(index, 1);
      if (rest.length === 0 && doc.nodes.length === 0) return { active, opened };
      if (rest.length === 0) rest.push(await this.#createFile(createWorkflow()));
      return { active: active === target ? (rest[index] ?? rest.at(-1)!) : active, opened: rest };
    });
  }

  async idle(): Promise<void> {
    await this.#queue;
    for (const hub of this.#hubs.values()) await hub.idle();
  }

  /** 탭 변경을 하나씩 처리하고, 저장한 뒤에 알린다. 활성 탭의 id를 돌려준다 */
  #change(next: (view: View) => View | Promise<View>): Promise<string> {
    const result = this.#queue.then(async () => {
      const before = this.#view;
      try {
        const view = await next(before);
        await writeView(this.#dir, view);
        this.#view = view;
      } catch (error) {
        if (error instanceof Refusal) throw error;
        console.error("탭 저장 실패", error);
        throw new Refusal("PERSIST_FAILED", (error as Error).message);
      }
      this.#emit(this.#view.active === before.active ? { t: "tabs", tabs: this.tabs } : this.welcome());
      return this.#view.active;
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  async #createFile(doc: Workflow): Promise<string> {
    const tabId = newId();
    const file = new WorkflowFile(join(this.#dir, `${tabId}.json`));
    await file.save(doc);
    this.#add(await Hub.open(tabId, file));
    return tabId;
  }

  #add(hub: Hub): void {
    this.#hubs.set(hub.tabId, hub);
    hub.subscribe((message) => {
      this.#emit(message);
      // 제목이나 문서 id가 바뀌었을 수 있다
      if (message.ops.some(({ op }) => op === "doc.update" || op === "doc.replace")) this.#emit({ t: "tabs", tabs: this.tabs });
    });
  }

  #emit(message: ServerMessage): void {
    for (const listener of this.#listeners) listener(message);
  }
}

const exists = (path: string) => access(path).then(() => true, () => false);

/** 폴더 옆에 예전 방식의 workflow.json이 있으면 복사하고, 없으면 빈 문서를 만든다. 원본은 그대로 둔다 */
async function createFirst(dir: string): Promise<string> {
  const legacy = join(dirname(dir), "workflow.json");
  const found = await exists(legacy);
  const doc = found ? await new WorkflowFile(legacy).load() : createWorkflow();
  const id = found ? "workflow" : newId();
  await new WorkflowFile(join(dir, `${id}.json`)).save(doc);
  if (found) console.log(`기존 문서를 복사했습니다: ${legacy}`);
  return id;
}

/** 목록이 없거나 깨졌으면 모든 문서를 연다. 목록은 다시 만들 수 있으므로 시작을 막지 않는다 */
async function readView(dir: string, ids: string[]): Promise<View> {
  let saved: View = { active: "", opened: [] };
  try {
    saved = View.parse(JSON.parse(await readFile(join(dir, OPENED_TABS), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`열린 탭 목록을 읽지 못해 모든 문서를 엽니다. ${(error as Error).message}`);
  }
  const known = [...new Set(saved.opened)].filter((id) => ids.includes(id));
  const opened = known.length > 0 ? known : ids;
  return { active: opened.includes(saved.active) ? saved.active : opened[0]!, opened };
}

const writeView = (dir: string, view: View) => writeAtomic(join(dir, OPENED_TABS), JSON.stringify(view, null, 2));
