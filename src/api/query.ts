import { Project } from "../types";
import { projectNotes } from "../selectors";
import { ApiContext } from "./context";

export interface ProjectCandidate {
  name: string;
  path: string;
}

export type ResolveResult =
  | { ok: true; project: Project }
  | { ok: false; error: "not-found" | "ambiguous"; candidates: ProjectCandidate[] };

const cand = (p: Project): ProjectCandidate => ({ name: p.name, path: p.path });

// A project reference as a client would give it: the hub note's path, a member
// note's path (either with or without ".md"), or the project's exact name
// (case-insensitive). Unknown names come back with near matches as candidates.
export function resolveProject(ctx: ApiContext, ref: string): ResolveResult {
  const r = ref.trim();
  for (const path of [r, r.endsWith(".md") ? "" : r + ".md"]) {
    const p = path ? ctx.get(path) : undefined;
    if (p) return { ok: true, project: p };
  }
  const projects = projectNotes(ctx.snapshot);
  const lower = r.toLowerCase();
  const exact = projects.filter((p) => p.name.toLowerCase() === lower);
  if (exact.length === 1) return { ok: true, project: exact[0] };
  if (exact.length > 1) return { ok: false, error: "ambiguous", candidates: exact.map(cand) };
  const near = lower ? projects.filter((p) => p.name.toLowerCase().includes(lower)) : [];
  return { ok: false, error: "not-found", candidates: near.map(cand) };
}
