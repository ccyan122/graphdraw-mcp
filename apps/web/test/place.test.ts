import { applyTx, createEdge, createNode, projectGraph, createWorkflow, type GraphNode } from "@graph-draw/shared-schema";
import { expect, test } from "vitest";
import { absolutePosition, placeOps } from "../src/canvas/place.ts";
import { anchor, facingSides, route, type Box } from "../src/canvas/route.ts";
import { fit } from "../src/canvas/fit.ts";

const node = (id: string, type: GraphNode["type"], x: number, y: number, parentId: string | null = null, extra = {}) =>
  createNode({ id, type, position: { x, y }, parentId, ...extra });

function drop(nodes: GraphNode[], ...moves: [string, number, number][]) {
  const doc = createWorkflow({ nodes });
  const ops = placeOps(doc, moves.map(([id, x, y]) => ({ id, position: { x, y } })));
  const result = applyTx(doc, ops);
  if (!result.ok) throw new Error(result.message);
  const state = new Map(result.doc.nodes.map((n) => [n.id, n]));
  return { ops, get: (id: string) => state.get(id)!, at: (id: string) => absolutePosition(state, id) };
}

test("가장 안쪽 그룹에 들어가고 화면상 위치는 그대로다", () => {
  const nodes = [
    node("outer", "group", 100, 100, null, { size: { width: 900, height: 700 } }),
    node("inner", "group", 100, 100, "outer", { size: { width: 500, height: 400 } }),
    node("a", "process", 2000, 0),
  ];
  const r = drop(nodes, ["a", 300, 350]);
  expect(r.get("a")).toMatchObject({ parentId: "inner", position: { x: 100, y: 150 } });
  expect(r.at("a")).toEqual({ x: 300, y: 350 });
  expect(r.ops).toHaveLength(1);
});

test("밖으로 꺼내면 최상위가 되고, 접힌 그룹에는 들어가지 않는다", () => {
  const nodes = [node("g", "group", 0, 0), node("a", "process", 30, 70, "g"), node("c", "group", 1000, 0, null, { collapsed: true })];
  expect(drop(nodes, ["a", 1010, 0]).get("a")).toMatchObject({ parentId: null, position: { x: 1010, y: 0 } });
});

test("경계를 넘게 놓으면 조상 그룹이 차례로 커지고, 헤더를 침범하면 안으로 밀린다", () => {
  const nodes = [node("o", "group", 0, 0), node("g", "group", 24, 64, "o", { size: { width: 312, height: 150 } }), node("a", "process", 900, 900)];
  const r = drop(nodes, ["a", 24 + 180, 64 + 100]);
  expect(r.get("a").position).toEqual({ x: 180, y: 100 });
  expect(r.get("g").size).toEqual({ width: 180 + 200 + 24, height: 100 + 72 + 24 });
  expect(r.get("o").size).toEqual({ width: 24 + 404 + 24, height: 64 + 196 + 24 });
  expect(drop(nodes, ["a", 30, 70]).get("a").position).toEqual({ x: 24, y: 64 });
});

test("그룹과 자식을 함께 끌면 자식은 그룹을 따라가고, 그룹은 자기 자손 안으로 들어가지 않는다", () => {
  const nodes = [node("g", "group", 0, 0), node("h", "group", 24, 64, "g"), node("a", "process", 24, 64, "h")];
  const r = drop(nodes, ["g", 500, 500], ["a", 24, 64]);
  expect(r.ops).toEqual([{ op: "node.place", id: "g", parentId: null, position: { x: 500, y: 500 } }]);
});

test("움직이지 않았으면 Op을 만들지 않는다", () => {
  expect(drop([node("a", "process", 5, 5)], ["a", 5, 5]).ops).toEqual([]);
});

test("엣지는 마주 보는 면의 실제 외곽선에 붙는다", () => {
  const box = (x: number, y: number, shape: Box["shape"] = "process"): Box => ({ x, y, width: 200, height: 100, shape });
  expect(facingSides(box(0, 0), box(400, 50))).toEqual(["right", "left"]);
  expect(facingSides(box(0, 0), box(50, -300))).toEqual(["top", "bottom"]);
  expect(anchor(box(0, 0, "decision"), "left", 25)).toEqual({ x: 50, y: 75 }); // 마름모 변의 중점
  expect(anchor(box(0, 0), "bottom", 9999)).toEqual({ x: 170, y: 100 });
});

test("좁은 노드는 태그와 설명보다 라벨을 먼저 보여 준다", () => {
  const text = { type: "process" as const, label: "a", subtext: "b", tags: ["one", "two", "three", "four", "five", "six"] };
  expect(fit(text, { width: 200, height: 40 })).toEqual({ labelLines: 1, subtextLines: 0, tags: 0 });
  const roomy = fit(text, { width: 200, height: 90 });
  expect(roomy.subtextLines).toBeGreaterThan(0);
  expect(roomy.tags).toBeGreaterThan(0);
  expect(roomy.tags).toBeLessThan(6);
});

test("엣지는 사이에 낀 노드를 돌아가고, 살짝 어긋난 두 노드는 곧게 잇는다", () => {
  const between = { id: "m", x: 300, y: 0, width: 200, height: 100 };
  const edge = projectGraph(createWorkflow({
    nodes: [node("s", "process", 0, 0), node("t", "process", 600, 0)],
    edges: [createEdge({ source: "s", target: "t" })],
  })).edges[0]!;
  const box = (x: number, y = 0): Box => ({ x, y, width: 200, height: 100, shape: "process" });
  const ys = (path: string) => [...path.matchAll(/[ ,](-?[\d.]+)(?=[A-Z ]|$)/g)].map((m) => Number(m[1]));
  const straight = route(box(0), box(600), edge);
  expect(new Set(ys(straight.path))).toEqual(new Set([50]));
  const detour = route(box(0), box(600), edge, "middle", [between]);
  expect(Math.max(...ys(detour.path)) > 100 || Math.min(...ys(detour.path)) < 0).toBe(true);
  expect(route(box(0), box(600, 20), edge).path).not.toMatch(/Q/);
});

test("기본 크기의 노드에 라벨, 설명, 태그가 모두 보인다", () => {
  for (const type of ["process", "database", "service", "note"] as const) {
    const n = node("n", type, 0, 0, null, { label: "라벨", subtext: "설명", tags: ["tag"] });
    if (n.type === "group") throw new Error();
    expect(fit(n, n.size), type).toMatchObject({ tags: 1 });
    expect(fit(n, n.size).subtextLines, type).toBeGreaterThan(0);
  }
});
