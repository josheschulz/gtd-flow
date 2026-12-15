import { z, ZodRawShape } from "zod";
import { ApiContext } from "./context";
import { resolveProject } from "./query";
import { isoDate } from "./schemas";
import type { WriteContext } from "./writeContext";
import type { TaskDto } from "./dto";

// The shape of one API operation, shared by the read table (operations.ts) and
// the write operations (writeOps.ts).

export interface ApiCandidate {
  name: string;
  path?: string;
  id?: string; // set when the candidate is a task
}

export interface ApiError {
  code: 400 | 404 | 409;
  message: string;
  candidates?: ApiCandidate[];
  current?: string | null; // write conflicts: the text now at the line that was addressed
  created?: TaskDto | null; // a move that reached the target note but not the source
}

export type OpResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

interface OperationBase<I extends ZodRawShape, O extends ZodRawShape> {
  name: string; // MCP tool name
  route: string; // REST path
  title: string;
  description: string;
  input: I;
  output: O;
}

type Args<I extends ZodRawShape> = z.infer<z.ZodObject<I>>;

export interface ReadOperation<I extends ZodRawShape = ZodRawShape, O extends ZodRawShape = ZodRawShape> extends OperationBase<I, O> {
  kind: "read";
  method: "GET";
  run(ctx: ApiContext, args: Args<I>): OpResult<Args<O>>;
}

export interface WriteOperation<I extends ZodRawShape = ZodRawShape, O extends ZodRawShape = ZodRawShape> extends OperationBase<I, O> {
  kind: "write";
  method: "POST" | "PATCH";
  destructive: boolean; // MCP destructiveHint
  run(w: WriteContext, args: Args<I>): Promise<OpResult<Args<O>>>;
}

export type Operation = ReadOperation | WriteOperation;

// keep each entry's input/output types tied to its run() while the table
// itself stays uniformly typed
export function op<I extends ZodRawShape, O extends ZodRawShape>(o: Omit<ReadOperation<I, O>, "kind" | "method">): ReadOperation {
  return { ...o, kind: "read", method: "GET" } as unknown as ReadOperation;
}
export function writeOp<I extends ZodRawShape, O extends ZodRawShape>(o: Omit<WriteOperation<I, O>, "kind">): WriteOperation {
  return { ...o, kind: "write" } as unknown as WriteOperation;
}

export const ok = <T>(data: T): OpResult<T> => ({ ok: true, data });
export type Failure = { ok: false; error: ApiError };
export const fail = (code: ApiError["code"], message: string, extra: Omit<ApiError, "code" | "message"> = {}): Failure => ({
  ok: false,
  error: { code, message, ...extra },
});

export function resolveOrFail(ctx: ApiContext, ref: string) {
  const r = resolveProject(ctx, ref);
  if (r.ok) return r;
  const list = r.candidates.map((c) => `${c.name} (${c.path})`).join(", ");
  return r.error === "ambiguous"
    ? fail(409, `"${ref}" matches several projects; pass a path instead: ${list}`, { candidates: r.candidates })
    : fail(404, `No project "${ref}".${list ? ` Did you mean: ${list}?` : ""}`, { candidates: r.candidates });
}

export const today = z.object({ today: isoDate }).shape;
