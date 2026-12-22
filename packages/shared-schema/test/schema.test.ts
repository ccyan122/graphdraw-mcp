import { expect, test } from "vitest";
import { ClientMessage, Op, Workflow } from "../src/index.ts";
import { edge, group, leaf, workflow } from "./helpers.ts";

const base = workflow([]);
test.each([
  ["순환 포함", [group("a", "b"), group("b", "a")], []],
  ["자기 자신을 포함", [group("a", "a")], []],
  ["노드 ID 중복", [leaf("a"), leaf("a")], []],
  ["노드와 엣지의 ID 중복", [leaf("a")], [edge("a", "a", "a")]],
  ["없는 부모", [leaf("a", "x")], []],
  ["그룹이 아닌 부모", [leaf("a"), leaf("b", "a")], []],
  ["없는 끝점", [leaf("a")], [edge("a", "x")]],
])("거부: %s", (_, nodes, edges) => {
  expect(Workflow.safeParse({ ...base, nodes, edges }).success).toBe(false);
});

test("JSON 왕복 후에도 같은 문서다", () => {
  const doc = workflow([leaf("a", "g"), group("g")], [edge("a", "g")]);
  expect(Workflow.parse(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
});

test("patch에 지정하지 않은 필드가 채워지지 않는다", () => {
  const op = { op: "node.update", id: "a", patch: { label: "x" } };
  expect(Op.parse(op)).toEqual(op);
});

test("알 수 없는 필드와 빈 tx를 거부한다", () => {
  expect(Op.safeParse({ op: "node.update", id: "a", patch: { position: { x: 0, y: 0 } } }).success).toBe(false);
  expect(ClientMessage.safeParse({ t: "tx", txId: "t", label: "", ops: [] }).success).toBe(false);
});
