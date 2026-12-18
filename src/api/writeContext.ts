import type { InsertPosition } from "../insertLine";
import type { ApiContext } from "./context";

// Everything a write operation may do to the vault. main.ts supplies the
// Obsidian implementation and tests an in-memory one, so the operations
// themselves stay pure and testable.
export interface WriteContext {
  // a fresh read context; call it again after a write to see the updated index
  context(): ApiContext;
  // current note text, or null when there is no such note
  read(path: string): Promise<string | null>;
  // atomically rewrite a note and return the text it now holds, or null when
  // there is no such note. Returning the content unchanged writes nothing new.
  process(path: string, fn: (content: string) => string): Promise<string | null>;
  processFrontMatter(path: string, fn: (fm: Record<string, unknown>) => void): Promise<boolean>;
  // the default capture note (inbox or today's daily note), created on demand
  captureFile(): Promise<string>;
  // a link to a block in `toPath`, written the way the user's vault writes links
  blockLink(toPath: string, fromPath: string, blockId: string): string;
  // re-checks `done` whenever the index changes; false if the timeout came first
  waitUntil(done: () => boolean, timeoutMs: number): Promise<boolean>;
  insertPosition: InsertPosition;
  inferDueFromFileName: boolean;
}
