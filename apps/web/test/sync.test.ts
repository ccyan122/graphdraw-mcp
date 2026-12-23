import { startServer, type HubServer } from "@graph-draw/mcp-server";
import {
  applyTx, createEdge, createNode, createWorkflow, newId, PROTOCOL, settledOps, Workflow,
  type GraphNode, type Op, type ServerMessage,
} from "@graph-draw/shared-schema";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { onApplied, onRejected, onWelcome, isElsewhere, type Replica, type Tx } from "../src/replica.ts";

let dir: string;
let file: string;
let server: HubServer;
const clients: Client[] = [];
const start = async (port = 0) => { server = await startServer({ dir, port }); };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sync-"));
  file = join(dir, "main.json");
  await writeFile(file, JSON.stringify(createWorkflow()));
  await start();
});
afterEach(async () => {
  for (const c of clients.splice(0)) c.socket?.terminate();
  await server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** socket.ts와 같은 규칙을 따르는, 화면 없는 클라이언트 */
class Client {
  replica: Replica = { tabId: null, base: null, pending: [], doc: createWorkflow() };
  socket: WebSocket | null = null;
  online = false;
  rejected: string[] = [];
  constructor() { clients.push(this); }

  async connect() {
    const socket = (this.socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`));
    socket.on("message", (data) => { if (socket === this.socket) this.receive(JSON.parse(String(data))); });
    socket.on("error", () => {});
    socket.on("open", () => this.hello());
    await vi.waitFor(() => expect(this.online).toBe(true), { interval: 5 });
  }
  disconnect() {
    this.socket?.terminate();
    this.socket = null;
    this.online = false;
  }
  hello() { this.socket!.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, clientId: "c" })); }
  send(tx: Tx) { this.socket!.send(JSON.stringify({ t: "tx", tabId: this.replica.tabId, ...tx })); }
  edit(...ops: Op[]): boolean {
    const result = applyTx(this.replica.doc, ops);
    if (!result.ok) return false;
    const tx = { txId: newId(), label: "", ops };
    this.replica = { ...this.replica, pending: [...this.replica.pending, tx], doc: result.doc };
    if (this.online) this.send(tx);
    return true;
  }
  receive(m: ServerMessage) {
    if (m.t === "welcome") {
      const next = onWelcome(this.replica, m);
      if (next === "choose") throw new Error("choose");
      this.replica = next;
      this.online = true;
      next.pending.forEach((tx) => this.send(tx));
    } else if (m.t === "rejected") {
      this.rejected.push(m.code);
      this.replica = onRejected(this.replica, m.txId);
    } else if (m.t === "applied") {
      const next = onApplied(this.replica, m);
      if (!next) throw new Error("변경을 놓침");
      this.replica = next;
    }
  }
  node(id: string) { return this.replica.doc.nodes.find((n) => n.id === id); }
}

async function converged() {
  await vi.waitFor(() => {
    for (const c of clients) {
      expect(c.replica.pending).toHaveLength(0);
      expect(c.replica.doc.revision).toBe(server.workspace.hub().doc.revision);
    }
  }, { timeout: 5000, interval: 10 });
  const stored = Workflow.parse(JSON.parse(await readFile(file, "utf8")));
  expect(stored).toEqual(server.workspace.hub().doc);
  for (const c of clients) {
    expect(c.replica.doc).toEqual(server.workspace.hub().doc);
    expect(c.replica.base).toEqual(server.workspace.hub().doc);
  }
}

async function pair(nodes: GraphNode[], edges: Workflow["edges"] = []): Promise<[Client, Client]> {
  const [a, b] = [new Client(), new Client()];
  await a.connect();
  a.edit(...nodes.map((node): Op => ({ op: "node.add", node })), ...edges.map((edge): Op => ({ op: "edge.add", edge })));
  await b.connect();
  await converged();
  return [a, b];
}
const make = (id: string, type: GraphNode["type"] = "process", extra = {}) => createNode({ id, type, label: id, ...extra });

function randomOp(doc: Workflow, random: () => number): Op {
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const node = pick(doc.nodes);
  const other = pick(doc.nodes);
  const position = { x: Math.floor(random() * 900), y: Math.floor(random() * 900) };
  const kind = random();
  if (!node || !other || kind < 0.25) return { op: "node.add", node: make(newId(), random() < 0.3 ? "group" : "process", { position }) };
  if (kind < 0.45) return { op: "node.update", id: node.id, patch: random() < 0.5 ? { label: `${random()}` } : { category: pick(["data", "infra", "backend"] as const)! } };
  if (kind < 0.65) return { op: "node.place", id: node.id, parentId: pick([null, ...doc.nodes.filter((n) => n.type === "group").map((n) => n.id)])!, position };
  if (kind < 0.75) return { op: "node.delete", id: node.id, children: pick(["promote", "cascade"] as const)! };
  if (kind < 0.92) return { op: "edge.add", edge: createEdge({ source: node.id, target: other.id }) };
  const edge = pick(doc.edges);
  return edge ? { op: "edge.update", id: edge.id, patch: { label: `${random()}`, target: other.id } } : { op: "doc.update", patch: { title: `t${random()}` } };
}

test("세 클라이언트가 동시에 무작위로 편집하고 연결이 끊겨도 모두 같은 문서가 된다", async () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const group = [new Client(), new Client(), new Client()];
  for (const c of group) await c.connect();
  await converged();
  let conflicts = 0;
  for (let round = 0; round < 60; round++) {
    for (const c of group) {
      if (c.online && random() < 0.12) c.disconnect(); // 응답을 받기 전에 끊기는 경우를 포함한다
      for (let i = 0; i < 4; i++) c.edit(randomOp(c.replica.doc, random));
    }
    if (random() < 0.5) await new Promise((resolve) => setTimeout(resolve, 3));
    for (const c of group) if (!c.online && random() < 0.4) await c.connect();
  }
  for (const c of group) if (!c.online) await c.connect();
  await converged();
  for (const c of group) conflicts += c.rejected.length;
  expect(server.workspace.hub().doc.revision).toBeGreaterThan(300);
  expect(conflicts).toBeGreaterThan(0); // 충돌이 실제로 일어난 시험이어야 의미가 있다
});

test("같은 노드의 다른 필드는 둘 다 반영되고, 같은 필드는 나중에 도착한 값이 남는다", async () => {
  const [a, b] = await pair([make("n")]);
  a.edit({ op: "node.update", id: "n", patch: { label: "A" } });
  b.edit({ op: "node.update", id: "n", patch: { category: "data" } });
  await converged();
  expect(a.node("n")).toMatchObject({ label: "A", category: "data" });

  const order: string[] = [];
  server.workspace.hub().subscribe(({ ops: [op] }) => { if (op?.op === "node.update") order.push(op.patch.label!); });
  a.edit({ op: "node.update", id: "n", patch: { label: "첫째" } });
  b.edit({ op: "node.update", id: "n", patch: { label: "둘째" } });
  await converged();
  expect(order).toHaveLength(2);
  expect(b.node("n")!.label).toBe(order[1]);
});

test("삭제가 수정보다 우선한다", async () => {
  const [a, b] = await pair([make("n")]);
  b.disconnect();
  b.edit({ op: "node.update", id: "n", patch: { label: "늦은 수정" } });
  a.edit({ op: "node.delete", id: "n", children: "promote" });
  await vi.waitFor(() => expect(server.workspace.hub().doc.nodes).toEqual([]));
  await b.connect();
  await converged();
  expect(b.rejected).toEqual(["NOT_FOUND"]);
});

test("서로를 자기 안에 넣는 동시 이동은 나중 것이 거부된다", async () => {
  const [a, b] = await pair([make("g", "group"), make("h", "group")]);
  b.disconnect();
  a.edit({ op: "node.place", id: "g", parentId: "h", position: { x: 24, y: 64 } });
  b.edit({ op: "node.place", id: "h", parentId: "g", position: { x: 24, y: 64 } });
  await vi.waitFor(() => expect(server.workspace.hub().doc.nodes[0]!.parentId).toBe("h"));
  await b.connect();
  await converged();
  expect(b.rejected).toEqual(["CYCLE"]);
  expect(b.node("h")!.parentId).toBeNull();
});

test("그룹이 바뀐 노드에는 이전 부모 기준의 정렬 결과를 적용하지 않는다", async () => {
  const [a, b] = await pair([make("g", "group"), make("n"), make("m")]);
  b.disconnect();
  b.edit({ op: "layout.apply", entries: ["n", "m"].map((id) => ({ id, parentId: null, position: { x: 500, y: 500 } })) });
  a.edit({ op: "node.place", id: "n", parentId: "g", position: { x: 30, y: 70 } });
  await vi.waitFor(() => expect(server.workspace.hub().doc.nodes[1]!.parentId).toBe("g"));
  await b.connect();
  await converged();
  expect(a.node("n")).toMatchObject({ parentId: "g", position: { x: 30, y: 70 } });
  expect(a.node("m")!.position).toEqual({ x: 500, y: 500 });
});

test("정렬을 계산하는 동안 구조가 바뀌면 최대 3회까지 다시 계산한다", async () => {
  let doc = createWorkflow({ nodes: [make("a")] });
  const run = (changes: number) => {
    let calls = 0;
    return settledOps(() => doc, async () => {
      if (calls++ < changes) doc = { ...doc, nodes: [...doc.nodes, make(newId())] };
      return [];
    }).then(() => calls);
  };
  expect(await run(0)).toBe(1);
  expect(await run(1)).toBe(2);
  expect(await run(99)).toBe(3);
  // 라벨만 바뀐 것은 구조 변경이 아니다
  let calls = 0;
  await settledOps(() => doc, async () => {
    calls++;
    doc = { ...doc, nodes: doc.nodes.map((n) => ({ ...n, label: "x" })) };
    return [];
  });
  expect(calls).toBe(1);
});

test("허브를 다시 시작해도 끊긴 동안의 변경이 반영된다", async () => {
  const [a, b] = await pair([make("n")]);
  const { port } = server;
  await server.close();
  a.disconnect();
  b.disconnect();
  a.edit({ op: "node.add", node: make("offline") });
  b.edit({ op: "node.update", id: "n", patch: { label: "오프라인" } });
  await start(port);
  await a.connect();
  await b.connect();
  await converged();
  expect(a.node("offline")).toBeDefined();
  expect(a.node("n")!.label).toBe("오프라인");
});

test("허브에 없는 문서를 만나면 잃을 내용이 있을 때만 묻는다", () => {
  const nodes = [make("n")];
  const local = createWorkflow({ nodes });
  const hub = createWorkflow({ nodes: [make("h")], revision: 5 });
  const welcome = (doc: Workflow, ...others: { tabId: string; docId: string }[]) => ({
    t: "welcome" as const, protocol: PROTOCOL, tabId: "main", doc,
    tabs: { active: "main", items: [{ tabId: "main", docId: doc.id }, ...others].map((tab) => ({ ...tab, title: "", opened: true })) },
  }) satisfies ServerMessage;
  const unlinked: Replica = { tabId: null, base: null, pending: [], doc: local };
  const pending = [{ txId: "t", label: "", ops: [{ op: "doc.update" as const, patch: { title: "x" } }] }];
  const linked: Replica = { tabId: "other", base: local, pending, doc: local };

  expect(onWelcome(unlinked, welcome(hub))).toBe("choose");
  expect(onWelcome(linked, welcome(hub))).toBe("choose");
  // 폴더가 바뀌어 같은 이름의 탭이 다른 문서일 때
  expect(onWelcome(linked, welcome(hub, { tabId: "other", docId: "different" }))).toBe("choose");
  expect(onWelcome({ ...linked, tabId: "main" }, welcome(hub))).toBe("choose");
  // 보던 탭이 허브에 있으면 묻지 않고 활성 탭으로 옮긴다. 남은 변경은 원래 탭으로 보낸다
  const elsewhere = welcome(hub, { tabId: "other", docId: local.id });
  expect(isElsewhere(linked, elsewhere)).toBe(true);
  expect(onWelcome(linked, elsewhere)).toEqual({ tabId: "main", base: hub, pending: [], doc: hub });
  expect(onWelcome({ ...linked, pending: [] }, welcome(hub))).toMatchObject({ doc: hub, pending: [] });
  expect(onWelcome({ ...unlinked, doc: createWorkflow() }, welcome(hub))).toMatchObject({ doc: hub });
  // 탭이 생기기 전 버전이 저장한 내용은 문서 id로 이어진다
  expect(onWelcome({ ...linked, tabId: null }, welcome(local))).toMatchObject({ tabId: "main", pending });
  expect(onWelcome(unlinked, welcome(createWorkflow()))).toMatchObject({ tabId: "main", pending: [{}], doc: { id: local.id, nodes } });
});

test("허브가 거부하면 그 변경만 화면에서 되돌린다", () => {
  const doc = createWorkflow({ nodes: [make("n")] });
  const rename = (txId: string, patch: object): Tx => ({ txId, label: "", ops: [{ op: "node.update", id: "n", patch }] });
  const pending = [rename("t1", { label: "거부됨" }), rename("t2", { category: "data" })];
  const shown = applyTx(doc, pending.flatMap((tx) => tx.ops));
  if (!shown.ok) throw new Error();
  const after = onRejected({ tabId: "main", base: doc, pending, doc: shown.doc }, "t1");
  expect(after.pending.map((tx) => tx.txId)).toEqual(["t2"]);
  expect(after.doc.nodes[0]).toMatchObject({ label: "n", category: "data" });
});
