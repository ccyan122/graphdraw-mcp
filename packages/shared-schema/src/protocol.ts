import { z } from "zod";
import { Op } from "./ops.ts";
import { Id, Workflow } from "./schema.ts";

export const PROTOCOL = 2;
/** 대량 삭제의 역방향 tx도 담을 수 있는 크기 */
export const Ops = z.array(Op).min(1).max(20_000);
const Origin = z.strictObject({ kind: z.enum(["web", "mcp"]), clientId: Id });
const Revision = z.number().int().nonnegative();

export const ErrorCode = z.enum([
  "NOT_FOUND", "DUPLICATE_ID", "INVALID_PARENT", "CYCLE",
  "TYPE_MISMATCH", "LIMIT_EXCEEDED", "REVISION_CONFLICT", "INVALID_MESSAGE", "PERSIST_FAILED",
]);

/** docId는 탭의 파일이 다른 문서로 바뀌었는지 알아내는 데 쓴다 */
const Tab = z.strictObject({ tabId: Id, docId: Id, title: z.string(), opened: z.boolean() });
export const Tabs = z.strictObject({ active: Id, items: z.array(Tab) });

export const ClientMessage = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("hello"), protocol: z.literal(PROTOCOL), clientId: Id }),
  z.strictObject({ t: z.literal("tx"), tabId: Id, txId: Id, label: z.string().max(200), ops: Ops }),
  /** doc을 생략하면 빈 문서 */
  z.strictObject({ t: z.literal("tab.create"), doc: Workflow.optional() }),
  z.strictObject({ t: z.literal("tab.goto"), tabId: Id }),
  z.strictObject({ t: z.literal("tab.close"), tabId: Id }),
]);

export const ServerMessage = z.discriminatedUnion("t", [
  /** hello의 답. 활성 탭이 바뀌었을 때도 온다 */
  z.strictObject({ t: z.literal("welcome"), protocol: z.literal(PROTOCOL), tabId: Id, doc: Workflow, tabs: Tabs }),
  z.strictObject({ t: z.literal("tabs"), tabs: Tabs }),
  /** 탭을 만들거나 바꾸거나 닫지 못했다 */
  z.strictObject({ t: z.literal("failed"), message: z.string() }),
  z.strictObject({
    t: z.literal("applied"), tabId: Id, txId: Id, revision: Revision, updatedAt: z.iso.datetime(),
    origin: Origin, label: z.string().max(200), ops: Ops,
  }),
  z.strictObject({
    t: z.literal("rejected"), txId: Id, code: ErrorCode,
    message: z.string(), opIndex: z.number().int().nullable(),
  }),
]);
export type Tabs = z.infer<typeof Tabs>;
export type ErrorCode = z.infer<typeof ErrorCode>;
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ServerMessage = z.infer<typeof ServerMessage>;
