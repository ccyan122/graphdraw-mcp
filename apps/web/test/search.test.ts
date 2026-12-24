import { createNode } from "@graph-draw/shared-schema";
import { expect, test } from "vitest";
import { searchNodes } from "../src/canvas/search.ts";

test("라벨, 설명, 태그에서 모든 단어를 찾고 라벨이 맞는 노드를 먼저 보여 준다", () => {
  const nodes = [
    createNode({ id: "tag", type: "note", label: "x", tags: ["Save"] }),
    createNode({ id: "mid", type: "process", label: "autosave", subtext: "store.py:1" }),
    createNode({ id: "start", type: "process", label: "save", subtext: "hub.py:9" }),
    createNode({ id: "none", type: "process", label: "load" }),
  ];
  const ids = (query: string) => searchNodes(nodes, query).map((n) => n.id);
  expect(ids(" SAVE ")).toEqual(["start", "mid", "tag"]);
  expect(ids("hub save")).toEqual(["start"]);
  expect(ids("")).toHaveLength(4);
  expect(ids("없음")).toEqual([]);
});
