import { createEdge, createNode, createWorkflow, projectGraph, traceGraph } from "@graph-draw/shared-schema";
import { expect, test } from "vitest";
import { litIds } from "../src/canvas/lit.ts";

const doc = createWorkflow({
  nodes: [
    createNode({ id: "outer", type: "group" }), createNode({ id: "g", type: "group", parentId: "outer", collapsed: true }),
    createNode({ id: "a", type: "process", parentId: "g" }), createNode({ id: "a2", type: "process", parentId: "g" }),
    createNode({ id: "b", type: "process" }), createNode({ id: "c", type: "process" }),
  ],
  edges: [createEdge({ id: "e1", source: "a", target: "b" }), createEdge({ id: "e2", source: "a2", target: "b" }), createEdge({ id: "e3", source: "c", target: "a2" })],
});

test("접힌 그룹, 담고 있는 그룹, 묶인 선을 강조한다", () => {
  const { edges } = projectGraph(doc);
  const only = { ...doc, edges: doc.edges.filter((e) => e.id !== "e2") };
  const lit = litIds(doc.nodes, edges, traceGraph(only, "b", 1));
  expect([...lit].filter((id) => ["outer", "g", "b", "c"].includes(id)).sort()).toEqual(["b", "g", "outer"]);
  expect(lit.has("bundle:g:b")).toBe(true);
  expect(lit.has("e3")).toBe(false);
});
