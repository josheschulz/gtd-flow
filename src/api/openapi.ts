import { z, ZodTypeAny } from "zod";
import type { OpenApiDescription } from "obsidian-local-rest-api";
import type { Operation } from "./opTypes";
import { projectSummarySchema, taskSchema } from "./schemas";

// The OpenAPI description the bridge hands to addOpenApiDescription, generated
// from the operations table. A small zod → JSON Schema converter covers exactly
// the zod features src/api uses; anything else throws, so a new schema feature
// fails the tests instead of publishing a wrong spec.

type Json = Record<string, unknown>;

export const TAG = "GTD Flow";
const COMPONENTS: [ZodTypeAny, string][] = [
  [taskSchema, "GtdTask"],
  [projectSummarySchema, "GtdProjectSummary"],
];
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

export function toJsonSchema(t: ZodTypeAny, useRefs = true): Json {
  for (const [schema, name] of COMPONENTS) if (useRefs && t === schema) return ref(name);
  const def = t._def as { typeName: string; description?: string } & Record<string, any>;
  const withDesc = (s: Json): Json => (def.description ? { ...s, description: def.description } : s);
  switch (def.typeName) {
    case "ZodString": {
      const s: Json = { type: "string" };
      for (const c of def.checks ?? []) {
        if (c.kind === "regex") s.pattern = c.regex.source;
        if (c.kind === "min") s.minLength = c.value;
      }
      return withDesc(s);
    }
    case "ZodNumber": {
      const s: Json = { type: "number" };
      for (const c of def.checks ?? []) {
        if (c.kind === "int") s.type = "integer";
        if (c.kind === "min") s.minimum = c.value;
        if (c.kind === "max") s.maximum = c.value;
      }
      return withDesc(s);
    }
    case "ZodBoolean":
      return withDesc({ type: "boolean" });
    case "ZodEnum":
      return withDesc({ type: "string", enum: [...def.values] });
    case "ZodLiteral":
      return withDesc({ const: def.value });
    case "ZodArray":
      return withDesc({ type: "array", items: toJsonSchema(def.type) });
    case "ZodOptional":
      return withDesc(toJsonSchema(def.innerType));
    case "ZodNullable": {
      const inner = toJsonSchema(def.innerType);
      return withDesc("$ref" in inner ? { oneOf: [inner, { type: "null" }] } : { ...inner, nullable: true });
    }
    case "ZodObject": {
      const shape = (t as z.AnyZodObject).shape as Record<string, ZodTypeAny>;
      const properties: Json = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = toJsonSchema(v);
        if (!v.isOptional()) required.push(k);
      }
      return withDesc({ type: "object", properties, ...(required.length ? { required } : {}) });
    }
    default:
      throw new Error(`openapi: unsupported zod type ${def.typeName}`);
  }
}

const errorSchema = {
  type: "object",
  properties: {
    message: { type: "string" },
    candidates: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, path: { type: "string" }, id: { type: "string", description: "task id, when the candidate is a task" } },
        required: ["name"],
      },
    },
    current: { type: "string", nullable: true, description: "write conflicts: the text of the task now at the line that was addressed" },
    created: { oneOf: [ref("GtdTask"), { type: "null" }], description: "a move that reached the target note but could not remove the original" },
  },
  required: ["message"],
};

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ref("GtdError") } },
});

export function buildOpenApi(ops: Operation[]): OpenApiDescription {
  const paths: Record<string, Json> = {};
  for (const o of ops) {
    const parameters = Object.entries(o.input).map(([name, s]) => {
      const schema = toJsonSchema(s as ZodTypeAny);
      const { description, ...rest } = schema as Json & { description?: string };
      return { name, in: "query", required: !(s as ZodTypeAny).isOptional(), ...(description ? { description } : {}), schema: rest };
    });
    const write = o.kind === "write";
    const responses: Json = {
      "200": { description: "OK", content: { "application/json": { schema: toJsonSchema(z.object(o.output)) } } },
      "400": errorResponse("Invalid parameter"),
      "401": { description: "Missing or invalid API key" },
      "503": errorResponse("GTD Flow's task index is not ready yet"),
    };
    if ("project" in o.input || "name" in o.input) {
      responses["404"] = errorResponse("No such project or perspective (candidates lists near matches)");
    }
    if (write) {
      responses["404"] ??= errorResponse("No such project or note (candidates lists near matches)");
      responses["409"] = errorResponse(
        "Nothing was changed: the task is no longer as expected (current), or a project or task is ambiguous (candidates) or not in a state that allows this. If created is set, a move added the task but left the original."
      );
    } else if ("project" in o.input) {
      responses["409"] = errorResponse("Project name is ambiguous (candidates lists the matches)");
    }
    const common = { tags: [TAG], operationId: o.name, summary: o.title, responses };
    paths[o.route] = {
      ...paths[o.route], // a read and a write can share a path
      [o.method.toLowerCase()]: write
        ? {
            ...common,
            description: `${o.description}\n\nAvailable only while "Allow GTD Flow write API" is on in GTD Flow's settings.`,
            requestBody: { required: true, content: { "application/json": { schema: { ...toJsonSchema(z.object(o.input)), additionalProperties: false } } } },
          }
        : { ...common, description: o.description, parameters },
    };
  }
  return {
    paths,
    components: {
      schemas: {
        GtdTask: toJsonSchema(taskSchema, false),
        GtdProjectSummary: toJsonSchema(projectSummarySchema, false),
        GtdError: errorSchema,
      },
    },
    tags: [{ name: TAG, description: ops.some((o) => o.kind === "write") ? "GTD Flow projects, tasks and views, and changes to them." : "Read-only access to GTD Flow projects, tasks and views." }],
  };
}
