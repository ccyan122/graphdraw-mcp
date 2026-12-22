import {
  GraphEdge, GraphNode, Workflow,
  type Size,
} from "./schema.ts";

// 브라우저와 Node 모두 제공한다. DOM/Node 타입에 의존하지 않도록 필요한 부분만 선언
declare const crypto: { randomUUID(): string };

export const newId = (): string => crypto.randomUUID();

export const DEFAULT_SIZE: Record<GraphNode["type"], Size> = {
  process: { width: 200, height: 72 },
  decision: { width: 180, height: 120 },
  database: { width: 180, height: 96 },
  service: { width: 208, height: 80 },
  note: { width: 200, height: 96 },
  group: { width: 360, height: 240 },
};

type NodeInput = Partial<Omit<GraphNode, "type">> & { type: GraphNode["type"]; collapsed?: boolean };
type EdgeInput = Partial<GraphEdge> & Pick<GraphEdge, "source" | "target">;

export function createNode(input: NodeInput): GraphNode {
  return GraphNode.parse({
    id: newId(),
    label: "",
    subtext: "",
    tags: [],
    category: "neutral",
    parentId: null,
    position: { x: 0, y: 0 },
    size: DEFAULT_SIZE[input.type],
    ...(input.type === "group" ? { collapsed: false } : {}),
    ...input,
  });
}

export function createEdge(input: EdgeInput): GraphEdge {
  return GraphEdge.parse({
    id: newId(),
    label: "",
    subtext: "",
    tags: [],
    sourceSide: null,
    targetSide: null,
    line: "solid",
    arrow: "end",
    ...input,
  });
}

export function createWorkflow(input: Partial<Workflow> = {}): Workflow {
  return Workflow.parse({
    schemaVersion: 1,
    id: newId(),
    title: "Untitled",
    direction: "RIGHT",
    revision: 0,
    updatedAt: new Date().toISOString(),
    nodes: [],
    edges: [],
    ...input,
  });
}
