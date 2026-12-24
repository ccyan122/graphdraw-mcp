import { createNode, createWorkflow, PROTOCOL, Workflow, type ServerMessage } from "@graph-draw/shared-schema";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { startServer, type HubServer } from "../src/server.ts";

let dir: string;
let file: string;
let server: HubServer | undefined;
let child: ChildProcess | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hub-"));
  file = join(dir, "main.json");
  await writeFile(file, JSON.stringify(createWorkflow()));
});
afterEach(async () => {
  child?.kill("SIGKILL");
  await server?.close();
  server = child = undefined;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const start = async (origins: string[] = []) => (server = await startServer({ dir, port: 0, origins }));
const onDisk = async () => Workflow.parse(JSON.parse(await readFile(file, "utf8")));
const add = (id: string) => ({ op: "node.add" as const, node: createNode({ id, type: "process", label: id }) });
const tx = (txId: string, ...ops: unknown[]) => ({ t: "tx", tabId: "main", txId, label: "test", ops });

async function client(port: number, hello = true) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox: ServerMessage[] = [];
  const closed = new Promise<number>((resolve) => socket.on("close", resolve));
  socket.on("message", (data) => inbox.push(JSON.parse(String(data))));
  await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
  const send = (message: unknown) => socket.send(typeof message === "string" ? message : JSON.stringify(message));
  if (hello) send({ t: "hello", protocol: PROTOCOL, clientId: "tester" });
  const find = async (match: (m: ServerMessage) => boolean) => vi.waitFor(() => {
    const found = inbox.find(match);
    if (!found) throw new Error(`기다리던 메시지가 없음: ${JSON.stringify(inbox).slice(0, 300)}`);
    return found;
  }, { timeout: 3000, interval: 5 });
  return { socket, inbox, send, find, closed, reply: (txId: string) => find((m) => "txId" in m && m.txId === txId) };
}

/** 업그레이드 요청의 HTTP 상태 코드 */
const upgradeStatus = (port: number, headers: Record<string, string>, path = "/ws") => new Promise<number>((resolve, reject) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  socket.on("open", () => { resolve(101); socket.terminate(); });
  socket.on("unexpected-response", (_, response) => { resolve(response.statusCode!); socket.terminate(); });
  socket.on("error", reject);
});

test("적용한 변경은 응답 전에 파일에 저장되고 모든 클라이언트에 전달된다", async () => {
  const { port } = await start();
  const [a, b] = [await client(port), await client(port)];
  await b.find((m) => m.t === "welcome");
  a.send(tx("t1", add("n1")));
  expect(await a.reply("t1")).toMatchObject({ t: "applied", revision: 1, origin: { kind: "web", clientId: "tester" } });
  expect((await onDisk()).nodes.map((n) => n.id)).toEqual(["n1"]);
  expect(await b.reply("t1")).toMatchObject({ t: "applied", revision: 1 });
});

test("같은 tx를 다시 보내도 한 번만 적용한다", async () => {
  const { port, workspace } = await start();
  const a = await client(port);
  a.send(tx("t1", add("n1")));
  a.send(tx("t1", add("n1")));
  await vi.waitFor(() => expect(a.inbox.filter((m) => m.t === "applied")).toHaveLength(2));
  expect(workspace.hub().doc.revision).toBe(1);
});

