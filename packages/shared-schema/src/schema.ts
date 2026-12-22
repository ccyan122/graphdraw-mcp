import { z } from "zod";

export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const Point = z.strictObject({ x: z.number(), y: z.number() });
export const Size = z.strictObject({
  width: z.number().min(40).max(1_000_000),
  height: z.number().min(24).max(1_000_000),
});

/** 의미 분류. 색상은 오직 이 값으로 결정된다. */
export const Category = z.enum([
  "neutral", "frontend", "backend", "data",
  "infra", "security", "messaging", "external",
]);
export const Side = z.enum(["top", "right", "bottom", "left"]);

/** 노드와 엣지가 공유하는, 더블클릭으로 편집하는 텍스트 */
const text = {
  label: z.string().max(500),
  subtext: z.string().max(2_000),
  tags: z.array(z.string().min(1).max(40)).max(20),
};

const nodeBase = {
  id: Id,
  ...text,
  category: Category,
  /** 소속 그룹. 최상위면 null */
  parentId: Id.nullable(),
  /** 부모 그룹의 좌상단 기준 상대 좌표. 최상위면 캔버스 좌표 */
  position: Point,
  /** 그룹은 "펼친 상태"의 크기. 접어도 이 값은 바뀌지 않는다 */
  size: Size,
};

export const LeafType = z.enum(["process", "decision", "database", "service", "note"]);

export const LeafNode = z.strictObject({ type: LeafType, ...nodeBase });
export const GroupNode = z.strictObject({
  type: z.literal("group"),
  ...nodeBase,
  collapsed: z.boolean(),
});
export const GraphNode = z.discriminatedUnion("type", [LeafNode, GroupNode]);

export const GraphEdge = z.strictObject({
  id: Id,
  ...text,
  /** 사용자가 연결한 실제 끝점. 접기/펼치기로는 절대 바뀌지 않는다 */
  source: Id,
  target: Id,
  /** 고정한 연결 면. null이면 위치에 따라 자동 선택 */
  sourceSide: Side.nullable(),
  targetSide: Side.nullable(),
  line: z.enum(["solid", "dashed", "dotted"]),
  arrow: z.enum(["none", "end", "both"]),
});

export const MAX_NODES = 5_000;
export const MAX_EDGES = 10_000;

const WorkflowShape = z.strictObject({
  schemaVersion: z.literal(1),
  id: Id,
  title: z.string().min(1).max(200),
  /** 자동 정렬 방향 */
  direction: z.enum(["RIGHT", "DOWN"]),
  /** tx가 적용될 때마다 1씩 증가 */
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
  /** 배열 순서가 곧 겹침 순서다 */
  nodes: z.array(GraphNode).max(MAX_NODES),
  edges: z.array(GraphEdge).max(MAX_EDGES),
});

export const Workflow = WorkflowShape.superRefine((doc, ctx) => {
  const fail = (message: string, path: (string | number)[]) =>
    ctx.addIssue({ code: "custom", message, path });

  const nodes = new Map(doc.nodes.map((n) => [n.id, n]));
  const ids = new Set<string>();
  for (const [key, items] of [["nodes", doc.nodes], ["edges", doc.edges]] as const) {
    items.forEach((item, i) => {
      if (ids.has(item.id)) fail(`중복 ID: ${item.id}`, [key, i, "id"]);
      ids.add(item.id);
    });
  }
  doc.nodes.forEach((node, i) => {
    if (node.parentId !== null && nodes.get(node.parentId)?.type !== "group") {
      fail(`부모가 그룹이 아님: ${node.parentId}`, ["nodes", i, "parentId"]);
    }
    const seen = new Set([node.id]);
    for (let p = node.parentId; p !== null; p = nodes.get(p)?.parentId ?? null) {
      if (seen.has(p)) {
        fail(`순환 포함 관계: ${node.id}`, ["nodes", i, "parentId"]);
        break;
      }
      seen.add(p);
    }
  });
  doc.edges.forEach((edge, i) => {
    for (const end of ["source", "target"] as const) {
      if (!nodes.has(edge[end])) fail(`없는 노드: ${edge[end]}`, ["edges", i, end]);
    }
  });
});

export type GraphNode = z.infer<typeof GraphNode>;
export type GroupNode = z.infer<typeof GroupNode>;
export type GraphEdge = z.infer<typeof GraphEdge>;
export type Workflow = z.infer<typeof Workflow>;
export type Side = z.infer<typeof Side>;
export type Size = z.infer<typeof Size>;

/** 접힌 그룹의 표시 크기. 레이아웃과 렌더링이 함께 사용한다 */
export const COLLAPSED_SIZE: Size = { width: 220, height: 64 };
