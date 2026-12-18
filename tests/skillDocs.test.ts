import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { z } from "zod";
import { OPERATIONS } from "../src/api/operations";
import { WRITE_OPERATIONS } from "../src/api/writeOps";
import { stalledSchema } from "../src/api/schemas";

describe("gtd-project-review skill", () => {
  const skill = readFileSync(new URL("../skills/gtd-project-review/SKILL.md", import.meta.url), "utf8");

  it("has the frontmatter agents load it by", () => {
    const fm = skill.match(/^---\n([\s\S]*?)\n---\n/)![1];
    expect(fm).toMatch(/^name: gtd-project-review$/m);
    expect(fm).toMatch(/^description: .{50,}$/m);
  });

  it("names only real tools, and covers every write", () => {
    const named = new Set([...skill.matchAll(/(?<!\w)gtd_[a-z_]*[a-z]/g)].map((m) => m[0]));
    const real = OPERATIONS.map((o) => o.name);
    for (const n of named) expect(real, n).toContain(n);
    for (const o of WRITE_OPERATIONS) expect([...named]).toContain(o.name);
  });

  it("explains every stalled reason", () => {
    for (const kind of stalledSchema.shape.kind.options) expect(skill).toContain(`| \`${kind}\` |`);
  });

  it("gives example arguments the tools accept", () => {
    const examples = [...skill.matchAll(/```json (gtd_\w+)\n([\s\S]*?)```/g)];
    expect(examples.length).toBeGreaterThanOrEqual(5);
    for (const [, name, json] of examples) {
      const o = OPERATIONS.find((x) => x.name === name)!;
      expect(() => z.object(o.input).strict().parse(JSON.parse(json)), name).not.toThrow();
    }
  });
});
