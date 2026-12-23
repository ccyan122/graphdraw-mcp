import { applyTx, expandGroup, projectGraph, Workflow, type Layouter } from "@graph-draw/shared-schema";
import ElkModule from "elkjs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, buildMap, MAX_MAP_NODES, type Analysis } from "../src/python.ts";

const elk: Layouter = new (ElkModule as unknown as { default: new () => Layouter }).default();
type Def = Analysis["defs"][number];
const def = (path: string, name: string, kind: Def["kind"] = "function", line = 1): Def => {
  const owner = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : null;
  return { id: `${path}::${name}`, kind, path, line, parent: owner && `${path}::${owner}` };
};
const build = (analysis: Partial<Analysis>) =>
  buildMap(elk, { files: 1, skipped: [], defs: [], calls: [], ambiguous: {}, ...analysis }, { root: "/repo", title: "지도" });
const labelled = (doc: Workflow, label: string) => doc.nodes.find((n) => n.label === label)!;
const parentLabel = (doc: Workflow, label: string) => doc.nodes.find((n) => n.id === labelled(doc, label).parentId)?.label;

const order = [def("pkg/a.py", "Order", "class", 10), def("pkg/a.py", "Order.save", "function", 12), def("pkg/a.py", "Plain", "class"), def("pkg/a.py", "run"), def("pkg/a.py", "<module>", "module")];

test("폴더, 파일, 클래스를 접힌 그룹으로 만든다", async () => {
  const doc = await build({ files: 7, defs: order });
  expect(Workflow.parse(doc)).toEqual(doc);
  expect(doc.title).toBe("지도");
  const groups = doc.nodes.filter((n) => n.type === "group");
  expect(groups.map((n) => n.label).sort()).toEqual(["Order", "a.py", "pkg"]);
  expect(groups.every((n) => n.type === "group" && n.collapsed)).toBe(true);
  expect(["a.py", "Order", "save", "run", "<module>"].map((name) => parentLabel(doc, name))).toEqual(["pkg", "a.py", "Order", "a.py", "a.py"]);
  expect(labelled(doc, "save")).toMatchObject({ type: "process", subtext: "pkg/a.py:12" });
  expect(labelled(doc, "Plain").type).toBe("process");
  expect(labelled(doc, "분석 정보")).toMatchObject({ type: "note", parentId: null, subtext: expect.stringMatching(/\/repo[^]*파일 7개[^]*추정 호출/) });
});

test("확정은 실선, 추정은 점선, 모호한 호출은 태그로 나타낸다", async () => {
  const doc = await build({
    defs: order,
    calls: [
      { source: "pkg/a.py::run", target: "pkg/a.py::Order.save", guessed: false },
      { source: "pkg/a.py::<module>", target: "pkg/a.py::Order.save", guessed: true },
    ],
    ambiguous: { "pkg/a.py::Order.save": 3 },
  });
  expect(doc.edges.map((e) => [e.source, e.target, e.line])).toEqual([
    [labelled(doc, "run").id, labelled(doc, "save").id, "solid"], [labelled(doc, "<module>").id, labelled(doc, "save").id, "dotted"],
  ]);
  expect(labelled(doc, "save").tags).toEqual(["모호한 호출 3"]);
});

test("자신을 담은 그룹으로 가는 호출은 그리지 않는다", async () => {
  const doc = await build({ defs: order, calls: [{ source: "pkg/a.py::Order.save", target: "pkg/a.py::Order", guessed: false }, { source: "pkg/a.py::run", target: "pkg/a.py::Order", guessed: false }] });
  expect(doc.edges.map((e) => e.source)).toEqual([labelled(doc, "run").id]);
});

test("긴 이름과 한글 이름도 고유한 ID가 된다", async () => {
  const long = "x".repeat(120);
  const doc = await build({ defs: [`${long}1`, `${long}2`, "저장", "읽기"].map((name) => def("가나.py", name)) });
  expect(Workflow.parse(doc).nodes).toHaveLength(6);
});

test("모든 그룹을 펼쳐도 형제가 겹치지 않는다", async () => {
  const defs = Array.from({ length: 6 }, (_, f) => Array.from({ length: 2 }, (_, c) => [
    def(`pkg/f${f}.py`, `C${c}`, "class"), ...Array.from({ length: 5 }, (_, m) => def(`pkg/f${f}.py`, `C${c}.m${m}`)),
  ])).flat(2);
  const methods = defs.filter((d) => d.kind === "function");
  let doc = await build({ defs, calls: methods.map((d, i) => ({ source: d.id, target: methods[(i * 7 + 3) % methods.length]!.id, guessed: false })) });
  for (let group; (group = projectGraph(doc).nodes.find((n) => n.summary)); ) {
    const result = applyTx(doc, await expandGroup(elk, doc, group.node.id));
    if (!result.ok) throw new Error(result.message);
    doc = result.doc;
  }
  const boxes = projectGraph(doc).nodes.map(({ node, displaySize }) => ({ parent: node.parentId, ...node.position, ...displaySize }));
  const overlapping = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) =>
    a.parent === b.parent && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height));
  expect([boxes.length, overlapping]).toEqual([1 + 1 + 6 + 12 + 60, []]);
});

test("상한을 넘으면 노드가 많은 하위 폴더를 안내한다", async () => {
  const defs = ["big", "mid", "low"].flatMap((folder, i) => Array.from({ length: MAX_MAP_NODES / (i + 1) }, (_, n) => def(`src/${folder}/a.py`, `f${n}`)));
  await expect(build({ defs })).rejects.toMatchObject({ code: "LIMIT_EXCEEDED", message: expect.stringMatching(/src\/big.*src\/mid.*src\/low/) });
});

test("한글과 공백이 든 폴더를 분석한다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "python-"));
  try {
    const root = join(dir, "한글 폴더");
    await mkdir(root);
    await writeFile(join(root, "모듈.py"), "def 저장(): pass\n");
    expect((await analyze(root)).defs.map((d) => d.id)).toEqual(["모듈.py::저장"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
