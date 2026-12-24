import ElkModule from "elkjs";
import { expect, test } from "vitest";
import { applyTx, expandGroup, GROUP_PADDING, layoutGraph, Op, projectGraph, type Layouter, type Workflow } from "../src/index.ts";
import { edge, freeze, group, leaf, randomWorkflow, rng, workflow } from "./helpers.ts";

const elk: Layouter = new ElkModule.default();

function apply(doc: Workflow, ops: Op[]): Workflow {
  if (ops.length === 0) return doc;
  const result = applyTx(doc, ops.map((op) => Op.parse(op)));
  if (!result.ok) throw new Error(result.message);
  return result.doc;
}

/** 화면에 보이는 형제끼리의 겹침과 부모를 벗어난 자식 */
function problems(doc: Workflow, only?: (parentId: string | null) => boolean): string[] {
  const boxes = projectGraph(doc).nodes.map(({ node, displaySize }) => ({ id: node.id, parentId: node.parentId, ...node.position, ...displaySize }));
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const found: string[] = [];
  boxes.forEach((a, i) => {
    if (only && !only(a.parentId)) return;
    for (const b of boxes.slice(i + 1)) {
      if (a.parentId === b.parentId && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) {
        found.push(`${a.id}와 ${b.id} 겹침`);
      }
    }
    const p = a.parentId === null ? undefined : byId.get(a.parentId);
    if (p && (a.x < GROUP_PADDING.left - 1 || a.y < GROUP_PADDING.top - 1 || a.x + a.width > p.width || a.y + a.height > p.height)) {
      found.push(`${a.id}가 ${p.id}를 벗어남`);
    }
  });
  return found;
}
const geometry = (doc: Workflow, ids: string[]) =>
  doc.nodes.filter((n) => ids.includes(n.id)).map((n) => [n.id, n.position, n.size]);

test.each([1, 2, 3, 4])("노드 200개와 중첩 그룹 20개 정렬 (시드 %i)", async (seed) => {
  const doc = freeze(randomWorkflow(rng(seed), 200, 20, 260));
  const ops = await layoutGraph(elk, doc);
  expect(ops).toHaveLength(1);
  const after = apply(doc, ops);
  expect(problems(after)).toEqual([]);
  // 접혀서 보이지 않는 노드의 좌표는 그대로다
  const visible = new Set(projectGraph(doc).nodes.map((n) => n.node.id));
  const hidden = doc.nodes.filter((n) => !visible.has(n.id)).map((n) => n.id);
  expect(hidden.length).toBeGreaterThan(0);
  expect(geometry(after, hidden)).toEqual(geometry(doc, hidden));
}, 20_000);

test("그룹과 자기 자손 사이의 엣지, 자기 자신을 향한 엣지, 빈 그룹, 빈 문서", async () => {
  const doc = workflow([group("g"), leaf("a", "g"), leaf("b"), group("empty")], [edge("g", "a"), edge("a", "g"), edge("b", "b"), edge("a", "empty")]);
  const after = apply(doc, await layoutGraph(elk, doc));
  expect(problems(after)).toEqual([]);
  expect(after.nodes.find((n) => n.id === "empty")!.size).toEqual({ width: 360, height: 240 });
  expect(await layoutGraph(elk, workflow([]))).toEqual([]);
});

test("방향을 지정하면 그 방향으로 배치한다", async () => {
  const doc = workflow([leaf("a"), leaf("b")], [edge("a", "b")]);
  const at = async (direction: "RIGHT" | "DOWN") => apply(doc, await layoutGraph(elk, doc, { direction })).nodes.map((n) => n.position);
  const [r1, r2] = await at("RIGHT");
  const [d1, d2] = await at("DOWN");
  expect(r2!.x).toBeGreaterThan(r1!.x);
  expect(d2!.y).toBeGreaterThan(d1!.y);
});

test("그룹 내부만 정렬하면 그룹의 자리는 고정되고 커진 만큼 형제가 밀린다", async () => {
  const children = [0, 1, 2, 3].map((i) => leaf(`c${i}`, "g"));
  const doc = workflow([group("g", null, false, 100, 100), ...children, leaf("s", null, 500, 150)], [edge("c0", "c1"), edge("c1", "c2"), edge("c2", "c3")]);
  const after = apply(doc, await layoutGraph(elk, doc, { groupId: "g" }));
  expect(problems(after)).toEqual([]);
  expect(after.nodes[0]!.position).toEqual({ x: 100, y: 100 });
  const collapsed = apply(doc, [{ op: "node.update", id: "g", patch: { collapsed: true } }]);
  const inner = apply(collapsed, await layoutGraph(elk, collapsed, { groupId: "g" }));
  expect(inner.nodes.at(-1)!.position).toEqual({ x: 500, y: 150 });
  await expect(layoutGraph(elk, doc, { groupId: "s" })).rejects.toThrow();
});

test("접힌 그룹의 내부를 정렬해도 화면에서 커지지 않으므로 바깥은 움직이지 않는다", async () => {
  const doc = workflow([group("g", null, true, 0, 0), leaf("a", "g"), leaf("b", "g"), leaf("s", null, 100, 20)]);
  const after = apply(doc, await layoutGraph(elk, doc, { groupId: "g" }));
  expect(geometry(after, ["a", "b"])).not.toEqual(geometry(doc, ["a", "b"]));
  expect(geometry(after, ["s"])).toEqual(geometry(doc, ["s"]));

  // 접힌 조상도 마찬가지다
  const nested = workflow([group("outer", null, true, 0, 0), group("g", "outer", false, 24, 64), ...[0, 1, 2].map((i) => leaf(`c${i}`, "g")), leaf("s", null, 100, 20)], [edge("c0", "c1"), edge("c1", "c2")]);
  const inner = apply(nested, await layoutGraph(elk, nested, { groupId: "g" }));
  expect(inner.nodes[0]!.size.width).toBeGreaterThan(nested.nodes[0]!.size.width);
  expect(geometry(inner, ["s"])).toEqual(geometry(nested, ["s"]));
});

