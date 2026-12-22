import { describe, expect, test } from "vitest";
import { applyTx, Op, Workflow, type GraphNode } from "../src/index.ts";
import { edge, freeze, group, leaf, randomWorkflow, rng, workflow, type Rng } from "./helpers.ts";

function randomOp(r: Rng, doc: Workflow, n: number): Op {
  const nodeId = () => (doc.nodes.length ? r.pick(doc.nodes).id : "none");
  const edgeId = () => (doc.edges.length ? r.pick(doc.edges).id : "none");
  const groups = doc.nodes.filter((x) => x.type === "group").map((x) => x.id);
  const parent = () => r.pick([null, ...groups]);
  const at = () => ({ x: r.int(999), y: r.int(999) });
  const size = () => ({ width: 100 + r.int(500), height: 100 + r.int(500) });
  return r.pick<() => Op>([
    () => ({ op: "node.add", node: leaf(`new${n}`, parent()), index: r.int(doc.nodes.length + 1) }),
    () => ({ op: "node.add", node: group(`new${n}`, parent()) }),
    () => ({ op: "node.update", id: nodeId(), patch: { label: `L${n}`, tags: ["t"] } }),
    () => ({ op: "node.update", id: nodeId(), patch: { collapsed: r.next() < 0.5 } }),
    () => ({ op: "node.update", id: nodeId(), patch: { type: "database", size: size() } }),
    () => ({ op: "node.place", id: nodeId(), parentId: parent(), position: at() }),
    () => ({ op: "node.delete", id: nodeId(), children: "promote" }),
    () => ({ op: "node.delete", id: nodeId(), children: "cascade" }),
    () => ({ op: "edge.add", edge: edge(nodeId(), nodeId(), `newE${n}`), index: r.int(doc.edges.length + 1) }),
    () => ({ op: "edge.update", id: edgeId(), patch: { target: nodeId(), line: "dashed" } }),
    () => ({ op: "edge.delete", id: edgeId() }),
    () => ({
      op: "layout.apply",
      entries: [0, 1, 2].map(() => ({ id: nodeId(), parentId: parent(), position: at(), size: size() })),
    }),
    () => ({ op: "doc.update", patch: { title: `T${n}` } }),
    () => ({ op: "doc.replace", doc: randomWorkflow(r, 4, 2, 3) }),
  ])();
}

test("무작위 tx 2,000개: 결과가 유효하고, 역방향 tx로 원본과 완전히 같아진다", () => {
  const seen = new Set<string>();
  for (let seed = 0; seed < 2000; seed++) {
    const r = rng(seed);
    const before = freeze(randomWorkflow(r, 12, 6, 15));
    const ops: Op[] = [];
    let current: Workflow = before;
    for (let i = 0; i < 8; i++) {
      const op = freeze(randomOp(r, current, i));
      const step = applyTx(current, [op]);
      if (!step.ok) continue;
      seen.add(op.op);
      ops.push(op);
      current = step.doc;
    }
    const result = applyTx(before, ops);
    if (!result.ok) throw new Error(`seed ${seed}: ${result.message}`);
    expect(result.doc, `seed ${seed}`).toEqual(current);
    expect(Workflow.safeParse(result.doc).success, `seed ${seed}`).toBe(true);
    // 역방향 Op도 네트워크로 전송되므로 스키마를 통과해야 한다
    const inverse = result.inverse.map((op) => Op.parse(op));
    const back = applyTx(result.doc, inverse);
    expect(back.ok && back.doc, `seed ${seed}`).toEqual(before);
  }
  expect(seen.size).toBe(Op.options.length);
});

describe("거부된 tx는 아무것도 바꾸지 않는다", () => {
  const doc = freeze(workflow([group("g"), group("h", "g"), leaf("a", "h"), leaf("b")], [edge("a", "b")]));
  const at = { x: 0, y: 0 };
  test.each<[string, Op]>([
    ["NOT_FOUND", { op: "node.update", id: "x", patch: { label: "" } }],
    ["NOT_FOUND", { op: "edge.add", edge: edge("a", "x") }],
    ["NOT_FOUND", { op: "edge.update", id: "a-b", patch: { source: "x" } }],
    ["DUPLICATE_ID", { op: "node.add", node: leaf("a-b") }],
    ["DUPLICATE_ID", { op: "edge.add", edge: edge("a", "b", "g") }],
    ["INVALID_PARENT", { op: "node.place", id: "a", parentId: "b", position: at }],
    ["INVALID_PARENT", { op: "node.add", node: leaf("n", "x") }],
    ["CYCLE", { op: "node.place", id: "g", parentId: "g", position: at }],
    ["CYCLE", { op: "node.place", id: "g", parentId: "h", position: at }],
    ["TYPE_MISMATCH", { op: "node.update", id: "a", patch: { collapsed: true } }],
    ["TYPE_MISMATCH", { op: "node.update", id: "g", patch: { type: "note" } }],
  ])("%s", (code, bad) => {
    const result = applyTx(doc, [{ op: "node.delete", id: "b", children: "cascade" }, { op: "node.add", node: leaf("b") }, { op: "edge.add", edge: edge("a", "b") }, bad]);
    expect(result).toMatchObject({ ok: false, code, opIndex: 3 });
  });

  test("LIMIT_EXCEEDED", () => {
    const ops = Array.from({ length: 5001 }, (_, i): Op => ({ op: "node.add", node: { ...leaf("b"), id: `m${i}` } }));
    expect(applyTx(workflow([]), ops)).toMatchObject({ ok: false, code: "LIMIT_EXCEEDED" });
  });
});

test("promote는 자식의 화면 위치를 유지하고 cascade는 자손과 연결된 엣지를 지운다", () => {
  const doc = workflow([group("g", null, false, 100, 50), leaf("a", "g", 10, 70), leaf("b")], [edge("a", "b")]);
  const promoted = applyTx(doc, [{ op: "node.delete", id: "g", children: "promote" }]);
  expect(promoted.ok && promoted.doc.nodes[0]).toMatchObject({ id: "a", parentId: null, position: { x: 110, y: 120 } });
  expect(promoted.ok && promoted.doc.edges).toHaveLength(1);
  const cascaded = applyTx(doc, [{ op: "node.delete", id: "g", children: "cascade" }]);
  expect(cascaded.ok && cascaded.doc.nodes.map((n: GraphNode) => n.id)).toEqual(["b"]);
  expect(cascaded.ok && cascaded.doc.edges).toEqual([]);
});

test("layout.apply는 사라졌거나 부모가 바뀐 노드를 건너뛴다", () => {
  const doc = workflow([group("g"), leaf("a", "g"), leaf("b")]);
  const position = { x: 9, y: 9 };
  const result = applyTx(doc, [{
    op: "layout.apply",
    entries: [{ id: "a", parentId: null, position }, { id: "b", parentId: null, position }, { id: "x", parentId: null, position }],
  }]);
  expect(result.ok && result.doc.nodes.map((n: GraphNode) => n.position.x)).toEqual([0, 0, 9]);
});
