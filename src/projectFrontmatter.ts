import { ProjectStatus } from "./types";

// The project-frontmatter edits shared by the Review view, the properties modal
// and the API. Each changes only its own key.

export function markReviewedFm(fm: Record<string, unknown>, today: string): void {
  fm["last-reviewed"] = today;
}

export function setProjectStatusFm(fm: Record<string, unknown>, status: ProjectStatus): void {
  fm["status"] = status;
}
