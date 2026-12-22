import { z } from "zod";
import { Op } from "./ops.ts";
import { Id, Workflow } from "./schema.ts";

export const PROTOCOL = 1;
/** 대량 삭제의 역방향 tx도 담을 수 있는 크기 */
export const Ops = z.array(Op).min(1).max(20_000);
const Origin = z.strictObject({ kind: z.enum(["web", "mcp"]), clientId: Id });
const Revision = z.number().int().nonnegative();

export const ErrorCode = z.enum([
  "NOT_FOUND", "DUPLICATE_ID", "INVALID_PARENT", "CYCLE",
  "TYPE_MISMATCH", "LIMIT_EXCEEDED", "REVISION_CONFLICT", "INVALID_MESSAGE", "PERSIST_FAILED",
]);

export const ClientMessage = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("hello"), protocol: z.literal(PROTOCOL), clientId: Id }),
  z.strictObject({ t: z.literal("tx"), txId: Id, label: z.string().max(200), ops: Ops }),
]);

export const ServerMessage = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("welcome"), protocol: z.literal(PROTOCOL), doc: Workflow }),
  z.strictObject({
    t: z.literal("applied"), txId: Id, revision: Revision, updatedAt: z.iso.datetime(),
    origin: Origin, label: z.string().max(200), ops: Ops,
  }),
  z.strictObject({
    t: z.literal("rejected"), txId: Id, code: ErrorCode,
    message: z.string(), opIndex: z.number().int().nullable(),
  }),
]);
export type ErrorCode = z.infer<typeof ErrorCode>;
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ServerMessage = z.infer<typeof ServerMessage>;
