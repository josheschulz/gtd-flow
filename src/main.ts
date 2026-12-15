import { Events, MarkdownView, Plugin, TFile, normalizePath, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { getAPI } from "obsidian-local-rest-api";
import { GtdSettings, DEFAULT_SETTINGS, GtdSettingTab } from "./settings";
import { TaskIndex, memberLink } from "./taskIndex";
import { assemble, NoteRecord } from "./projectAssembly";
import { NextActionsView, NEXT_ACTIONS_VIEW } from "./nextActionsView";
import { ForecastView, FORECAST_VIEW } from "./forecastView";
import { ReviewView, REVIEW_VIEW } from "./reviewView";
import { PerspectiveView, PERSPECTIVE_VIEW } from "./perspectiveView";
import { TimelineView, TIMELINE_VIEW } from "./timelineView";
import { archiveDoneTasks } from "./archive";
import { dueOrOverdue, setSomedayTag } from "./engine";
import { insertTaskLine } from "./insertLine";
import { moveTask } from "./moveTask";
import { todayISO } from "./dates";
import { parseTaskLine, parseProject, parseNoteTasks, applyFileDate, setSystemTags, labelOf } from "./parser";
import type { Task, Project } from "./types";
import { projectNotes, taskContainers } from "./selectors";
import { ensureTodayNote, templatesFolder } from "./dailyNote";
import { toggleTagLine, checkboxCharOf } from "./taskWrite";
import { attentionReason } from "./stalled";
import { ArchiveProjectModal } from "./archiveProjectModal";
import { completeTask, setTaskState } from "./completeTask";
import { checkboxClickAction } from "./clickCycle";
import { ReasonModal } from "./reasonModal";
import { registerCommands } from "./commands";
import { registerMenus } from "./menus";
import { registerIntegrations } from "./integrations";
import { explorerStyles, resolveStyle, applyPill } from "./projectColors";
import { statusBlockText, upsertStatusBlock } from "./statusBlock";
import { projectGanttSource } from "./gantt";
import { ApiMode, GtdApiBridge } from "./api/bridge";
import type { ApiContext } from "./api/context";
import type { WriteContext } from "./api/writeContext";
import { waitForEvent } from "./ready";
import { stateCounters } from "./api/state";

export default class GtdFlowPlugin extends Plugin {
  settings!: GtdSettings;
  index!: TaskIndex;
  apiBridge!: GtdApiBridge;
  private apiState: Record<string, unknown> = { indexReady: false };
  private notified = new Set<string>(); // keys already notified this day
  private notifyDay = "";

  async onload() {
    await this.loadSettings();
    setSomedayTag(this.settings.somedayTag);
    setSystemTags([this.settings.flagTag, this.settings.importantTag, this.settings.somedayTag]);
    this.pruneStaleOrders();
    this.addSettingTab(new GtdSettingTab(this.app, this));

    this.index = new TaskIndex(this.app, () => ({
      mode: this.settings.inboxScope,
      projectsFolder: normalizePath(this.settings.projectsFolder),
      inboxNote: normalizePath(this.settings.inboxNote),
      ignoredFolders: this.ignoredFolders(),
      inferDueFromFileName: this.settings.inferDueFromFileName,
    }));

    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission();
    }
    this.app.workspace.onLayoutReady(() => {
      void this.index.rebuild().then(() => this.notifyDue());
    });
    // re-check periodically while Obsidian is open (dedupe prevents repeats)
    this.registerInterval(window.setInterval(() => this.notifyDue(), 30 * 60 * 1000));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.index.update(file))
    );
    this.registerEvent(
      this.app.vault.on("delete", (f) => this.index.remove(f.path))
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        this.index.remove(oldPath);
        if (f instanceof TFile) void this.index.update(f);
      })
    );

    this.registerView(NEXT_ACTIONS_VIEW, (leaf) => new NextActionsView(leaf, this));
    this.registerView(FORECAST_VIEW, (leaf) => new ForecastView(leaf, this));
    this.registerView(REVIEW_VIEW, (leaf) => new ReviewView(leaf, this));
    this.registerView(PERSPECTIVE_VIEW, (leaf) => new PerspectiveView(leaf, this));
    this.registerView(TIMELINE_VIEW, (leaf) => new TimelineView(leaf, this));

    registerCommands(this);
    registerMenus(this);
    registerIntegrations(this);
    this.setUpApi();
  }

  onunload() {
    this.apiBridge?.unregister();
  }

  // The GTD Flow API, published through Local REST API when that
  // plugin is present. It must be registered again each time the host (re)loads,
  // which it announces with a workspace event; registering also runs here in
  // case the host loaded first.
  private setUpApi() {
    this.apiBridge = new GtdApiBridge({
      getApi: () => getAPI(this.app, this.manifest, 3),
      context: () => this.apiContext(),
      writer: () => this.apiWriter(),
      ready: this.index.ready,
      state: () => this.apiState,
      log: (message, err) => console.warn(`GTD Flow: ${message}`, err ?? ""),
    });
    // recompute the published counters when the index changes, so the host's
    // state read (on every authenticated GET /) costs nothing
    this.registerEvent(
      this.index.on("changed", () => {
        this.apiState = stateCounters(this.apiContext(), this.index.ready.isReady);
      })
    );
    this.registerEvent(
      // not in obsidian's typings: a custom event the Local REST API plugin triggers
      (this.app.workspace as unknown as Events).on("obsidian-local-rest-api:loaded", () => {
        const mode = this.apiMode();
        if (mode !== "off") this.apiBridge.register(mode);
      })
    );
    this.syncApi();
  }

  // the write API rides on the read API: it needs both settings on
  private apiMode(): ApiMode {
    if (!this.settings.exposeApi) return "off";
    return this.settings.exposeWriteApi ? "read-write" : "read";
  }

  // publish what the settings allow; a no-op when already in step
  syncApi() {
    this.apiBridge?.sync(this.apiMode());
  }

  private apiWriter(): WriteContext {
    const { vault, fileManager } = this.app;
    return {
      context: () => this.apiContext(),
      read: async (path) => {
        const f = vault.getFileByPath(path);
        return f ? vault.read(f) : null;
      },
      process: async (path, fn) => {
        const f = vault.getFileByPath(path);
        return f ? vault.process(f, fn) : null;
      },
      processFrontMatter: async (path, fn) => {
        const f = vault.getFileByPath(path);
        if (!f) return false;
        await fileManager.processFrontMatter(f, fn);
        return true;
      },
      captureFile: async () => (await this.ensureCaptureFile()).path,
      blockLink: (toPath, fromPath, blockId) => {
        const to = vault.getFileByPath(toPath)!;
        return fileManager.generateMarkdownLink(to, fromPath, "#^" + blockId, to.basename);
      },
      waitUntil: (done, timeoutMs) => waitForEvent(this.index, "changed", done, timeoutMs),
      insertPosition: this.settings.insertPosition,
      inferDueFromFileName: this.settings.inferDueFromFileName,
    };
  }

  apiContext(): ApiContext {
    return {
      snapshot: this.index.snapshot(),
      get: (path) => this.index.get(path),
      brokenLinks: this.index.brokenLinks(),
      today: todayISO(),
      settings: this.settings,
      ctime: (path) => {
        const f = this.app.vault.getFileByPath(path);
        return f ? new Date(f.stat.ctime).toISOString().slice(0, 10) : undefined;
      },
    };
  }

  // Write (or clear) the stalled tag in each active project's frontmatter, so a
  // stuck project is visible in search, the explorer and the graph — not just in
  // GTD Flow's views. Only touches notes whose marker actually changes.
  async markStalledProjects(): Promise<{ marked: number; cleared: number }> {
    const tag = this.settings.stalledTag;
    const today = todayISO();
    let marked = 0;
    let cleared = 0;
    for (const p of this.projectNotes()) {
      const file = this.app.vault.getFileByPath(p.path);
      if (!file) continue;
      // a project that has never closed anything counts from the note's creation
      const since = new Date(file.stat.ctime).toISOString().slice(0, 10);
      const reason = attentionReason(p, today, this.settings.staleAfterDays, since);
      let changed = false;
      await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        const raw = fm["tags"];
        const tags = Array.isArray(raw)
          ? raw.map(String)
          : typeof raw === "string"
            ? raw.split(/[,\s]+/).filter(Boolean)
            : [];
        const has = tags.includes(tag);
        if (reason && !has) {
          fm["tags"] = [...tags, tag];
          changed = true;
        } else if (!reason && has) {
          const rest = tags.filter((t) => t !== tag);
          if (rest.length) fm["tags"] = rest;
          else delete fm["tags"];
          changed = true;
        }
        // keep the human-readable why alongside the tag
        if (reason) fm["stalled-reason"] = reason;
        else if (fm["stalled-reason"] !== undefined) delete fm["stalled-reason"];
      });
      if (changed) reason ? marked++ : cleared++;
    }
    return { marked, cleared };
  }

  // real project notes only (inbox notes excluded)
  projectNotes(): Project[] {
    return projectNotes(this.index.snapshot());
  }

  // folders never indexed in vault mode: the user's list, the archive (archived
  // projects would otherwise come back as inbox notes) and the core templates folder
  ignoredFolders(): string[] {
    return [...this.settings.ignoredFolders, this.settings.archiveFolder, templatesFolder(this.app)]
      .map((f) => f.trim())
      .filter(Boolean)
      .map((f) => normalizePath(f));
  }

  // projects to search in a done query: the live index, plus archived projects
  // read on demand (they live outside the index), joined with their archived members
  async projectsForQuery(includeArchived: boolean): Promise<Project[]> {
    const projects = this.projectNotes();
    if (!includeArchived) return projects;
    const folder = normalizePath(this.settings.archiveFolder);
    const notes = new Map<string, NoteRecord>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!f.path.startsWith(folder + "/")) continue;
      if (this.index.has(f.path)) continue; // already indexed
      const cache = this.app.metadataCache.getFileCache(f);
      const content = await this.app.vault.cachedRead(f);
      const p = parseProject(f.path, content, cache?.frontmatter);
      const member = memberLink(cache);
      if (p) notes.set(f.path, { kind: "project", project: p });
      else if (member) {
        notes.set(f.path, { kind: "member", name: f.basename, ...member, fallbackInbox: false, tasks: parseNoteTasks(f.path, content) });
      }
    }
    const archived = assemble(notes, (link, from) => this.app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null);
    return [...projects, ...archived.projects.values()];
  }

  // a note whose checkboxes and task menu GTD Flow manages: project notes only.
  // Inbox notes keep plain Obsidian checkboxes until their tasks are triaged.
  noteInScope(path: string): boolean {
    return !!this.index.get(path);
  }

  // move a task into a project. Triaging out of an inbox note in every-note
  // mode leaves a link behind, so meeting/daily notes keep their context.
  moveTaskTo(fromPath: string, task: Task, toPath: string): Promise<boolean> {
    const leaveLink = this.settings.inboxScope === "vault" && !this.index.get(fromPath);
    return moveTask(this.app, fromPath, task, toPath, this.settings.insertPosition, leaveLink);
  }

  // the text views show for a task, per the "Keep tags in task text" setting
  taskLabel(task: Task): string {
    return labelOf(task, this.settings.inlineTags);
  }

  // a task parsed from a line in a note, with the due date the index would
  // infer from the note's name, so in-note actions match the views
  taskFromLine(path: string, raw: string, lineNo: number): Task | null {
    const task = parseTaskLine(raw, lineNo);
    if (!task) return null;
    return this.settings.inferDueFromFileName ? applyFileDate({ ...task, path }, path) : { ...task, path };
  }

  // decide and perform what a checkbox click does on a source line; returns true
  // when GTD Flow handled it (caller should suppress the default toggle)
  routeCheckbox(path: string, lineNo: number, rawLine: string): boolean {
    const char = checkboxCharOf(rawLine);
    if (char === null) return false;
    const action = checkboxClickAction(char, this.settings.clickCycles);
    if (action === "none") return false;
    const task = this.taskFromLine(path, rawLine, lineNo);
    if (!task) return false;
    if (action === "in-progress") void setTaskState(this.app, path, task, "in-progress");
    else void completeTask(this.app, path, task);
    return true;
  }

  // drop (cancel) a task, prompting for a 💬 reason when that setting is on
  dropTask(path: string, task: Task) {
    if (this.settings.promptDropReason) {
      new ReasonModal(this.app, (reason) => {
        void setTaskState(this.app, path, task, "dropped", reason);
      }).open();
    } else {
      void setTaskState(this.app, path, task, "dropped");
    }
  }

  // toggle the someday tag on a task source line, returning the rewritten line
  toggleSomedayLine(raw: string, tags: string[]): string {
    return this.toggleTagLine(raw, tags, this.settings.somedayTag);
  }

  // add/remove a tag on a task source line, returning the rewritten line
  toggleTagLine(raw: string, tags: string[], tag: string): string {
    return toggleTagLine(raw, tags, tag);
  }

  // star span in views for #important tasks
  importantFor(el: HTMLElement, task: Task) {
    if (!task.tags.includes(this.settings.importantTag)) return;
    const s = el.createSpan({ cls: "gtd-important", attr: { "aria-label": "Important" } });
    setIcon(s, "star");
  }

  applyProjectStyles() {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      const el = view.contentEl;
      const p = view.file ? this.index.get(view.file.path) : undefined;
      const styled = !!(p && (p.color || p.banner));
      el.toggleClass("gtd-project-styled", styled);
      el.setCssProps({ "--gtd-project-color": p?.color ?? "" });
      if (p?.banner) {
        const url = /^https?:\/\//.test(p.banner)
          ? p.banner
          : this.app.vault.adapter.getResourcePath(normalizePath(p.banner));
        el.setCssProps({ "--gtd-project-banner": `url("${url}")` });
      } else {
        el.setCssProps({ "--gtd-project-banner": "" });
      }
    }
  }

  async writeStatusBlock(file: TFile, insertIfMissing: boolean) {
    const project = this.index.get(file.path);
    if (!project) return;
    const today = todayISO();
    let inner = statusBlockText(project, today, this.settings.inlineTags);
    if (this.settings.statusBlockChart) {
      const chart = projectGanttSource(project, today, this.settings.inlineTags);
      if (chart) inner += "\n\n```mermaid\n" + chart + "\n```";
    }
    await this.app.vault.process(file, (content) => {
      const r = upsertStatusBlock(content, inner, insertIfMissing);
      return r.changed ? r.content : content; // idempotent: skip write when unchanged
    });
  }

  async convertToProject(file: TFile) {
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm["type"] = "project";
      fm["status"] ??= "active";
      fm["flow"] ??= "parallel";
      fm["review-interval"] ??= this.settings.defaultReviewInterval || null;
      fm["last-reviewed"] ??= null;
    });
    const folder = normalizePath(this.settings.projectsFolder);
    if (!file.path.startsWith(folder + "/")) {
      if (!this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
      await this.app.fileManager.renameFile(file, `${folder}/${file.name}`);
    }
    new Notice(`${file.basename} is now a project`);
  }

  // where quick captures land: today's daily note, or the single inbox note
  async ensureCaptureFile(): Promise<TFile> {
    return this.settings.inboxScope === "vault" ? ensureTodayNote(this.app) : this.ensureInboxFile();
  }

  captureLabel(): string {
    return this.settings.inboxScope === "vault" ? "Today's daily note" : "Inbox";
  }

  async ensureInboxFile(): Promise<TFile> {
    const path = normalizePath(this.settings.inboxNote);
    let file = this.app.vault.getFileByPath(path);
    if (file) return file;
    const dir = path.replace(/\/[^/]*$/, "");
    if (dir && dir !== path && !this.app.vault.getFolderByPath(dir)) {
      await this.app.vault.createFolder(dir);
    }
    return this.app.vault.create(path, "");
  }

  async appendTaskLine(file: TFile, line: string) {
    await this.app.vault.process(file, (c) =>
      insertTaskLine(c, line, this.settings.insertPosition)
    );
  }

  async archiveNote(file: TFile): Promise<number> {
    let moved = 0;
    await this.app.vault.process(file, (c) => {
      const r = archiveDoneTasks(c, todayISO(), this.settings.archiveAfterDays);
      moved = r.moved;
      return r.content;
    });
    return moved;
  }

  // complete the project and move its hub and every member note to the archive;
  // `file` may be the hub or any member
  // tasks that would be buried by archiving (dropped ones already count as done)
  openTasksOf(path: string): Task[] {
    return this.index.get(path)?.tasks.filter((t) => !t.done) ?? [];
  }

  // archive, but warn first when unfinished tasks would disappear with the project
  archiveProjectWithPrompt(file: TFile) {
    const open = this.openTasksOf(file.path);
    if (open.length === 0) {
      void this.archiveProject(file);
      return;
    }
    const project = this.index.get(file.path);
    new ArchiveProjectModal(this.app, project?.name ?? file.basename, open, (choice) => {
      if (choice === "cancel") return;
      void (async () => {
        if (choice === "drop") {
          // drop in reverse order so earlier line numbers stay valid
          for (const t of [...open].reverse()) {
            await setTaskState(this.app, file.path, t, "dropped", "project archived");
          }
        }
        await this.archiveProject(file);
      })();
    }).open();
  }

  // complete the project and move its hub and every member note to the archive;
  // `file` may be the hub or any member
  async archiveProject(file: TFile) {
    const project = this.index.get(file.path);
    const hub = project ? this.app.vault.getFileByPath(project.path) : file;
    if (!hub) return;
    await this.app.fileManager.processFrontMatter(hub, (fm: Record<string, unknown>) => {
      if (fm["status"] !== "dropped") fm["status"] = "completed";
    });
    const movedMembers = await this.moveProjectToArchive(hub, project?.members ?? []);
    const extra = movedMembers ? ` and ${movedMembers} member note(s)` : "";
    new Notice(`Archived project: ${hub.basename}${extra}`);
  }

  // file a project's hub and its member notes away; returns how many members moved
  private async moveProjectToArchive(hub: TFile, memberPaths: string[]): Promise<number> {
    const members = memberPaths
      .map((p) => this.app.vault.getFileByPath(p))
      .filter((f): f is TFile => !!f);
    await this.moveToArchive(hub);
    for (const m of members) await this.moveToArchive(m);
    return members.length;
  }

  // move a note into the archive folder, creating it on demand; status untouched.
  // Members come from anywhere in the vault, so a taken name gets a numeric suffix.
  async moveToArchive(file: TFile) {
    const folder = normalizePath(this.settings.archiveFolder);
    if (!this.app.vault.getFolderByPath(folder)) await this.app.vault.createFolder(folder);
    let target = `${folder}/${file.name}`;
    for (let n = 2; this.app.vault.getAbstractFileByPath(target); n++) {
      target = `${folder}/${file.basename} ${n}.${file.extension}`;
    }
    await this.app.fileManager.renameFile(file, target);
  }

  // bulk: file away every closed project (hub and members), skipping any that
  // still holds unfinished tasks so a review sweep can't quietly bury them
  async archiveDoneProjects(): Promise<{ moved: number; skipped: string[] }> {
    let moved = 0;
    const skipped: string[] = [];
    for (const p of this.projectNotes()) {
      if (p.status !== "completed" && p.status !== "dropped") continue;
      const file = this.app.vault.getFileByPath(p.path);
      if (!file) continue;
      if (p.tasks.some((t) => !t.done)) {
        skipped.push(p.name);
        continue;
      }
      await this.moveProjectToArchive(file, p.members ?? []);
      moved++;
    }
    return { moved, skipped };
  }

  // native notification for due/overdue tasks; only fires for items not yet
  // announced today, so it nudges once per item rather than every tick
  notifyDue() {
    if (!this.settings.dueNotifications || typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;
    const today = todayISO();
    if (today !== this.notifyDay) {
      this.notifyDay = today;
      this.notified.clear();
    }
    const items = dueOrOverdue(taskContainers(this.index.snapshot()), today);
    const fresh = items.filter((i) => !this.notified.has(i.project.path + "::" + i.task.text));
    if (fresh.length === 0) return;
    for (const i of items) this.notified.add(i.project.path + "::" + i.task.text);

    const overdue = items.filter((i) => i.task.due! < today).length;
    const dueToday = items.length - overdue;
    const parts: string[] = [];
    if (overdue) parts.push(`${overdue} overdue`);
    if (dueToday) parts.push(`${dueToday} due today`);
    const n = new Notification("GTD Flow", { body: parts.join(", ") });
    n.onclick = () => this.activateView(FORECAST_VIEW);
  }

  async activateView(type: string) {
    const existing = this.app.workspace.getLeavesOfType(type)[0];
    let leaf: WorkspaceLeaf | null = existing ?? this.app.workspace.getRightLeaf(false);
    if (!existing && leaf) {
      await leaf.setViewState({ type, active: true });
    }
    if (leaf) await this.app.workspace.revealLeaf(leaf);
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<GtdSettings>);
  }

  async saveSettings() {
    await this.saveData(this.settings);
    setSomedayTag(this.settings.somedayTag);
    setSystemTags([this.settings.flagTag, this.settings.importantTag, this.settings.somedayTag]);
    await this.index.rebuild();
    this.syncApi();
  }

  // persist settings (e.g. manual order) without re-indexing
  async persistData() {
    await this.saveData(this.settings);
  }

  // explorer pill for a project path, when enabled and the color plugin is present
  pillFor(el: HTMLElement, path: string) {
    if (!this.settings.explorerColors) return;
    const styles = explorerStyles(this.app);
    if (!styles) return;
    const s = resolveStyle(styles, path);
    if (s) applyPill(el, s);
  }

  // drop saved forecast orders for days already in the past
  pruneStaleOrders() {
    let changed = false;
    // forecast: drop saved orders for days already past
    const today = todayISO();
    const fOrder = this.settings.forecastOrder;
    for (const k of Object.keys(fOrder)) if (k < today) { delete fOrder[k]; changed = true; }
    // perspectives: keys are "name | group"; drop those whose perspective is gone
    const names = new Set(this.settings.perspectives.map((p) => p.name));
    const pOrder = this.settings.perspectiveOrder;
    for (const k of Object.keys(pOrder)) {
      if (!names.has(k.split(" | ")[0])) { delete pOrder[k]; changed = true; }
    }
    if (changed) void this.persistData();
  }
}
