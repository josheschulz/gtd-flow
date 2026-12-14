import { Project } from "../types";
import { GtdSettings } from "../settingsData";
import { BrokenLink } from "../projectAssembly";

// Everything an API operation may read, captured once per call. Pure code in
// src/api/ depends on this rather than on Obsidian or the TaskIndex, so every
// operation can be tested against a plain fixture.

export type ApiSettings = Pick<
  GtdSettings,
  | "flagTag"
  | "importantTag"
  | "somedayTag"
  | "staleAfterDays"
  | "perspectives"
  | "inboxScope"
  | "hideSomedayInNextActions"
  | "forecastDays"
  | "projectSort"
  | "projectOrder"
>;

export interface ApiContext {
  // every indexed container: projects and inbox notes (TaskIndex.snapshot())
  snapshot: Project[];
  // the project a note belongs to: its hub or the project it's a member of
  // (TaskIndex.get(); inbox notes are not projects)
  get(path: string): Project | undefined;
  brokenLinks: BrokenLink[];
  today: string; // local ISO date
  settings: ApiSettings;
  // a note's creation date (ISO), used as the stale baseline for projects
  // that never closed anything
  ctime(path: string): string | undefined;
}
