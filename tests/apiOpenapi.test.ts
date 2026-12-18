import { describe, it, expect } from "vitest";
import { z } from "zod";
import { buildOpenApi, toJsonSchema } from "../src/api/openapi";
import { OPERATIONS, READ_OPERATIONS } from "../src/api/operations";
import { WRITE_OPERATIONS } from "../src/api/writeOps";

const doc = buildOpenApi(OPERATIONS) as any;

function refs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref") out.push(v as string);
      else refs(v, out);
    }
  }
  return out;
}

describe("OpenAPI description", () => {
  it("has an entry for every operation under its method, all under /gtd/", () => {
    const entries = Object.entries<any>(doc.paths).flatMap(([path, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${path}`));
    expect(entries.sort()).toEqual(OPERATIONS.map((o) => `${o.method} ${o.route}`).sort());
    for (const o of OPERATIONS) {
      expect(o.route.startsWith("/gtd/")).toBe(true);
      const entry = doc.paths[o.route][o.method.toLowerCase()];
      expect(entry.operationId).toBe(o.name);
      expect(entry.tags).toEqual(["GTD Flow"]);
      expect(entry.responses["200"]).toBeDefined();
    }
  });

  it("documents a write's input as a JSON body, with its conflicts", () => {
    for (const o of WRITE_OPERATIONS) {
      const entry = doc.paths[o.route][o.method.toLowerCase()];
      expect(Object.keys(entry.requestBody.content["application/json"].schema.properties)).toEqual(Object.keys(o.input));
      expect(entry.parameters).toBeUndefined();
      expect(entry.responses["409"]).toBeDefined();
    }
    expect(doc.paths["/gtd/task/"].patch.requestBody.content["application/json"].schema.required).toEqual(["task", "expectText"]);
  });

  it("leaves writes out when only reads are published", () => {
    const readOnly = buildOpenApi(READ_OPERATIONS) as any;
    for (const item of Object.values<any>(readOnly.paths)) expect(Object.keys(item)).toEqual(["get"]);
  });

  it("documents every input as a query parameter", () => {
    for (const o of READ_OPERATIONS) {
      const params = doc.paths[o.route].get.parameters.map((p: any) => p.name);
      expect(params).toEqual(Object.keys(o.input));
    }
    const project = doc.paths["/gtd/project/"].get.parameters.find((p: any) => p.name === "project");
    expect(project.required).toBe(true);
    expect(doc.paths["/gtd/project/"].get.responses["409"]).toBeDefined();
  });

  it("every $ref resolves within the document", () => {
    const all = refs(doc);
    expect(all.length).toBeGreaterThan(0);
    for (const r of all) {
      const name = r.replace("#/components/schemas/", "");
      expect(doc.components.schemas[name], r).toBeDefined();
    }
  });

  it("declares only Gtd-prefixed components and its own tag", () => {
    expect(Object.keys(doc.components.schemas).every((k) => k.startsWith("Gtd"))).toBe(true);
    expect(doc.tags.map((t: any) => t.name)).toEqual(["GTD Flow"]);
  });

  it("converts the zod features in use and rejects others", () => {
    expect(toJsonSchema(z.number().int().min(1).max(5).optional())).toEqual({ type: "integer", minimum: 1, maximum: 5 });
    expect(toJsonSchema(z.string().nullable())).toEqual({ type: "string", nullable: true });
    expect(() => toJsonSchema(z.union([z.string(), z.number()]))).toThrow(/unsupported/);
  });
});
