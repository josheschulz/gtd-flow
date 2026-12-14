import { z } from "zod";

// zod shapes for everything the API accepts and returns. One definition feeds
// the MCP tool schemas, REST validation and the OpenAPI document.

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected a date as YYYY-MM-DD");
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable();

export const projectStatus = z.enum(["active", "on-hold", "someday", "completed", "dropped"]);

export const containerRefSchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["project", "inbox"]),
});

export const taskSchema = z
  .object({
    id: z.string().describe("path:line — stable within the current note contents"),
    blockId: nullable(z.string()),
    text: z.string().describe("task text with metadata and tags stripped"),
    path: z.string().describe("note the task line lives in (projects can span notes)"),
    line: z.number().int().describe("0-based line number in that note"),
    indent: z.number().int(),
    project: containerRefSchema,
    status: z.enum(["todo", "in-progress", "done", "dropped"]),
    available: z.boolean().describe("gtd-flow availability: active project, not deferred, not blocked by order, not a group with open subtasks"),
    due: nullable(isoDate),
    dueFromFile: z.boolean().describe("due date inferred from the note's dated file name"),
    overdue: z.boolean(),
    defer: nullable(isoDate),
    startTime: nullable(z.string()),
    durationMin: nullable(z.number()),
    repeat: nullable(z.string()),
    flagged: z.boolean(),
    important: z.boolean(),
    someday: z.boolean(),
    tags: z.array(z.string()),
    completedOn: nullable(isoDate),
    cancelledOn: nullable(isoDate),
    reason: nullable(z.string()),
  })
  .describe("GtdTask");

export const stalledSchema = z.object({
  kind: z.enum(["empty", "all-closed", "all-parked", "waiting", "blocked"]),
  reason: z.string(),
  until: nullable(isoDate),
});

export const projectSummarySchema = z
  .object({
    name: z.string(),
    path: z.string(),
    status: projectStatus,
    flow: z.enum(["sequential", "parallel"]),
    members: z.array(z.string()),
    openTasks: z.number().int(),
    availableTasks: z.number().int(),
    overdueTasks: z.number().int(),
    nextAction: nullable(taskSchema),
    stalled: nullable(stalledSchema),
    reviewInterval: nullable(z.string()),
    lastReviewed: nullable(isoDate),
    dueForReview: z.boolean(),
    lastProgress: nullable(isoDate),
  })
  .describe("GtdProjectSummary");

export const groupSchema = z.object({ key: z.string(), ids: z.array(z.string()) });
