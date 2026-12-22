import { z } from "zod";
import { Category, GraphEdge, GraphNode, Id, LeafType, Point, Size, Workflow } from "./schema.ts";

const NodePatch = z.strictObject({
  label: GraphEdge.shape.label,
  subtext: GraphEdge.shape.subtext,
  tags: GraphEdge.shape.tags,
  category: Category,
  size: Size,
  /** 일반 노드끼리만 변경 가능. 그룹과 일반 노드 사이의 변환은 거부 */
  type: LeafType,
  /** 그룹 전용 */
  collapsed: z.boolean(),
}).partial();

const EdgePatch = GraphEdge.omit({ id: true }).partial();

export const Op = z.discriminatedUnion("op", [
  /** index는 삭제를 되돌릴 때 겹침 순서를 복원하기 위한 값 */
  z.strictObject({ op: z.literal("node.add"), node: GraphNode, index: z.number().int().nonnegative().optional() }),
  z.strictObject({ op: z.literal("node.update"), id: Id, patch: NodePatch }),
  /** 상대 좌표는 부모 없이는 의미가 없으므로 부모와 좌표를 항상 함께 지정 */
  z.strictObject({ op: z.literal("node.place"), id: Id, parentId: Id.nullable(), position: Point }),
  /** promote: 자식을 한 단계 위로 올림. cascade: 자손까지 삭제. 연결된 엣지는 함께 삭제 */
  z.strictObject({ op: z.literal("node.delete"), id: Id, children: z.enum(["promote", "cascade"]) }),
  z.strictObject({ op: z.literal("edge.add"), edge: GraphEdge, index: z.number().int().nonnegative().optional() }),
  z.strictObject({ op: z.literal("edge.update"), id: Id, patch: EdgePatch }),
  z.strictObject({ op: z.literal("edge.delete"), id: Id }),
  /** 계산 도중 삭제되거나 부모가 바뀐 노드의 항목은 오류 없이 건너뜀 */
  z.strictObject({
    op: z.literal("layout.apply"),
    entries: z.array(z.strictObject({
      id: Id, parentId: Id.nullable(), position: Point, size: Size.optional(),
    })).max(5_000),
  }),
  z.strictObject({
    op: z.literal("doc.update"),
    patch: z.strictObject({
      title: z.string().min(1).max(200),
      direction: z.enum(["RIGHT", "DOWN"]),
    }).partial(),
  }),
  /** 파일 열기 */
  z.strictObject({ op: z.literal("doc.replace"), doc: Workflow }),
]);
export type Op = z.infer<typeof Op>;
