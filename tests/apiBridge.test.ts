import { describe, it, expect, vi } from "vitest";
import { ApiVersionUnsupportedError } from "obsidian-local-rest-api";
import { GtdApiBridge, BridgeDeps, coerceQuery, jsonBody, READY_TIMEOUT_MS } from "../src/api/bridge";
import { OPERATIONS, READ_OPERATIONS } from "../src/api/operations";
import { WRITE_OPERATIONS } from "../src/api/writeOps";
import { op, writeOp, ok, fail } from "../src/api/opTypes";
import { FakeVault } from "./apiFakeVault";
import { z } from "zod";
import { Ready } from "../src/ready";
import { fixtureContext } from "./apiFixtures";

// A fake host handle that records what the bridge registers.
function fakeHost(apiVersion = 3) {
  const tools = new Map<string, any>();
  const routes = new Map<string, (req: any, res: any) => void>();
  const calls = { openapi: 0, state: 0, unregister: 0 };
  let stateDef: any;
  const api: any = {
    apiVersion,
    addMcpTool(def: any) {
      if (tools.has(def.name)) throw new Error("dup tool");
      tools.set(def.name, def);
    },
    addRoute(path: string) {
      const add = (method: string) => (h: any) => routes.set(method === "GET" ? path : `${method} ${path}`, h);
      return { get: add("GET"), post: add("POST"), patch: add("PATCH") };
    },
    addOpenApiDescription() {
      calls.openapi++;
    },
    unregister() {
      calls.unregister++;
      tools.clear();
      routes.clear();
    },
  };
  if (apiVersion >= 4) api.addState = (d: any) => { calls.state++; stateDef = d; };
  return { api, tools, routes, calls, state: () => stateDef };
}

function deps(over: Partial<BridgeDeps> = {}): BridgeDeps {
  const ready = new Ready();
  ready.open();
  return {
    getApi: () => undefined,
    context: () => fixtureContext(),
    writer: () => new FakeVault({}).writer(),
    ready,
    state: () => ({ indexReady: true, overdue: 3 }),
    log: vi.fn(),
    ...over,
  };
}

function fakeRes() {
  const r: any = { statusCode: 0, body: undefined };
  r.status = (c: number) => ((r.statusCode = c), r);
  r.json = (b: unknown) => ((r.body = b), r);
  return r;
}
async function get(host: ReturnType<typeof fakeHost>, route: string, query: Record<string, string> = {}) {
  const res = fakeRes();
  host.routes.get(route)!({ query }, res);
  await vi.waitFor(() => expect(res.statusCode).not.toBe(0));
  return res;
}

