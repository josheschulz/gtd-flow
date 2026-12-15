import { z, ZodTypeAny } from "zod";
import type { LocalRestApiPublicApi, McpToolResult } from "obsidian-local-rest-api";
import type { Request, Response } from "express";
import { ApiContext } from "./context";
import { OPERATIONS } from "./operations";
import type { ApiError, Operation } from "./opTypes";
import type { WriteContext } from "./writeContext";
import { buildOpenApi } from "./openapi";
import { Ready } from "../ready";

// Registers the GTD Flow API with Obsidian Local REST API: one MCP tool and one
// authenticated route per operation the user has allowed, plus the OpenAPI description and (on
// hosts with extension API v4) a state summary. Obsidian specifics are injected
// so this file stays testable; main.ts supplies them.

export const READY_TIMEOUT_MS = 10_000;

// addState arrived in extension API v4, after the published typings this plugin
// builds against, so it is declared here and feature-detected at runtime.
interface StateCapable {
  addState(definition: {
    description: string;
    schema?: Record<string, unknown>;
    read: () => Promise<Record<string, unknown>>;
  }): void;
}

// which operations are published
export type ApiMode = "off" | "read" | "read-write";

export interface BridgeDeps {
  // a fresh host handle, or undefined when the host isn't installed/loaded;
  // may throw ApiVersionUnsupportedError on an old host
  getApi(): LocalRestApiPublicApi | undefined;
  context(): ApiContext;
  writer(): WriteContext;
  ready: Ready;
  state(): Record<string, unknown>; // cached counters, cheap to read
  log(message: string, err?: unknown): void;
}

export const STATE_SCHEMA = {
  type: "object",
  properties: {
    indexReady: { type: "boolean" },
    projects: { type: "integer", description: "active projects" },
    overdue: { type: "integer", description: "same number as the overdue badge" },
    dueToday: { type: "integer" },
    inbox: { type: "integer", description: "open inbox tasks shown in Next Actions" },
  },
  required: ["indexReady"],
};

type Outcome = { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: Omit<ApiError, "code"> };

export class GtdApiBridge {
  private api: LocalRestApiPublicApi | undefined;
  private warned = false;
  private current: ApiMode = "off";
  private writes: Promise<unknown> = Promise.resolve(); // tail of the write queue

  constructor(private deps: BridgeDeps, private ops: Operation[] = OPERATIONS) {}

  // what is registered now; "off" also when the host isn't there
  get mode(): ApiMode {
    return this.current;
  }

  // Register, re-register or unregister so that `want` is what's published. The
  // host only tears down a plugin's registrations all at once, so any change of
  // mode starts over; no change does nothing, so MCP clients' tool lists don't churn.
  sync(want: ApiMode): void {
    if (want === this.current) return;
    if (want === "off") this.unregister();
    else this.register(want);
  }

  // (Re)register everything on a fresh handle. Safe to call any number of times:
  // at load, on every `obsidian-local-rest-api:loaded`, and when a setting flips.
  register(mode: Exclude<ApiMode, "off">): boolean {
    this.unregister();
    const ops = this.ops.filter((o) => o.kind === "read" || mode === "read-write");
    let api: LocalRestApiPublicApi | undefined;
    try {
      api = this.deps.getApi();
    } catch (e) {
      this.warnOnce("GTD Flow API not registered: Local REST API is too old (needs extension API 3+).", e);
      return false;
    }
    if (!api) return false; // not installed or not loaded yet; the :loaded event retries
    try {
      for (const o of ops) {
        api.addMcpTool({
          name: o.name,
          title: o.title,
          description: o.description,
          inputSchema: o.input,
          outputSchema: o.output,
          annotations:
            o.kind === "read"
              ? { title: o.title, readOnlyHint: true, openWorldHint: false }
              : { title: o.title, readOnlyHint: false, destructiveHint: o.destructive, openWorldHint: false },
          callback: (args) => this.mcpCall(o, args),
        });
        const handler = (req: Request, res: Response) => void this.restCall(o, req, res);
        const route = api.addRoute(o.route);
        if (o.method === "GET") route.get(handler);
        else if (o.method === "POST") route.post(handler);
        else route.patch(handler);
      }
      api.addOpenApiDescription(buildOpenApi(ops));
      if (api.apiVersion >= 4 && typeof (api as unknown as StateCapable).addState === "function") {
        (api as unknown as StateCapable).addState({
          description: "GTD Flow index status and headline counts.",
          schema: STATE_SCHEMA,
          read: async () => this.deps.state(),
        });
      }
    } catch (e) {
      this.deps.log("GTD Flow API: registration failed; rolling back", e);
      api.unregister();
      return false;
    }
    this.api = api;
    this.current = mode;
    this.warned = false;
    return true;
  }