test("펼칠 자리가 비어 있으면 접힘 상태만 바뀐다", async () => {
  const doc = workflow([group("g", null, true), leaf("a", "g", 30, 70), leaf("b", null, 900, 0)]);
  expect(expandGroup(doc, "g")).toEqual([{ op: "node.update", id: "g", patch: { collapsed: false } }]);
  expect(expandGroup(apply(doc, expandGroup(doc, "g")), "g")).toEqual([]);
});

test("펼칠 때 겹치는 형제를 밀어낸다: 내부 배치와 그룹 좌상단 유지, Undo 한 번으로 복원", async () => {
  for (let seed = 0; seed < 60; seed++) {
    const r = rng(seed);
    const siblings: ReturnType<typeof leaf>[] = [];
    // 접힌 상태에서는 서로 겹치지 않는 배치를 만든다
    const free = (x: number, y: number) =>
      !(x < 424 + 220 && x + 200 > 376 && y < 324 + 64 && y + 72 > 276) &&
      siblings.every((s) => Math.abs(s.position.x - x) > 224 || Math.abs(s.position.y - y) > 96);
    for (let i = 0; i < 400 && siblings.length < 12; i++) {
      const [x, y] = [r.int(1400), r.int(900)];
      if (free(x, y)) siblings.push(leaf(`s${siblings.length}`, null, x, y));
    }
    const doc = freeze(workflow([group("g", null, true, 400, 300), leaf("a", "g", 30, 70), leaf("b", "g", 400, 300), ...siblings]));
    expect(problems(doc)).toEqual([]);
    const result = applyTx(doc, expandGroup(doc, "g"));
    if (!result.ok) throw new Error(result.message);
    expect(problems(result.doc), `seed ${seed}`).toEqual([]);
    expect(result.doc.nodes[0]!.position).toEqual({ x: 400, y: 300 });
    expect(geometry(result.doc, ["a", "b"])).toEqual(geometry(doc, ["a", "b"]));
    const undone = applyTx(result.doc, result.inverse);
    expect(undone.ok && undone.doc).toEqual(doc);
  }
});

test("중첩 그룹을 펼치면 바깥 그룹이 커지고 바깥 형제까지 밀린다", async () => {
  const doc = workflow([
    group("outer", null, false, 0, 0),
    group("inner", "outer", true, 24, 64),
    leaf("x", "inner", 30, 70),
    leaf("near", "outer", 24, 150),
    group("neighbor", null, false, 380, 0),
    leaf("deep", "neighbor", 30, 70),
  ]);
  const after = apply(doc, expandGroup(doc, "inner"));
  expect(problems(after)).toEqual([]);
  expect(after.nodes[0]!.position).toEqual({ x: 0, y: 0 });
  expect(geometry(after, ["x", "deep"])).toEqual(geometry(doc, ["x", "deep"]));
});

test("그룹 안에서도 라벨과 꺾인 선이 들어갈 만큼 층 사이를 띄운다", async () => {
  const doc = workflow([group("g"), leaf("a", "g"), leaf("b", "g")], [edge("a", "b")]);
  const [a, b] = apply(doc, await layoutGraph(elk, doc)).nodes.slice(1);
  expect(b!.position.x - (a!.position.x + a!.size.width)).toBeGreaterThanOrEqual(80);
});

test("중첩 그룹을 어떤 순서로 모두 펼쳐도 겹치지 않고, 이웃은 오른쪽과 아래로만 밀린다", async () => {
  for (let seed = 0; seed < 40; seed++) {
    const r = rng(seed);
    const cell = (i: number) => [24 + (i % 4) * 244, 64 + Math.floor(i / 4) * 96] as const;
    const nodes = Array.from({ length: 10 }, (_, i) => [
      group(`g${i}`, null, true, ...cell(i)),
      ...Array.from({ length: 8 }, (_, j) => (j % 3 === 0
        ? [group(`g${i}-${j}`, `g${i}`, true, ...cell(j)), leaf(`a${i}-${j}`, `g${i}-${j}`, 24, 64), leaf(`b${i}-${j}`, `g${i}-${j}`, 24 + r.int(600), 160)]
        : [leaf(`n${i}-${j}`, `g${i}`, ...cell(j))])).flat(),
    ]).flat();
    let doc = workflow(nodes);
    const waiting = nodes.filter((n) => n.type === "group").map((n) => n.id);
    while (waiting.length > 0) {
      const id = waiting.splice(r.int(waiting.length), 1)[0]!;
      const after = apply(doc, expandGroup(doc, id));
      expect(problems(after), `seed ${seed}, ${id}`).toEqual([]);
      after.nodes.forEach((n, i) => {
        expect(n.position.x, `seed ${seed}, ${id} → ${n.id}`).toBeGreaterThanOrEqual(doc.nodes[i]!.position.x);
        expect(n.position.y, `seed ${seed}, ${id} → ${n.id}`).toBeGreaterThanOrEqual(doc.nodes[i]!.position.y);
      });
      doc = after;
    }
  }
}, 30_000);
