import { describe, it, expect } from "vitest";
import { fixtureContext, project, buildSnapshot } from "./apiFixtures";
import { resolveProject } from "../src/api/query";

describe("resolveProject", () => {
  const ctx = fixtureContext();
  const name = (ref: string) => {
    const r = resolveProject(ctx, ref);
    return r.ok ? r.project.name : r.error;
  };

  it("resolves a hub path, with or without .md", () => {
    expect(name("GTD/Projects/Home.md")).toBe("Home");
    expect(name("GTD/Projects/Home")).toBe("Home");
  });

  it("resolves a member note to its project", () => {
    expect(name("Meetings/2026-06-01 Launch sync.md")).toBe("Launch");
  });

  it("resolves an exact name, case-insensitively", () => {
    expect(name("launch")).toBe("Launch");
    expect(name("  HOME ")).toBe("Home");
  });

  it("does not resolve inbox notes", () => {
    expect(name("Daily/2026-06-11.md")).toBe("not-found");
  });

  it("returns near matches for an unknown name", () => {
    const r = resolveProject(ctx, "lau");
    expect(r).toEqual({ ok: false, error: "not-found", candidates: [{ name: "Launch", path: "GTD/Projects/Launch.md" }] });
    expect(resolveProject(ctx, "zzz")).toMatchObject({ ok: false, error: "not-found", candidates: [] });
  });

  it("refuses an ambiguous name and lists both", () => {
    const snapshot = [...buildSnapshot(), project("Home", { path: "Work/Projects/Home.md" })];
    const r = resolveProject(fixtureContext({ snapshot, get: () => undefined }), "home");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("ambiguous");
      expect(r.candidates.map((c) => c.path)).toEqual(["GTD/Projects/Home.md", "Work/Projects/Home.md"]);
    }
  });
});