  unregister(): void {
    const api = this.api;
    this.api = undefined;
    this.current = "off";
    if (!api) return;
    try {
      api.unregister();
    } catch (e) {
      this.deps.log("GTD Flow API: unregister failed", e);
    }
  }

  // shared by both transports: wait for the index, validate, run
  async execute(o: Operation, raw: Record<string, unknown>): Promise<Outcome> {
    if (!(await this.deps.ready.wait(READY_TIMEOUT_MS))) {
      return { ok: false, status: 503, error: { message: "GTD Flow is still indexing the vault; try again shortly." } };
    }
    // a misspelt field on a write must not be quietly ignored
    const shape = z.object(o.input);
    const parsed = (o.kind === "write" ? shape.strict() : shape).safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");
      return { ok: false, status: 400, error: { message } };
    }
    const r = o.kind === "read" ? o.run(this.deps.context(), parsed.data) : await this.enqueue(() => o.run(this.deps.writer(), parsed.data));
    if (r.ok) return { ok: true, data: r.data as Record<string, unknown> };
    const { code, ...error } = r.error;
    return { ok: false, status: code, error };
  }

  // writes run one at a time, so two calls can't interleave on a note
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.writes.then(job);
    this.writes = result.catch(() => undefined);
    return result;
  }

  async mcpCall(o: Operation, args: Record<string, unknown>): Promise<McpToolResult> {
    try {
      const r = await this.execute(o, args ?? {});
      if (r.ok) return { content: [{ type: "text", text: JSON.stringify(r.data) }], structuredContent: r.data };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(r.error) }] };
    } catch (e) {
      this.deps.log(`GTD Flow API: ${o.name} failed`, e);
      return { isError: true, content: [{ type: "text", text: `Internal error in ${o.name}` }] };
    }
  }

  async restCall(o: Operation, req: Request, res: Response): Promise<void> {
    try {
      const query = () => coerceQuery(o, req.query as Record<string, unknown>);
      const body = o.kind === "write" ? jsonBody(req.body) : null;
      if (body === "invalid") {
        res.status(400).json({ message: "The request body must be a JSON object" });
        return;
      }
      const r = await this.execute(o, body ?? query());
      if (r.ok) res.status(200).json(r.data);
      else res.status(r.status).json(r.error);
    } catch (e) {
      this.deps.log(`GTD Flow API: ${o.route} failed`, e);
      res.status(500).json({ message: "Internal error" });
    }
  }

  private warnOnce(message: string, err?: unknown) {
    if (this.warned) return;
    this.warned = true;
    this.deps.log(message, err);
  }
}

// A write's arguments: the host hands over parsed JSON for application/json, and
// text or bytes for anything else (curl -d without a content type, for one).
// null when there is no body, in which case the query string is used.
export function jsonBody(body: unknown): Record<string, unknown> | "invalid" | null {
  let v = body;
  if (ArrayBuffer.isView(v)) v = new TextDecoder().decode(v);
  if (typeof v === "string") {
    if (!v.trim()) return null;
    try {
      v = JSON.parse(v);
    } catch {
      return "invalid";
    }
  }
  if (v === undefined) return null;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "invalid";
  return Object.keys(v).length ? (v as Record<string, unknown>) : null;
}

function baseType(t: ZodTypeAny): string {
  let cur = t;
  for (;;) {
    const d = cur._def as { typeName: string; innerType?: ZodTypeAny };
    if ((d.typeName === "ZodOptional" || d.typeName === "ZodNullable" || d.typeName === "ZodDefault") && d.innerType) cur = d.innerType;
    else return d.typeName;
  }
}

// Query strings are text; turn the values that clearly are numbers/booleans
// into them and leave everything else alone, so zod reports bad input as-is.
export function coerceQuery(o: Operation, query: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query ?? {})) {
    const field = o.input[k];
    if (!field || typeof v !== "string") {
      out[k] = v;
      continue;
    }
    const type = baseType(field);
    if (type === "ZodNumber" && /^-?\d+(\.\d+)?$/.test(v.trim())) out[k] = Number(v);
    else if (type === "ZodBoolean" && /^(true|1)$/i.test(v.trim())) out[k] = true;
    else if (type === "ZodBoolean" && /^(false|0)$/i.test(v.trim())) out[k] = false;
    else out[k] = v;
  }
  return out;
}