test("허용하지 않은 Origin과 Host를 거부한다", async () => {
  const { port } = await start(["http://127.0.0.1:5173"]);
  const host = `127.0.0.1:${port}`;
  expect(await upgradeStatus(port, {})).toBe(101);
  for (const origin of [`http://${host}`, `http://localhost:${port}`, "http://127.0.0.1:5173", "http://localhost:5173"]) {
    expect(await upgradeStatus(port, { origin }), origin).toBe(101);
  }
  for (const origin of ["https://evil.example", "null", "http://127.0.0.1:3000", `http://${host}.evil.example`, `https://${host}`]) {
    expect(await upgradeStatus(port, { origin }), origin).toBe(403);
  }
  expect(await upgradeStatus(port, { host: `evil.example:${port}` })).toBe(403);
  expect(await upgradeStatus(port, {}, "/other")).toBe(403);
  const status = await new Promise((resolve) => get({ port, host: "127.0.0.1", headers: { host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }));
  expect(status).toBe(403);
});

test("잘못된 메시지를 거부하고 계속 동작한다", async () => {
  const { port, workspace } = await start();
  const good = await client(port);
  for (const bad of ["{", "null", "[]", { t: "hello", protocol: 99, clientId: "x" }, tx("t0", add("early"))]) {
    expect(await (async () => { const c = await client(port, false); c.send(bad); return c.closed; })(), JSON.stringify(bad)).toBe(1008);
  }
  good.send(tx("bad", { op: "node.add", node: { id: "../x" } }));
  expect(await good.reply("bad")).toMatchObject({ t: "rejected", code: "INVALID_MESSAGE" });
  good.send(tx("missing", add("ok"), { op: "node.delete", id: "nope", children: "promote" }));
  expect(await good.reply("missing")).toMatchObject({ t: "rejected", code: "NOT_FOUND", opIndex: 1 });
  expect(workspace.hub().doc.nodes).toEqual([]);
  good.send(tx("fine", add("ok")));
  expect(await good.reply("fine")).toMatchObject({ t: "applied", revision: 1 });
});

test("예상하지 못한 오류가 나면 그 연결만 닫고 계속 동작한다", async () => {
  const { port, workspace } = await start();
  const [a, b] = [await client(port), await client(port)];
  const log = vi.spyOn(console, "error").mockImplementationOnce(() => {});
  vi.spyOn(workspace, "goto").mockRejectedValueOnce(new Error("boom"));
  a.send({ t: "tab.goto", tabId: "main" });
  expect(await a.closed).toBe(1011);
  expect(log).toHaveBeenCalledOnce();
  b.send(tx("t1", add("n1")));
  expect(await b.reply("t1")).toMatchObject({ t: "applied", revision: 1 });
});

test("txId의 형식이 잘못되면 그 값을 되돌려 보내지 않고 연결을 닫는다", async () => {
  const { port } = await start();
  const a = await client(port);
  a.send(tx("../x", add("n1")));
  expect(await a.closed).toBe(1008);
  expect(a.inbox.filter((m) => m.t === "rejected")).toEqual([]);
});

test("저장하지 못하면 거부하고 문서를 되돌리며, 다음 변경은 처리한다", async () => {
  const { port, workspace } = await start();
  const a = await client(port);
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  const { mkdir } = await import("node:fs/promises");
  await mkdir(`${file}.tmp`); // 임시 파일을 만들 수 없게 한다
  a.send(tx("t1", add("n1")));
  expect(await a.reply("t1")).toMatchObject({ t: "rejected", code: "PERSIST_FAILED" });
  expect(workspace.hub().doc.nodes).toEqual([]);
  await rm(`${file}.tmp`, { recursive: true });
  a.send(tx("t2", add("n2")));
  expect(await a.reply("t2")).toMatchObject({ t: "applied", revision: 1 });
});

test("외부에서 수정한 파일은 덮어쓰기 전에 사본으로 남긴다", async () => {
  const { port } = await start();
  const a = await client(port);
  a.send(tx("t1", add("n1")));
  await a.reply("t1");
  const outside = JSON.stringify(createWorkflow({ title: "외부 편집" }));
  await writeFile(file, outside);
  vi.spyOn(console, "warn").mockImplementationOnce(() => {});
  a.send(tx("t2", add("n2")));
  await a.reply("t2");
  a.send(tx("t3", add("n3")));
  await a.reply("t3");
  const copies = (await readdir(dir)).filter((name) => name.includes(".conflict-"));
  expect(copies).toHaveLength(1);
  expect(await readFile(join(dir, copies[0]!), "utf8")).toBe(outside);
  expect((await onDisk()).nodes).toHaveLength(3);
});

test("손상된 파일은 덮어쓰지 않고 시작을 거부한다", async () => {
  for (const text of ["{broken", "{}", ""]) {
    await writeFile(file, text);
    await expect(start()).rejects.toThrow(file);
    expect(await readFile(file, "utf8")).toBe(text);
  }
});

test("강제 종료해도 응답한 변경은 파일에 남고, 다시 시작하면 이어진다", async () => {
  const launch = async () => {
    child = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts"), "--dir", dir, "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
    for await (const line of createInterface({ input: child.stdout! })) {
      const match = /127\.0\.0\.1:(\d+)/.exec(line);
      if (match) return Number(match[1]);
    }
    throw new Error("허브가 시작되지 않음");
  };
  for (let round = 0; round < 3; round++) {
    const a = await client(await launch());
    a.socket.on("error", () => {});
    for (let i = 0; i < 200; i++) a.send(tx(`r${round}-${i}`, add(`r${round}-n${i}`)));
    await a.reply(`r${round}-${10 + round * 7}`);
    child!.kill("SIGKILL");
    await a.closed;
    const acknowledged = a.inbox.flatMap((m) => (m.t === "applied" ? m.ops : [])).map((op) => (op.op === "node.add" ? op.node.id : ""));
    const stored = (await onDisk()).nodes.map((n) => n.id);
    expect(acknowledged.length).toBeGreaterThan(10);
    expect(acknowledged.filter((id) => !stored.includes(id))).toEqual([]);
  }
});
