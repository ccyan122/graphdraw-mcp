import { projectGraph, Workflow } from "@graph-draw/shared-schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { startServer, type HubServer } from "../src/server.ts";

let dir: string;
let server: HubServer;
let client: Client;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mcp-"));
  await mkdir(join(dir, "web/assets"), { recursive: true });
  await writeFile(join(dir, "web/index.html"), "<h1>page</h1>");
  await writeFile(join(dir, "web/assets/a.js"), "1");
  server = await startServer({ dir: join(dir, ".graph-draw"), port: 0, web: join(dir, "web") });
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)) as Parameters<Client["connect"]>[0]);
});
afterEach(async () => {
  await client.close();
  await server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function raw(name: string, args: object = {}) {
  const result = await client.callTool({ name, arguments: { ...args } });
  return { failed: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
}
async function call(name: string, args: object = {}) {
  const { failed, text } = await raw(name, args);
  if (failed) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}
const refused = async (name: string, args: object, reason: string) => {
  const before = server.workspace.hub().doc;
  expect(await raw(name, args), `${name} ${JSON.stringify(args)}`).toMatchObject({ failed: true, text: expect.stringContaining(reason) });
  expect(server.workspace.hub().doc).toBe(before);
};
const active = () => server.workspace.tabs.active;
const node = (id: string) => server.workspace.hub().doc.nodes.find((n) => n.id === id)!;

/** 화면에서 겹치는 형제와 부모를 벗어난 자식 */
function problems(): string[] {
  const boxes = projectGraph(server.workspace.hub().doc).nodes.map(({ node, displaySize }) => ({ id: node.id, parentId: node.parentId, ...node.position, ...displaySize }));
  return boxes.flatMap((a, i) => {
    const parent = boxes.find((b) => b.id === a.parentId);
    const outside = parent && (a.x < 0 || a.y < 40 || a.x + a.width > parent.width || a.y + a.height > parent.height) ? [`${a.id} 벗어남`] : [];
    return [...outside, ...boxes.slice(i + 1)
      .filter((b) => a.parentId === b.parentId && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.id}-${b.id} 겹침`)];
  });
}

test("도구 15개와 사용 안내를 제공한다", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "add_edge", "add_node", "apply_auto_layout", "close_tab", "create_tab", "delete_edge", "delete_node",
    "export_workflow_json", "get_graph", "goto_tab", "import_python", "list_tabs", "toggle_group_collapse", "update_edge", "update_node",
  ]);
  for (const tool of tools) expect(tool.description, tool.name).toBeTruthy();
  expect(client.getInstructions()).toContain("get_graph");
});

test("그룹과 자식을 순서와 상관없이 한 번에 만들고, 연결하고, 읽는다", async () => {
  expect(await call("add_node", { nodes: [
    { id: "api", type: "service", label: "API", parentId: "inner", tags: ["go"], category: "backend" },
    { id: "inner", type: "group", label: "안쪽", parentId: "outer" },
    { id: "outer", type: "group", label: "바깥" },
    { type: "note", label: "메모" },
  ] })).toMatchObject({ revision: 1, ids: ["api", "inner", "outer", expect.any(String)] });
  expect(problems()).toEqual([]);
  await call("add_edge", { edges: [{ id: "e", source: "api", target: "outer", label: "호출" }] });
  const graph = await call("get_graph");
  expect(graph).toMatchObject({ revision: 2, nodes: expect.arrayContaining([{ id: "api", type: "service", label: "API", tags: ["go"], category: "backend", parentId: "inner" }]) });
  expect(graph.edges).toEqual([{ id: "e", source: "api", target: "outer", label: "호출" }]);
  expect((await call("get_graph", { includePositions: true })).nodes[0]).toMatchObject({ position: { x: expect.any(Number) }, size: { width: expect.any(Number) } });
});

test("좌표 없이 거듭 추가해도 겹치지 않고, 커진 그룹은 이웃을 밀어낸다", async () => {
  await call("add_node", { nodes: [{ id: "g", type: "group", label: "g" }, { id: "right", type: "process", label: "r" }, { id: "below", type: "group", label: "b" }] });
  for (let round = 0; round < 4; round++) {
    const parents = ["g", "below", null, "g"];
    await call("add_node", { nodes: parents.map((parentId, i) => ({ type: i % 2 ? "decision" : "database", label: `${round}-${i}`, parentId })) });
    expect(problems(), `${round}회`).toEqual([]);
  }
  await call("add_node", { nodes: Array.from({ length: 50 }, (_, i) => ({ type: "process", label: `${i}` })) });
  expect(problems()).toEqual([]);
});

test("중첩 그룹이 함께 커져도 바깥의 오른쪽 이웃은 오른쪽으로 밀린다", async () => {
  await call("add_node", { nodes: [
    { id: "outer", type: "group", label: "o", position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
    { id: "inner", type: "group", label: "i", parentId: "outer", position: { x: 24, y: 64 }, size: { width: 200, height: 200 } },
    { id: "mid", type: "process", label: "m", parentId: "outer", position: { x: 240, y: 100 }, size: { width: 100, height: 60 } },
    { id: "right", type: "process", label: "r", position: { x: 424, y: 50 }, size: { width: 100, height: 60 } },
  ] });
  await call("add_node", { nodes: [{ id: "wide", type: "process", label: "w", parentId: "inner", position: { x: 24, y: 64 }, size: { width: 400, height: 60 } }] });
  expect(problems()).toEqual([]);
  expect(node("mid").position.y).toBe(100);
  expect(node("right").position.y).toBe(50);
  expect(node("right").position.x).toBeGreaterThan(424);
});

test("노드와 엣지를 고치고 지운다", async () => {
  await call("add_node", { nodes: [{ id: "g", type: "group", label: "g" }, { id: "a", type: "process", label: "a", subtext: "그대로" }, { id: "b", type: "process", label: "b" }] });
  await call("add_edge", { edges: [{ id: "e", source: "a", target: "b" }] });
  await call("update_node", { id: "a", label: "새 이름", type: "database", tags: ["x"] });
  expect(node("a")).toMatchObject({ label: "새 이름", type: "database", subtext: "그대로", tags: ["x"], parentId: null });
  await call("update_node", { id: "a", parentId: "g" });
  expect(node("a")).toMatchObject({ parentId: "g", position: { x: 24, y: 64 } });
  await call("update_node", { id: "a", position: { x: 400, y: 300 } });
  expect(node("a").position).toEqual({ x: 400, y: 300 });
  expect(problems()).toEqual([]);
  await call("update_edge", { id: "e", target: "g", label: "l", line: "dashed" });
  expect(server.workspace.hub().doc.edges[0]).toMatchObject({ source: "a", target: "g", label: "l", line: "dashed" });

  const { revision } = server.workspace.hub().doc;
  expect(await call("update_node", { id: "a" })).toEqual({ tabId: active(), revision }); // 바꿀 것이 없으면 리비전도 그대로다
  await call("delete_node", { id: "g" });
  expect(node("a").parentId).toBeNull();
  expect(server.workspace.hub().doc.edges).toEqual([]);
  await call("add_edge", { edges: [{ id: "e2", source: "a", target: "b" }] });
  await call("delete_edge", { id: "e2" });
  await call("add_node", { nodes: [{ id: "h", type: "group", label: "h" }, { id: "c", type: "note", label: "c", parentId: "h" }] });
  await call("delete_node", { id: "h", children: "cascade" });
  expect(server.workspace.hub().doc).toMatchObject({ nodes: [{ id: "a" }, { id: "b" }], edges: [] });
});

test("접고 펼치고 정렬하고 내보낸다", async () => {
  await call("add_node", { nodes: [{ id: "g", type: "group", label: "g" }, ...["a", "b", "c"].map((id) => ({ id, type: "process", label: id, parentId: "g" })), { id: "z", type: "process", label: "z" }] });
  await call("add_edge", { edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }, { source: "c", target: "z" }] });
  await call("apply_auto_layout", { direction: "DOWN" });
  expect(server.workspace.hub().doc.direction).toBe("DOWN");
  expect(node("a").position.y).toBeLessThan(node("b").position.y);
  await call("apply_auto_layout", { groupId: "g", direction: "RIGHT" });
  expect(node("a").position.x).toBeLessThan(node("b").position.x);
  expect(server.workspace.hub().doc.direction).toBe("DOWN");
  expect(problems()).toEqual([]);

  expect(await call("toggle_group_collapse", { id: "g", collapsed: true })).toEqual({ tabId: active(), revision: 5 });
  expect(await call("toggle_group_collapse", { id: "g", collapsed: true })).toEqual({ tabId: active(), revision: 5 });
  await call("update_node", { id: "z", position: { x: node("g").position.x + 30, y: node("g").position.y + 100 } });
  await call("toggle_group_collapse", { id: "g" });
  expect(node("g")).toMatchObject({ collapsed: false });
  expect(problems()).toEqual([]);

  const exported = Workflow.parse(await call("export_workflow_json"));
  expect(exported).toEqual(server.workspace.hub().doc);
  expect(exported).toEqual(JSON.parse(await readFile(join(dir, ".graph-draw", `${active()}.json`), "utf8")));
});

test("잘못된 요청은 이유를 알리고 문서를 바꾸지 않는다", async () => {
  await call("add_node", { nodes: [{ id: "g", type: "group", label: "g" }, { id: "h", type: "group", label: "h", parentId: "g" }, { id: "a", type: "process", label: "a" }] });
  await refused("add_node", { nodes: [{ id: "ok", type: "process", label: "" }, { id: "a", type: "process", label: "" }] }, "DUPLICATE_ID");
  await refused("add_node", { nodes: [{ id: "p", type: "group", label: "", parentId: "q" }, { id: "q", type: "group", label: "", parentId: "p" }] }, "INVALID_PARENT");
  await refused("add_node", { nodes: [{ type: "process", label: "", parentId: "a" }] }, "INVALID_PARENT");
  await refused("add_node", { nodes: [{ type: "circle", label: "" }] }, "type");
  await refused("add_node", { nodes: [{ type: "process", label: "", color: "red" }] }, "color");
  await refused("add_node", { nodes: [] }, "nodes");
  await refused("add_edge", { edges: [{ source: "a", target: "없음" }] }, "target");
  await refused("add_edge", { edges: [{ source: "a", target: "nope" }] }, "NOT_FOUND");
  await refused("update_node", { id: "nope", label: "x" }, "NOT_FOUND");
  await refused("update_node", { id: "g", type: "process" }, "TYPE_MISMATCH");
  await refused("update_node", { id: "g", parentId: "h" }, "CYCLE");
  await refused("update_edge", { id: "nope", label: "x" }, "NOT_FOUND");
  await refused("update_edge", { id: "nope" }, "NOT_FOUND");
  await refused("delete_node", { id: "nope" }, "NOT_FOUND");
  await refused("delete_edge", { id: "nope" }, "NOT_FOUND");
  await refused("toggle_group_collapse", { id: "a" }, "TYPE_MISMATCH");
  await refused("apply_auto_layout", { groupId: "a" }, "TYPE_MISMATCH");
  await refused("update_node", { id: "a", label: "x", expectedRevision: 0 }, "REVISION_CONFLICT");
  await call("update_node", { id: "a", label: "x", expectedRevision: 1 });
  expect(node("a").label).toBe("x");
});

test("동시에 호출해도 하나씩 처리하고 겹치지 않게 놓는다", async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => call("add_node", { nodes: [{ id: `n${i}`, type: "process", label: `${i}` }] })));
  expect(server.workspace.hub().doc).toMatchObject({ revision: 20 });
  expect(problems()).toEqual([]);
});

test("웹 화면을 제공하되 폴더 밖과 다른 출처에는 열어 주지 않는다", async () => {
  const send = (path: string, headers = {}, method = "GET", body = "") => new Promise<{ status: number; type: string | undefined; text: string }>((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: server.port, path, method, headers }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode!, type: response.headers["content-type"], text });
    });
    r.on("error", reject).end(body);
  });
  expect(await send("/")).toMatchObject({ status: 200, type: "text/html; charset=utf-8", text: "<h1>page</h1>" });
  expect(await send("/assets/a.js?v=1")).toMatchObject({ status: 200, type: "text/javascript" });
  for (const path of ["/../workflow.json", "/%2e%2e/workflow.json", "/..%5cworkflow.json", "/nope", "/assets"]) {
    expect((await send(path)).status, path).toBe(404);
  }
  const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_node", arguments: { nodes: [{ type: "note", label: "x" }] } } });
  const json = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  expect((await send("/mcp", { ...json, origin: "https://evil.example" }, "POST", rpc)).status).toBe(403);
  expect((await send("/mcp", { ...json, host: "evil.example" }, "POST", rpc)).status).toBe(403);
  expect((await send("/mcp")).status).toBe(405);
  expect((await send("/mcp", json, "POST", "{broken")).status).toBe(400);
  expect(server.workspace.hub().doc.nodes).toEqual([]);
  expect((await send("/mcp", json, "POST", rpc)).status).toBe(200);
  expect(server.workspace.hub().doc.nodes).toHaveLength(1);
});

test("탭을 만들고 옮기고 닫으며, tabId를 생략하면 활성 탭에 적용한다", async () => {
  const first = active();
  const { tabId: second } = await call("create_tab", { title: "둘째" });
  expect(active()).toBe(second);
  expect(await call("add_node", { nodes: [{ id: "a", type: "note", label: "활성" }] })).toMatchObject({ tabId: second, revision: 1 });
  expect(await call("add_node", { tabId: first, nodes: [{ id: "a", type: "note", label: "지정" }] })).toMatchObject({ tabId: first, revision: 1 });
  expect(await call("get_graph")).toMatchObject({ tabId: second, title: "둘째", nodes: [{ label: "활성" }] });
  expect(await call("get_graph", { tabId: first })).toMatchObject({ tabId: first, nodes: [{ label: "지정" }] });
  // 나머지 쓰기 도구도 지정한 탭만 바꾼다
  await call("add_node", { tabId: first, nodes: [{ id: "g", type: "group", label: "g" }] });
  await call("add_edge", { tabId: first, edges: [{ id: "e", source: "a", target: "g" }] });
  await call("update_node", { tabId: first, id: "a", label: "고침" });
  await call("update_edge", { tabId: first, id: "e", label: "고침" });
  await call("toggle_group_collapse", { tabId: first, id: "g" });
  await call("apply_auto_layout", { tabId: first });
  expect(await call("export_workflow_json", { tabId: first })).toMatchObject({ revision: 7, nodes: [{ label: "고침" }, { collapsed: true }], edges: [{ label: "고침" }] });
  await call("delete_edge", { tabId: first, id: "e" });
  await call("delete_node", { tabId: first, id: "g" });
  expect(await call("list_tabs")).toEqual({ activeTabId: second, tabs: [
    { tabId: first, title: "Untitled", opened: true, revision: 9 }, { tabId: second, title: "둘째", opened: true, revision: 1 },
  ] });

  expect(await call("close_tab")).toMatchObject({ activeTabId: first, tabs: [{ tabId: first, opened: true }, { tabId: second, opened: false }] });
  await refused("get_graph", { tabId: second }, "goto_tab");
  await refused("add_node", { tabId: second, nodes: [{ type: "note", label: "" }] }, "goto_tab");
  await refused("goto_tab", { tabId: "nope" }, "NOT_FOUND");
  expect(await call("goto_tab", { tabId: second })).toEqual({ tabId: second });
  expect(node("a").label).toBe("활성");
});

test("파이썬 폴더를 새 탭에 그린다", async () => {
  const path = join(dir, "sample");
  await mkdir(path);
  await writeFile(join(path, "a.py"), "class A:\n    def go(self): pass\ndef f(): pass\ndef run(x):\n    f()\n    x.go()\n");
  await writeFile(join(path, "bad.py"), "def (:\n");
  const result = await call("import_python", { path });
  expect(result).toEqual({
    tabId: active(), files: 1, nodes: 6, calls: 1, guessed: 1, ambiguous: 0,
    skipped: [{ path: "bad.py", reason: expect.any(String) }], skippedCount: 1,
  });
  expect(server.workspace.hub().doc.title).toBe("sample");
  expect(problems()).toEqual([]);
  await call("import_python", { path, title: "직접 정한 제목" });
  expect(server.workspace.hub().doc.title).toBe("직접 정한 제목");
});

test("그릴 수 없는 경로면 탭을 만들지 않는다", async () => {
  await writeFile(join(dir, "file.py"), "");
  await mkdir(join(dir, "empty"));
  const { items } = server.workspace.tabs;
  await refused("import_python", { path: "./src" }, "절대 경로");
  await refused("import_python", { path: join(dir, "missing") }, "폴더가 없습니다");
  await refused("import_python", { path: join(dir, "file.py") }, "폴더가 없습니다");
  await refused("import_python", { path: join(dir, "empty") }, "파이썬 파일이 없습니다");
  expect(server.workspace.tabs.items).toEqual(items);
});
