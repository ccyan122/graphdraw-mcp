import { expect, test } from "vitest";
import { applyTx, projectGraph } from "../src/index.ts";
import { edge, freeze, group, leaf, randomWorkflow, rng, workflow } from "./helpers.ts";

const example = (outer: boolean, api: boolean) =>
  projectGraph(workflow(
    [group("outer", null, outer), group("api", "outer", api), leaf("auth", "api"), leaf("orders", "api"), leaf("web"), leaf("db")],
    [edge("web", "auth"), edge("web", "orders"), edge("auth", "orders"), edge("orders", "db")],
  ));
const shape = (p: ReturnType<typeof projectGraph>) => p.edges.map((e) => [e.id, e.source, e.target, e.members.length]);

test("ARCHITECTURE §4.2 표", () => {
  expect(shape(example(false, false))).toEqual([
    ["web-auth", "web", "auth", 1], ["web-orders", "web", "orders", 1],
    ["auth-orders", "auth", "orders", 1], ["orders-db", "orders", "db", 1],
  ]);
  const collapsed = example(false, true);
  expect(shape(collapsed)).toEqual([["bundle:web:api", "web", "api", 2], ["orders-db", "api", "db", 1]]);
  expect(collapsed.nodes.find((n) => n.node.id === "api")?.summary).toEqual({ hiddenNodes: 2, hiddenEdges: 1 });
  expect(shape(example(true, true))).toEqual([["bundle:web:outer", "web", "outer", 2], ["orders-db", "outer", "db", 1]]);
});

test("같은 두 노드 사이의 엣지는 방향이 달라도 서로 다른 순번을 받는다", () => {
  const { edges } = projectGraph(workflow([group("g", null, true), leaf("a", "g"), leaf("b")], [edge("a", "b"), edge("b", "a"), edge("g", "b")]));
  expect(edges.map((e) => e.lane)).toEqual([{ index: 0, count: 3 }, { index: 1, count: 3 }, { index: 2, count: 3 }]);
});

test("무작위 그래프 500개: 끝점이 모두 보이고, 노드와 엣지가 빠짐없이 한 번씩 집계된다", () => {
  for (let seed = 0; seed < 500; seed++) {
    const doc = freeze(randomWorkflow(rng(seed), 20, 8, 30));
    const { nodes, edges } = projectGraph(doc);
    const visible = new Set(nodes.map((n) => n.node.id));
    expect(edges.every((e) => visible.has(e.source) && visible.has(e.target))).toBe(true);
    expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
    const hidden = (key: "hiddenNodes" | "hiddenEdges") => nodes.reduce((n, x) => n + (x.summary?.[key] ?? 0), 0);
    expect(edges.reduce((n, e) => n + e.members.length, 0) + hidden("hiddenEdges")).toBe(doc.edges.length);
    expect(nodes.length + hidden("hiddenNodes")).toBe(doc.nodes.length);
  }
});

test("중첩 3단계를 임의 순서로 접고 펼쳐도 원래 문서와 화면으로 돌아온다", () => {
  const ids = ["g1", "g2", "g3"];
  const doc = freeze(workflow(
    [group("g1"), group("g2", "g1", false, 30, 70), group("g3", "g2", false, 30, 70), leaf("a", "g3", 5, 70), leaf("b", "g2", 9, 80), leaf("c")],
    [edge("a", "b"), edge("a", "c"), edge("c", "b"), edge("g3", "c")],
  ));
  for (let seed = 0; seed < 200; seed++) {
    const r = rng(seed);
    let current = doc;
    const set = (id: string, collapsed: boolean) => {
      const result = applyTx(current, [{ op: "node.update", id, patch: { collapsed } }]);
      if (!result.ok) throw new Error(result.message);
      current = result.doc;
      expect(current.edges).toEqual(doc.edges);
      expect(current.nodes.map((n) => [n.position, n.size])).toEqual(doc.nodes.map((n) => [n.position, n.size]));
    };
    for (let i = 0; i < 10; i++) set(r.pick(ids), r.next() < 0.5);
    for (const id of ids) set(id, false);
    expect(current).toEqual(doc);
    expect(projectGraph(current)).toEqual(projectGraph(doc));
  }
});
