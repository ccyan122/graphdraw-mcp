import { startServer, type HubServer } from "@graph-draw/mcp-server";
import { createWorkflow, newId, Workflow, type Op } from "@graph-draw/shared-schema";
import { test as base, expect, type Page } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byId, card, edge, KEY, node } from "./helpers.ts";

class TestHub {
  server!: HubServer;
  port = 0;
  readonly dir: string;
  readonly file: string;
  constructor(dir: string) { this.dir = dir; this.file = join(dir, "main.json"); }
  async start() {
    this.server = await startServer({ dir: this.dir, port: this.port, origins: ["http://127.0.0.1:5173"] });
    this.port = this.server.port;
  }
  get doc() { return this.server.workspace.hub().doc; }
  docOf(tabId: string) { return this.server.workspace.hub(tabId).doc; }
  /** Claude가 도구로 바꾸는 것과 같은 경로 */
  async remote(...ops: Op[]) {
    const { message } = await this.server.workspace.hub().submit({ txId: newId(), label: "원격", ops, origin: { kind: "mcp", clientId: "claude" } });
    expect(message.t).toBe("applied");
  }
  /** 실제 MCP 엔드포인트로 도구를 부른다 */
  async tool(name: string, args: object) {
    const response = await fetch(`http://127.0.0.1:${this.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const { result } = await response.json() as { result: { isError?: boolean; content: { text: string }[] } };
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    return JSON.parse(result.content[0]!.text);
  }
  async open(page: Page) {
    await page.addInitScript((port) => {
      const Original = WebSocket;
      window.WebSocket = class extends Original {
        constructor(url: string | URL, protocols?: string | string[]) { super(String(url).replace(":4517/", `:${port}/`), protocols); }
      };
    }, this.port);
    await page.goto("/");
  }
}
const nodes = [node("a", "process", 0, 0), node("b", "process", 500, 0), node("g", "group", 0, 250, { size: { width: 500, height: 300 } })];
const test = base.extend<{ hub: TestHub }>({
  hub: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), "e2e-hub-"));
    const hub = new TestHub(dir);
    await writeFile(hub.file, JSON.stringify(createWorkflow({ title: "공유 문서", nodes, edges: [edge({ id: "e", source: "a", target: "b", label: "e" })] })));
    await hub.start();
    await use(hub);
    await hub.server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  },
});
const online = (page: Page) => expect(page.locator("[data-sync=online]")).toBeVisible({ timeout: 10_000 });
const offline = (page: Page) => expect(page.locator("[data-sync=offline]")).toBeVisible();
const seed = (page: Page, doc: Workflow) => page.addInitScript(([key, value]) => {
  if (localStorage.getItem(key!) === null) localStorage.setItem(key!, value!);
}, [KEY, JSON.stringify(doc)]);

test("두 탭의 편집이 서로와 파일에 바로 반영되고, 실행 취소는 자기 변경만 되돌린다", async ({ page, context, hub }) => {
  const errors: string[] = [];
  const second = await context.newPage();
  for (const p of [page, second]) {
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => { if (["error", "warning"].includes(m.type())) errors.push(m.text()); });
    await hub.open(p);
    await online(p);
  }
  await card(page, "a").dblclick();
  await page.keyboard.type("첫 탭");
  await page.keyboard.press("Enter");
  await expect(card(second, "a")).toContainText("첫 탭");
  await card(second, "b").dblclick();
  await second.keyboard.type("둘째 탭");
  await second.keyboard.press("Enter");
  await expect(card(page, "b")).toContainText("둘째 탭");
  await expect.poll(async () => (await readFile(hub.file, "utf8")).includes("둘째 탭")).toBe(true);

  await page.keyboard.press("Control+z");
  await expect(card(second, "a")).not.toContainText("첫 탭");
  await expect(card(second, "b")).toContainText("둘째 탭");
  expect(errors).toEqual([]);
});

test("드래그 중에 원격으로 옮겨도 손에 쥔 위치를 유지하고, 놓은 자리가 최종값이 된다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  const box = (await card(page, "a").boundingBox())!;
  await page.mouse.move(box.x + 50, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 20);
  await page.mouse.move(box.x + 100, box.y - 40, { steps: 4 });
  const held = (await card(page, "a").boundingBox())!;
  await hub.remote({ op: "node.place", id: "a", parentId: null, position: { x: 900, y: 900 } }, { op: "node.update", id: "a", patch: { label: "원격 이름" } });
  await expect(card(page, "a")).toContainText("원격 이름");
  const after = (await card(page, "a").boundingBox())!;
  expect(Math.abs(after.x - held.x) + Math.abs(after.y - held.y)).toBeLessThan(2);
  await page.mouse.up();
  await expect.poll(() => byId(hub.doc, "a").position.x).toBeLessThan(300);
  const final = (await card(page, "a").boundingBox())!;
  expect(Math.abs(final.x - held.x) + Math.abs(final.y - held.y)).toBeLessThan(2);
});

test("끌거나 편집하던 노드를 원격에서 지워도 오류 없이 이어진다", async ({ page, hub }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await hub.open(page);
  await online(page);
  const box = (await card(page, "a").boundingBox())!;
  await page.mouse.move(box.x + 50, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 60, { steps: 4 });
  await hub.remote({ op: "node.delete", id: "a", children: "promote" });
  await expect(card(page, "a")).toHaveCount(0);
  await page.mouse.move(box.x + 140, box.y + 90, { steps: 4 });
  await page.mouse.up();

  await card(page, "b").dblclick();
  await hub.remote({ op: "node.delete", id: "b", children: "promote" });
  await expect(page.locator(".editor")).toHaveCount(0);
  await page.getByRole("button", { name: "프로세스 추가" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => hub.doc.nodes.length).toBe(2);
  expect(errors).toEqual([]);
});

test("입력 중에 원격으로 바뀌면 입력창은 그대로고, 취소하거나 고치지 않으면 원격 값이 남는다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  const remoteLabel = (label: string) => hub.remote({ op: "node.update", id: "a", patch: { label } });
  const editor = page.locator(".editor");

  await card(page, "a").dblclick();
  await page.keyboard.type("내 입력");
  await remoteLabel("원격 1");
  await expect(page.getByLabel("라벨").last()).toHaveValue("원격 1"); // 인스펙터에는 반영됐다
  await expect(editor).toHaveValue("내 입력");
  await page.keyboard.press("Escape");
  await expect(card(page, "a")).toContainText("원격 1");

  await card(page, "a").dblclick();
  await remoteLabel("원격 2");
  await expect(page.getByLabel("라벨").last()).toHaveValue("원격 2");
  await expect(editor).toHaveValue("원격 1");
  await page.keyboard.press("Enter"); // 아무것도 고치지 않았다
  await expect(card(page, "a")).toContainText("원격 2");

  await card(page, "a").dblclick();
  await page.keyboard.type("내 이름");
  await remoteLabel("원격 3");
  await page.keyboard.press("Enter");
  await expect.poll(() => byId(hub.doc, "a").label).toBe("내 이름");
});

test("허브가 꺼진 동안 편집하고 새로고침해도, 다시 켜지면 반영된다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  await hub.server.close();
  await offline(page);
  await card(page, "a").dblclick();
  await page.keyboard.type("오프라인 편집");
  await page.keyboard.press("Enter");
  await expect(page.getByText("보낼 변경 1개")).toBeVisible();
  await page.reload();
  await expect(card(page, "a")).toContainText("오프라인 편집");
  await hub.start();
  await online(page);
  await expect.poll(() => byId(hub.doc, "a").label).toBe("오프라인 편집");
});

test("끊긴 동안의 변경이 거부되면 알리고 백업을 내려받을 수 있다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  await hub.server.close();
  await offline(page);
  await card(page, "a").dblclick();
  await page.keyboard.type("사라질 편집");
  await page.keyboard.press("Enter");
  const stored = Workflow.parse(JSON.parse(await readFile(hub.file, "utf8")));
  await writeFile(hub.file, JSON.stringify({ ...stored, revision: stored.revision + 1, nodes: stored.nodes.filter((n) => n.id !== "a"), edges: [] }));
  await hub.start();
  await online(page);
  await expect(card(page, "a")).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "백업 내려받기" }).click()]);
  expect(await readFile(await download.path(), "utf8")).toContain("사라질 편집");
  await expect(page.getByRole("button", { name: /실행 취소/ })).toBeDisabled();
});

for (const choice of ["hub", "local"] as const) {
  test(`다른 문서를 편집하고 있었으면 묻고, ${choice} 문서로 계속한다`, async ({ page, hub }) => {
    await seed(page, createWorkflow({ title: "내 문서", nodes: [node("mine", "note", 0, 0)] }));
    await hub.open(page);
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("내 문서");
    if (choice === "hub") await page.screenshot({ path: "e2e/.output/choose.png" });
    expect(hub.doc.title).toBe("공유 문서");
    await dialog.getByRole("button", { name: choice === "hub" ? "허브 문서 열기" : "새 탭으로" }).click();
    await online(page);
    await expect(dialog).toHaveCount(0);
    await expect(card(page, choice === "hub" ? "a" : "mine")).toBeVisible();
    await expect.poll(() => hub.doc.title).toBe(choice === "hub" ? "공유 문서" : "내 문서");
    expect(hub.docOf("main").title).toBe("공유 문서"); // 어느 쪽을 골라도 허브 문서를 덮어쓰지 않는다
    if (choice === "hub") await expect(page.getByRole("button", { name: "백업 내려받기" })).toBeVisible();
  });
}

test("기록하던 탭이 닫혀도 다른 탭이 이어서 저장한다", async ({ page, context, hub }) => {
  const second = await context.newPage();
  await hub.open(page);
  await online(page);
  await hub.open(second);
  await online(second);
  await hub.server.close();
  await offline(second);
  await offline(page);
  await card(page, "a").dblclick();
  await page.keyboard.type("닫힌 탭");
  await page.keyboard.press("Enter");
  await expect(page.getByText("보낼 변경 1개")).toBeVisible();
  await page.close();
  await expect(card(second, "a")).toContainText("닫힌 탭"); // 닫힌 탭이 보내지 못한 변경을 넘겨받는다
  await hub.start();
  await online(second);
  await expect.poll(() => byId(hub.doc, "a").label).toBe("닫힌 탭");
});

test("Claude의 변경을 알리고, 한 번에 되돌리면 사용자의 변경은 남는다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  const before = hub.doc.nodes;
  await hub.tool("add_node", { nodes: [{ id: "svc", type: "service", label: "새 서비스", parentId: "g" }] });
  await expect(card(page, "svc")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Claude: 노드 1개 추가");
  await card(page, "b").dblclick();
  await page.keyboard.type("사용자 편집");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await hub.tool("get_graph", {})).nodes.find((n: { id: string }) => n.id === "b").label).toBe("사용자 편집");
  await hub.tool("add_edge", { edges: [{ source: "svc", target: "a" }] });
  await hub.tool("apply_auto_layout", {});
  await expect(page.getByRole("status")).toContainText("변경 3건 (마지막: 자동 정렬)");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "e2e/.output/claude.png" });
  await page.getByRole("button", { name: "모두 되돌리기" }).click();
  await expect(card(page, "svc")).toHaveCount(0);
  await expect.poll(() => hub.doc.edges.length).toBe(1);
  expect(hub.doc.nodes).toEqual(before.map((n) => (n.id === "b" ? { ...n, label: "사용자 편집" } : n)));
  await page.keyboard.press("Control+z"); // 되돌리기도 취소할 수 있다
  await expect(card(page, "svc")).toBeVisible();
});

test("브라우저를 닫은 동안 Claude가 만든 내용이 다시 열면 보인다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  await page.goto("about:blank");
  await hub.tool("add_node", { nodes: [{ id: "later", type: "note", label: "나중에" }] });
  await page.goto("/");
  await expect(card(page, "later")).toBeVisible();
});

const files = (page: Page) => page.getByRole("navigation", { name: "그래프 파일" });
const tabBar = (page: Page) => page.getByRole("navigation", { name: "열린 탭" });
const rename = async (page: Page, id: string, text: string) => {
  await card(page, id).dblclick();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
};

test("탭을 만들고 옮기고 닫고 다시 열며, 실행 취소는 탭마다 이어진다", async ({ page, hub }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errors.push(m.text()); });
  await hub.open(page);
  await online(page);
  await rename(page, "a", "첫 탭 편집");
  await tabBar(page).getByRole("button", { name: "새 그래프" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.getByLabel("문서 제목").fill("둘째");
  await page.keyboard.press("Enter");
  await expect(tabBar(page).getByRole("button", { name: "둘째", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "프로세스 추가" }).click();
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await expect.poll(() => hub.doc.nodes.length).toBe(1);
  await page.screenshot({ path: "e2e/.output/tabs.png" });

  await tabBar(page).getByRole("button", { name: "공유 문서", exact: true }).click();
  await expect(card(page, "a")).toContainText("첫 탭 편집");
  await page.keyboard.press("Control+z");
  await expect(card(page, "a")).not.toContainText("첫 탭 편집");

  await files(page).getByRole("button", { name: "둘째 닫기" }).click();
  await expect(tabBar(page).getByRole("button", { name: "둘째", exact: true })).toHaveCount(0);
  await files(page).getByRole("button", { name: "둘째", exact: true }).click();
  await expect(tabBar(page).getByRole("button", { name: "둘째", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("복사한 노드를 다른 그래프 탭에 붙여 넣는다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await tabBar(page).getByRole("button", { name: "새 그래프" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await page.keyboard.press("Control+v");
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await expect.poll(() => [hub.doc.nodes.length, hub.doc.edges.length]).toEqual([3, 1]);
});

test("마지막 빈 탭은 닫을 수 없고, 연결이 끊기면 탭 버튼이 이유를 알려 준다", async ({ page, hub }) => {
  await hub.open(page);
  await online(page);
  const close = tabBar(page).getByRole("button", { name: /닫기$/ });
  await close.click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await expect(close).toBeDisabled();
  await page.getByRole("button", { name: "메모 추가" }).click();
  await expect(close).toBeEnabled();
  await page.keyboard.press("Escape");
  await hub.server.close();
  await offline(page);
  await expect(close).toBeDisabled();
  await expect(tabBar(page).locator(".doc-open")).toHaveAttribute("title", /허브에 연결되면/);
  await hub.start();
});

test("입력하거나 끄는 중에 Claude가 탭을 바꿔도, 같은 id의 노드가 있는 새 탭은 그대로다", async ({ page, hub }) => {
  const second = await hub.server.workspace.create(createWorkflow({ title: "둘째", nodes }));
  await hub.tool("goto_tab", { tabId: "main" });
  await hub.open(page);
  await online(page);
  await card(page, "a").dblclick();
  await page.keyboard.type("입력 중");
  await hub.tool("goto_tab", { tabId: second });
  await expect(page.getByLabel("문서 제목")).toHaveValue("둘째");
  await expect.poll(() => byId(hub.docOf("main"), "a").label).toBe("입력 중");

  const box = (await card(page, "a").boundingBox())!;
  await page.mouse.move(box.x + 50, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 60, { steps: 4 });
  await hub.tool("goto_tab", { tabId: "main" });
  await expect(page.getByLabel("문서 제목")).toHaveValue("공유 문서");
  await page.mouse.move(box.x + 200, box.y + 160, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(byId(hub.docOf("main"), "a").position).toEqual({ x: 0, y: 0 });
  expect(hub.docOf(second)).toMatchObject({ revision: 0, nodes });
});

test("다른 탭에 대한 Claude의 변경은 알리기만 하고, 되돌리기 알림은 탭을 옮기면 닫힌다", async ({ page, hub }) => {
  const second = await hub.server.workspace.create(createWorkflow({ title: "둘째" }));
  await hub.tool("goto_tab", { tabId: "main" });
  await hub.open(page);
  await online(page);
  await hub.tool("add_node", { tabId: second, nodes: [{ id: "x", type: "note", label: "x" }] });
  await expect(page.getByRole("status")).toContainText('"둘째" 탭');
  await expect(card(page, "x")).toHaveCount(0);
  await hub.tool("add_node", { nodes: [{ id: "y", type: "note", label: "y" }] });
  await expect(page.getByRole("button", { name: "되돌리기", exact: true })).toBeVisible();
  await tabBar(page).getByRole("button", { name: "둘째", exact: true }).click();
  await expect(card(page, "x")).toBeVisible();
  await expect(page.getByRole("button", { name: "되돌리기", exact: true })).toHaveCount(0);
});

test("끊긴 동안 활성 탭이 바뀌어도 변경은 원래 탭에 반영된다", async ({ page, hub }) => {
  const second = await hub.server.workspace.create(createWorkflow({ title: "둘째" }));
  await hub.tool("goto_tab", { tabId: "main" });
  await hub.open(page);
  await online(page);
  await hub.server.close();
  await offline(page);
  await expect(tabBar(page).getByRole("button", { name: "둘째", exact: true })).toBeDisabled();
  await rename(page, "a", "오프라인 편집");
  await writeFile(join(hub.dir, "opened-tabs-id.data"), JSON.stringify({ active: second, opened: ["main", second] }));
  await hub.start();
  await online(page);
  await expect(page.getByLabel("문서 제목")).toHaveValue("둘째");
  await expect.poll(() => byId(hub.docOf("main"), "a").label).toBe("오프라인 편집");
});
