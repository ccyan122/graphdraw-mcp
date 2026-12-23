import { expect, test } from "vitest";
import { traceGraph, type GraphEdge, type TracedNode, type Workflow } from "../src/index.ts";
import { edge, group, leaf, workflow } from "./helpers.ts";

const names = (list: TracedNode[]) => list.map((n) => `${n.id}:${n.step}`);
const line = (source: string, target: string, extra: Partial<GraphEdge>) => ({ ...edge(source, target), ...extra });

test("방향마다 단계까지만 따라간다", () => {
  const doc = workflow(["a", "b", "c", "d", "e"].map((id) => leaf(id)), [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "e")]);
  const one = traceGraph(doc, "c", 1);
  expect([names(one.incoming), names(one.outgoing)]).toEqual([["b:1"], ["d:1"]]);
  expect([...one.edges].sort()).toEqual(["b-c", "c-d"]);
  expect(names(traceGraph(doc, "c", 2).incoming)).toEqual(["b:1", "a:2"]);
  expect(names(traceGraph(doc, "a", "all").outgoing)).toEqual(["b:1", "c:2", "d:3", "e:4"]);
});

test("순환해도 한 번만 방문하고 기준은 목록에 넣지 않는다", () => {
  const doc = workflow([leaf("a"), leaf("b")], [edge("a", "b"), edge("b", "a"), edge("a", "a")]);
  const trace = traceGraph(doc, "a", "all");
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["b:1"], ["b:1"]]);
  expect(trace.edges.size).toBe(3);
});

test("그룹은 안의 노드를 모두 기준으로 삼는다", () => {
  const doc = workflow([group("g", null, true), leaf("in1", "g"), leaf("in2", "g"), leaf("x"), leaf("y")],
    [edge("in1", "in2"), edge("x", "in1"), edge("in2", "y"), edge("x", "g", "to-group")]);
  const trace = traceGraph(doc, "g", 1);
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["x:1"], ["y:1"]]);
  expect([...trace.nodes].sort()).toEqual(["g", "in1", "in2", "x", "y"]);
  expect(trace.edges.has("in1-in2")).toBe(true);
});

test("가장 짧은 경로마다 점선이 있을 때만 추정이다", () => {
  const doc = workflow(["a", "b", "c", "d"].map((id) => leaf(id)), [line("a", "b", { line: "dotted" }), edge("a", "c"), edge("b", "d")]);
  const guessed = (d: Workflow) => traceGraph(d, "a", "all").outgoing.filter((n) => n.guessed).map((n) => n.id);
  expect(guessed(doc)).toEqual(["b", "d"]);
  expect(guessed({ ...doc, edges: [...doc.edges, edge("c", "d")] })).toEqual(["b"]);
});

test("양쪽 화살표는 양방향, 화살표 없음은 source에서 target으로 본다", () => {
  const doc = workflow([leaf("a"), leaf("b"), leaf("c")], [line("a", "b", { arrow: "both" }), line("a", "c", { arrow: "none" })]);
  const trace = traceGraph(doc, "a", 1);
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["b:1"], ["b:1", "c:1"]]);
});
