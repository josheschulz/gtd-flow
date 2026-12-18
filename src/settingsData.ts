import { Perspective, DEFAULT_PERSPECTIVES } from "./perspectives";
import { InsertPosition } from "./insertLine";

export interface GtdSettings {
  projectsFolder: string;
  inboxScope: "vault" | "single"; // every note is an inbox, or one inbox note
  inboxNote: string; // the inbox in "single" mode
  ignoredFolders: string[]; // never indexed in "vault" mode
  hideSomedayInNextActions: boolean; // keep #someday tasks out of the Next Actions inbox
  inferDueFromFileName: boolean; // undated tasks in a dated note are due that day
  inlineTags: boolean; // show the user's #tags in place in task text, not stripped
  forecastDays: number;
  flagTag: string;
  importantTag: string;
  somedayTag: string;
  stalledTag: string;
  staleAfterDays: number;
  autoMarkStalled: boolean;
  archiveAfterDays: number;
  archiveFolder: string;
  perspectives: Perspective[];
  dayStart: string;
  dayEnd: string;
  defaultDurationMin: number;
  insertPosition: InsertPosition;
  defaultReviewInterval: string;
  dueNotifications: boolean;
  statusBlockChart: boolean;
  promptDropReason: boolean;
  explorerColors: boolean;
  handleEditorClicks: boolean;
  clickCycles: boolean;
  projectSort: "alpha" | "folder" | "manual";
  projectOrder: string[]; // project paths in manual order
  collapsedNextActions: string[]; // fold keys of collapsed Next Actions sections, projects and inbox notes
  forecastOrder: Record<string, string[]>; // dateKey -> block ids in manual order
  perspectiveOrder: Record<string, string[]>; // perspective+group key -> block ids
  exposeApi: boolean; // publish the GTD Flow read API through Local REST API
  exposeWriteApi: boolean; // also publish the write API; has no effect while exposeApi is off
}

export const DEFAULT_SETTINGS: GtdSettings = {
  projectsFolder: "GTD/Projects",
  inboxScope: "vault",
  inboxNote: "GTD/Inbox.md",
  ignoredFolders: [],
  hideSomedayInNextActions: true,
  inferDueFromFileName: true,
  inlineTags: true,
  forecastDays: 7,
  flagTag: "flag",
  importantTag: "important",
  somedayTag: "someday",
  stalledTag: "stalled",
  staleAfterDays: 30,
  autoMarkStalled: false,
  archiveAfterDays: 7,
  archiveFolder: "GTD/Archive",
  perspectives: DEFAULT_PERSPECTIVES,
  dayStart: "09:00",
  dayEnd: "22:00",
  defaultDurationMin: 30,
  insertPosition: "bottom",
  defaultReviewInterval: "1w",
  dueNotifications: true,
  statusBlockChart: false,
  promptDropReason: true,
  explorerColors: true,
  handleEditorClicks: true,
  clickCycles: false,
  projectSort: "alpha",
  projectOrder: [],
  collapsedNextActions: [],
  forecastOrder: {},
  perspectiveOrder: {},
  exposeApi: true,
  exposeWriteApi: false,
};
