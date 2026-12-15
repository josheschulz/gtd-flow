import { ApiContext } from "../src/api/context";
import { WriteContext } from "../src/api/writeContext";
import { applyFileDate, parseNoteTasks, parseProject } from "../src/parser";
import { assemble, NoteRecord } from "../src/projectAssembly";
import { FIXTURE_SETTINGS, TODAY } from "./apiFixtures";

export interface FakeNote {
  fm?: Record<string, unknown>; // type: project makes a hub; member: <hub path> joins one
  body: string;
}

// An in-memory vault with the plugin's real parsing and project assembly. The
// index is a snapshot, as in Obsidian: writes show up in it only once something
// waits for it, and never while `frozen`.
export class FakeVault {
  notes = new Map<string, FakeNote>();
  frozen = false;
  captureNote = "Daily/Capture.md";
  insertPosition: "top" | "bottom" = "bottom";
  beforeProcess?: (path: string) => void; // simulates an edit landing just before a write
  private indexed!: ReturnType<FakeVault["assemble"]>;

  constructor(notes: Record<string, FakeNote>) {
    for (const [path, n] of Object.entries(notes)) this.notes.set(path, { fm: { ...n.fm }, body: n.body });
    this.reindex();
  }

  body(path: string): string {
    return this.notes.get(path)!.body;
  }

  private assemble() {
    const records = new Map<string, NoteRecord>();
    for (const [path, n] of this.notes) {
      const name = path.replace(/.*\//, "").replace(/\.md$/, "");
      const project = parseProject(path, n.body, n.fm);
      const tasks = parseNoteTasks(path, n.body).map((t) => applyFileDate(t, path));
      if (project) records.set(path, { kind: "project", project: { ...project, tasks } });
      else if (n.fm?.member) records.set(path, { kind: "member", name, link: String(n.fm.member), explicit: true, fallbackInbox: true, tasks });
      else if (tasks.length) records.set(path, { kind: "inbox", name, tasks });
    }
    return assemble(records, (link) => (this.notes.has(link) ? link : null));
  }

  reindex() {
    if (!this.frozen) this.indexed = this.assemble();
  }

  context = (): ApiContext => {
    const a = this.indexed;
    return {
      snapshot: [...a.projects.values()],
      get: (path) => {
        const p = a.projects.get(a.hubOf.get(path) ?? path);
        return p?.kind === "inbox" ? undefined : p;
      },
      brokenLinks: a.broken,
      today: TODAY,
      settings: FIXTURE_SETTINGS,
      ctime: () => "2026-01-01",
    };
  };

  writer(): WriteContext {
    return {
      context: this.context,
      read: async (path) => this.notes.get(path)?.body ?? null,
      process: async (path, fn) => {
        this.beforeProcess?.(path);
        const n = this.notes.get(path);
        if (!n) return null;
        n.body = fn(n.body);
        return n.body;
      },
      processFrontMatter: async (path, fn) => {
        const n = this.notes.get(path);
        if (!n) return false;
        fn((n.fm ??= {}));
        return true;
      },
      captureFile: async () => {
        if (!this.notes.has(this.captureNote)) this.notes.set(this.captureNote, { body: "" });
        return this.captureNote;
      },
      blockLink: (to, _from, id) => `[[${to}#^${id}]]`,
      waitUntil: async (done) => {
        this.reindex();
        return done();
      },
      insertPosition: this.insertPosition,
      inferDueFromFileName: true,
    };
  }
}