describe("GtdApiBridge registration", () => {
  it("registers a tool and a route per operation, plus OpenAPI", () => {
    const host = fakeHost();
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    expect(b.register("read")).toBe(true);
    expect([...host.tools.keys()]).toEqual(READ_OPERATIONS.map((o) => o.name));
    expect([...host.routes.keys()]).toEqual(READ_OPERATIONS.map((o) => o.route));
    expect(host.calls.openapi).toBe(1);
    for (const t of host.tools.values()) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("registering again unregisters the previous handle first (no duplicate tools)", () => {
    const host = fakeHost();
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    b.register("read");
    expect(b.register("read")).toBe(true);
    expect(host.calls.unregister).toBe(1);
    expect(host.tools.size).toBe(READ_OPERATIONS.length);
  });

  it("enable → disable → enable leaves exactly one registration", () => {
    const host = fakeHost();
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    b.register("read");
    b.unregister();
    expect(host.tools.size).toBe(0);
    expect(b.mode).toBe("off");
    b.register("read");
    expect(host.tools.size).toBe(READ_OPERATIONS.length);
  });

  it("is a no-op without the host", () => {
    const b = new GtdApiBridge(deps());
    expect(b.register("read")).toBe(false);
    expect(() => b.unregister()).not.toThrow();
  });

  it("catches an old-host version error and logs it once", () => {
    const log = vi.fn();
    const b = new GtdApiBridge(deps({ log, getApi: () => { throw new ApiVersionUnsupportedError(3, 2); } }));
    expect(b.register("read")).toBe(false);
    expect(b.register("read")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("rolls back when the host refuses a registration", () => {
    const host = fakeHost();
    host.api.addOpenApiDescription = () => { throw new Error("collides"); };
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    expect(b.register("read")).toBe(false);
    expect(host.calls.unregister).toBe(1);
    expect(b.mode).toBe("off");
  });

  it("publishes state only on extension API v4+", async () => {
    const v3 = fakeHost(3);
    new GtdApiBridge(deps({ getApi: () => v3.api })).register("read");
    expect(v3.calls.state).toBe(0);
    const v4 = fakeHost(4);
    const state = vi.fn(() => ({ indexReady: true, overdue: 3 }));
    new GtdApiBridge(deps({ getApi: () => v4.api, state })).register("read");
    expect(v4.calls.state).toBe(1);
    expect(await v4.state().read()).toEqual({ indexReady: true, overdue: 3 });
    expect(state).toHaveBeenCalledTimes(1); // read hands back the cached counters
  });
});

describe("GtdApiBridge calls", () => {
  const host = fakeHost();
  new GtdApiBridge(deps({ getApi: () => host.api })).register("read");

  it("REST and MCP return the same JSON", async () => {
    const res = await get(host, "/gtd/tasks/", { dueWithin: "7", project: "Launch" });
    expect(res.statusCode).toBe(200);
    const mcp = await host.tools.get("gtd_query_tasks").callback({ dueWithin: 7, project: "Launch" });
    expect(mcp.isError).toBeUndefined();
    expect(mcp.structuredContent).toEqual(res.body);
    expect(JSON.parse(mcp.content[0].text)).toEqual(res.body);
  });

  it("REST errors: 400 bad number, 404 unknown project", async () => {
    expect((await get(host, "/gtd/forecast/", { days: "abc" })).statusCode).toBe(400);
    const nf = await get(host, "/gtd/project/", { project: "Nope" });
    expect(nf.statusCode).toBe(404);
    expect(nf.body.message).toMatch(/No project/);
  });

  it("MCP errors come back as isError results", async () => {
    const r = await host.tools.get("gtd_get_project").callback({ project: "Nope" });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toBeUndefined();
  });

  it("503 / isError when the index never becomes ready", async () => {
    vi.useFakeTimers();
    const h = fakeHost();
    new GtdApiBridge(deps({ getApi: () => h.api, ready: new Ready() })).register("read");
    const res = fakeRes();
    h.routes.get("/gtd/projects/")!({ query: {} }, res);
    const mcp = h.tools.get("gtd_list_projects").callback({});
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    expect(res.statusCode).toBe(503);
    expect((await mcp).isError).toBe(true);
    vi.useRealTimers();
  });
});

describe("coerceQuery", () => {
  const q = OPERATIONS.find((o) => o.name === "gtd_query_tasks")!;
  it("converts numbers and booleans, leaves the rest for zod", () => {
    expect(coerceQuery(q, { dueWithin: "5", overdue: "true", flagged: "0", tag: "home", limit: "x", extra: "1" })).toEqual({
      dueWithin: 5, overdue: true, flagged: false, tag: "home", limit: "x", extra: "1",
    });
  });
});

describe("exposure modes", () => {
  const readTools = READ_OPERATIONS.map((o) => o.name);
  const allTools = OPERATIONS.map((o) => o.name);
  const setup = () => {
    const host = fakeHost();
    return { host, b: new GtdApiBridge(deps({ getApi: () => host.api })) };
  };

  it("read publishes exactly the ten read tools, all read-only", () => {
    const { host, b } = setup();
    b.sync("read");
    expect(readTools).toHaveLength(10);
    expect([...host.tools.keys()]).toEqual(readTools);
    expect([...host.routes.keys()].some((r) => /^(POST|PATCH)/.test(r))).toBe(false);
    for (const t of host.tools.values()) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("read-write adds the six write tools, marked as writes", () => {
    const { host, b } = setup();
    b.sync("read-write");
    expect([...host.tools.keys()]).toEqual(allTools);
    expect(WRITE_OPERATIONS).toHaveLength(6);
    for (const o of WRITE_OPERATIONS) {
      expect(host.routes.has(`${o.method} ${o.route}`), o.name).toBe(true);
      expect(host.tools.get(o.name).annotations).toMatchObject({ readOnlyHint: false, destructiveHint: o.destructive });
    }
    expect(WRITE_OPERATIONS.filter((o) => o.destructive).map((o) => o.name)).toEqual(["gtd_set_task_state", "gtd_move_task"]);
  });

  it("switches both ways, and off removes everything", () => {
    const { host, b } = setup();
    b.sync("read");
    b.sync("read-write");
    expect(host.tools.size).toBe(16);
    b.sync("read");
    expect(host.tools.size).toBe(10);
    b.sync("off");
    expect(host.tools.size).toBe(0);
    expect(b.mode).toBe("off");
  });

  it("does nothing when the mode hasn't changed", () => {
    const { host, b } = setup();
    b.sync("read-write");
    b.sync("read-write");
    expect(host.calls.unregister).toBe(0);
    expect(host.calls.openapi).toBe(1);
  });

  it("tries again later when the host wasn't there", () => {
    const host = fakeHost();
    let api: any;
    const b = new GtdApiBridge(deps({ getApi: () => api }));
    b.sync("read");
    expect(b.mode).toBe("off");
    api = host.api;
    b.sync("read");
    expect(b.mode).toBe("read");
  });
});

describe("write transport", () => {
  async function send(host: ReturnType<typeof fakeHost>, route: string, body: unknown, query = {}) {
    const res = fakeRes();
    host.routes.get(route)!({ body, query }, res);
    await vi.waitFor(() => expect(res.statusCode).not.toBe(0));
    return res;
  }
  const trace: string[] = [];
  const dummy = writeOp({
    name: "gtd_dummy", route: "/gtd/dummy/", method: "POST", destructive: false, title: "t", description: "d",
    input: { n: z.number().int() },
    output: { n: z.number() },
    async run(_w, { n }) {
      trace.push(`start ${n}`);
      await new Promise((r) => setTimeout(r, n === 1 ? 20 : 0));
      trace.push(`end ${n}`);
      if (n === 13) throw new Error("boom");
      return n === 9 ? fail(409, "moved", { current: "now this" }) : ok({ n });
    },
  });
  const reader = op({ name: "gtd_r", route: "/gtd/dummy/", title: "t", description: "d", input: {}, output: { n: z.number() }, run: () => ok({ n: 0 }) });
  const host = fakeHost();
  new GtdApiBridge(deps({ getApi: () => host.api }), [reader, dummy]).register("read-write");

  it("passes a JSON body, text, bytes or query string to run", async () => {
    expect((await send(host, "POST /gtd/dummy/", { n: 2 })).body).toEqual({ n: 2 });
    expect((await send(host, "POST /gtd/dummy/", '{"n":3}')).body).toEqual({ n: 3 });
    expect((await send(host, "POST /gtd/dummy/", new TextEncoder().encode('{"n":4}'))).body).toEqual({ n: 4 });
    expect((await send(host, "POST /gtd/dummy/", {}, { n: "5" })).body).toEqual({ n: 5 });
  });

  it("refuses bad and misspelt arguments before running", async () => {
    trace.length = 0;
    expect((await send(host, "POST /gtd/dummy/", { n: "x" })).statusCode).toBe(400);
    expect((await send(host, "POST /gtd/dummy/", { n: 1, m: 2 })).statusCode).toBe(400);
    expect((await send(host, "POST /gtd/dummy/", "not json")).statusCode).toBe(400);
    expect(trace).toEqual([]);
  });

  it("returns a conflict with what is there now", async () => {
    const res = await send(host, "POST /gtd/dummy/", { n: 9 });
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ message: "moved", current: "now this" });
  });

  it("runs writes one at a time, in order, and survives a failure", async () => {
    trace.length = 0;
    const call = host.tools.get("gtd_dummy").callback;
    const [, bad, last] = await Promise.all([call({ n: 1 }), call({ n: 13 }), call({ n: 2 })]);
    expect(trace).toEqual(["start 1", "end 1", "start 13", "end 13", "start 2", "end 2"]);
    expect(bad.isError).toBe(true);
    expect(last.structuredContent).toEqual({ n: 2 });
  });

  it("doesn't write while the index isn't ready", async () => {
    vi.useFakeTimers();
    trace.length = 0;
    const h = fakeHost();
    new GtdApiBridge(deps({ getApi: () => h.api, ready: new Ready() }), [dummy]).register("read-write");
    const res = fakeRes();
    h.routes.get("POST /gtd/dummy/")!({ body: { n: 1 }, query: {} }, res);
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
    expect(res.statusCode).toBe(503);
    expect(trace).toEqual([]);
    vi.useRealTimers();
  });

  it("jsonBody accepts only objects", () => {
    for (const bad of [[1], "[1]", "3", null, "null"]) expect(jsonBody(bad)).toBe("invalid");
    for (const none of [undefined, "", {}]) expect(jsonBody(none)).toBeNull();
  });
});
