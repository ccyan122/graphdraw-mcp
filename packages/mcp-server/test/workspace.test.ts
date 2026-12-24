import { createNode, createWorkflow, type ServerMessage } from "@graph-draw/shared-schema";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Workspace } from "../src/workspace.ts";

const LIST = "opened-tabs-id.data";
let root: string;
let dir: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspace-"));
  dir = join(root, ".graph-draw");
});
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

const opened = ({ tabs }: Workspace) => tabs.items.filter((tab) => tab.opened).map((tab) => tab.tabId);
const put = async (...ids: string[]) => {
  await mkdir(dir, { recursive: true });
  for (const id of ids) await writeFile(join(dir, `${id}.json`), JSON.stringify(createWorkflow({ title: id })));
};

test("예전 workflow.json을 첫 탭으로 복사하고 원본은 그대로 둔다", async () => {
  const doc = createWorkflow({ title: "예전", nodes: [createNode({ id: "n", type: "note" })], revision: 7 });
  const text = JSON.stringify(doc);
  await writeFile(join(root, "workflow.json"), text);
  const first = await Workspace.open(dir);
  expect(first.tabs).toEqual({ active: "workflow", items: [{ tabId: "workflow", docId: doc.id, title: "예전", opened: true }] });
  expect(first.hub().doc).toEqual(doc);
  await first.create();
  expect(await readFile(join(root, "workflow.json"), "utf8")).toBe(text);
  expect((await Workspace.open(dir)).tabs.items).toHaveLength(2); // 다시 복사하지 않는다
});

test("예전 파일이 손상되었으면 시작을 거부한다", async () => {
  await writeFile(join(root, "workflow.json"), "{broken");
  await expect(Workspace.open(dir)).rejects.toThrow("workflow.json");
});

test("열린 탭의 순서와 활성 탭이 다시 시작해도 이어진다", async () => {
  await put("a", "b", "c");
  const before = await Workspace.open(dir);
  expect(opened(before)).toEqual(["a", "b", "c"]);
  await before.close("a");
  await before.goto("a"); // 다시 열면 맨 뒤로 간다
  await before.close("c");
  await before.goto("b");
  const after = await Workspace.open(dir);
  expect(after.tabs).toEqual(before.tabs);
  expect(opened(after)).toEqual(["b", "a"]);
  expect(after.tabs.active).toBe("b");
  expect((await readdir(dir)).sort()).toEqual(["a.json", "b.json", "c.json", LIST]);
});

test("활성 탭을 닫으면 이웃 탭으로, 마지막 탭을 닫으면 빈 탭으로 옮긴다. 빈 탭만 남으면 그대로 둔다", async () => {
  await put("a", "b", "c");
  await writeFile(join(dir, "a.json"), JSON.stringify(createWorkflow({ nodes: [createNode({ type: "note" })] })));
  const workspace = await Workspace.open(dir);
  await workspace.goto("b");
  expect(await workspace.close()).toBe("c");
  expect(await workspace.close()).toBe("a");
  const fresh = await workspace.close();
  expect(["a", "b", "c"]).not.toContain(fresh);
  expect(opened(workspace)).toEqual([fresh]);
  expect(await workspace.close("a")).toBe(fresh); // 이미 닫힌 탭
  expect(await workspace.close()).toBe(fresh);
  expect(workspace.tabs.items).toHaveLength(4);
});

test("목록이 깨졌거나 없는 문서를 가리켜도 시작한다", async () => {
  await put("a", "b");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const [text, tabs, active] of [
    ["{broken", ["a", "b"], "a"],
    [JSON.stringify({ active: "gone", opened: ["gone", "b", "b"] }), ["b"], "b"],
    [JSON.stringify({ active: "gone", opened: ["gone"] }), ["a", "b"], "a"],
  ] as const) {
    await writeFile(join(dir, LIST), text);
    const workspace = await Workspace.open(dir);
    expect(opened(workspace), text).toEqual(tabs);
    expect(workspace.tabs.active, text).toBe(active);
  }
});

test("활성 탭이 바뀌면 welcome을, 목록이나 제목만 바뀌면 tabs를 보낸다", async () => {
  await put("a", "b");
  const workspace = await Workspace.open(dir);
  const inbox: ServerMessage[] = [];
  workspace.subscribe((message) => inbox.push(message));
  await workspace.goto("b");
  await workspace.close("a");
  await workspace.hub("a").edit({ label: "", origin: { kind: "web", clientId: "x" }, build: () => [{ op: "doc.update", patch: { title: "새 제목" } }] });
  expect(inbox).toMatchObject([
    { t: "welcome", tabId: "b", doc: { title: "b" } },
    { t: "tabs", tabs: { active: "b", items: [{ tabId: "b" }, { tabId: "a", opened: false }] } },
    { t: "applied", tabId: "a" },
    { t: "tabs", tabs: { items: [{ tabId: "b" }, { title: "새 제목" }] } },
  ]);
});

test("저장하지 못하면 탭을 바꾸지 않고, 다음 요청은 처리한다", async () => {
  await put("a", "b");
  const workspace = await Workspace.open(dir);
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  await mkdir(join(dir, `${LIST}.tmp`)); // 임시 파일을 만들 수 없게 한다
  await expect(workspace.goto("b")).rejects.toMatchObject({ code: "PERSIST_FAILED" });
  expect(workspace.tabs.active).toBe("a");
  await rm(join(dir, `${LIST}.tmp`), { recursive: true });
  expect(await workspace.goto("b")).toBe("b");
});
