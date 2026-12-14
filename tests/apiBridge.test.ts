import { describe, it, expect, vi } from "vitest";
import { ApiVersionUnsupportedError } from "obsidian-local-rest-api";
import { GtdApiBridge, BridgeDeps, coerceQuery, READY_TIMEOUT_MS } from "../src/api/bridge";
import { OPERATIONS } from "../src/api/operations";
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
      return { get: (h: any) => routes.set(path, h) };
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
    expect(b.register()).toBe(true);
    expect([...host.tools.keys()]).toEqual(OPERATIONS.map((o) => o.name));
    expect([...host.routes.keys()]).toEqual(OPERATIONS.map((o) => o.route));
    expect(host.calls.openapi).toBe(1);
    for (const t of host.tools.values()) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("registering again unregisters the previous handle first (no duplicate tools)", () => {
    const host = fakeHost();
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    b.register();
    expect(b.register()).toBe(true);
    expect(host.calls.unregister).toBe(1);
    expect(host.tools.size).toBe(OPERATIONS.length);
  });

  it("enable → disable → enable leaves exactly one registration", () => {
    const host = fakeHost();
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    b.register();
    b.unregister();
    expect(host.tools.size).toBe(0);
    expect(b.registered).toBe(false);
    b.register();
    expect(host.tools.size).toBe(OPERATIONS.length);
  });

  it("is a no-op without the host", () => {
    const b = new GtdApiBridge(deps());
    expect(b.register()).toBe(false);
    expect(() => b.unregister()).not.toThrow();
  });

  it("catches an old-host version error and logs it once", () => {
    const log = vi.fn();
    const b = new GtdApiBridge(deps({ log, getApi: () => { throw new ApiVersionUnsupportedError(3, 2); } }));
    expect(b.register()).toBe(false);
    expect(b.register()).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("rolls back when the host refuses a registration", () => {
    const host = fakeHost();
    host.api.addOpenApiDescription = () => { throw new Error("collides"); };
    const b = new GtdApiBridge(deps({ getApi: () => host.api }));
    expect(b.register()).toBe(false);
    expect(host.calls.unregister).toBe(1);
    expect(b.registered).toBe(false);
  });

  it("publishes state only on extension API v4+", async () => {
    const v3 = fakeHost(3);
    new GtdApiBridge(deps({ getApi: () => v3.api })).register();
    expect(v3.calls.state).toBe(0);
    const v4 = fakeHost(4);
    const state = vi.fn(() => ({ indexReady: true, overdue: 3 }));
    new GtdApiBridge(deps({ getApi: () => v4.api, state })).register();
    expect(v4.calls.state).toBe(1);
    expect(await v4.state().read()).toEqual({ indexReady: true, overdue: 3 });
    expect(state).toHaveBeenCalledTimes(1); // read hands back the cached counters
  });
});

describe("GtdApiBridge calls", () => {
  const host = fakeHost();
  new GtdApiBridge(deps({ getApi: () => host.api })).register();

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
    new GtdApiBridge(deps({ getApi: () => h.api, ready: new Ready() })).register();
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
