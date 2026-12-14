import { describe, it, expect } from "vitest";
import { z } from "zod";
import { buildOpenApi, toJsonSchema } from "../src/api/openapi";
import { OPERATIONS } from "../src/api/operations";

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
  it("has a GET path item for every operation, all under /gtd/", () => {
    expect(Object.keys(doc.paths).sort()).toEqual(OPERATIONS.map((o) => o.route).sort());
    for (const [path, item] of Object.entries<any>(doc.paths)) {
      expect(path.startsWith("/gtd/")).toBe(true);
      expect(item.get.tags).toEqual(["GTD Flow"]);
      expect(item.get.responses["200"]).toBeDefined();
    }
  });

  it("documents every input as a query parameter", () => {
    for (const o of OPERATIONS) {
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
