// A one-shot "ready" latch: resolves once, and lets callers wait for it with a
// timeout. TaskIndex opens it after the first full rebuild, so API calls that
// arrive during startup wait for real data instead of answering "nothing".
export class Ready {
  private opened = false;
  private resolveFn!: () => void;
  readonly promise: Promise<void> = new Promise((r) => (this.resolveFn = r));

  get isReady(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.resolveFn();
  }

  // true once ready, false if the timeout elapsed first
  async wait(timeoutMs: number): Promise<boolean> {
    if (this.opened) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((r) => (timer = setTimeout(() => r(false), timeoutMs)));
    try {
      return await Promise.race([this.promise.then(() => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// the part of Obsidian's Events that waiting needs
interface Emitter<R> {
  on(name: string, callback: () => void): R;
  offref(ref: R): void;
}

// Resolves true as soon as `done` holds, checking now and after each event;
// false if the timeout elapses first.
export function waitForEvent<R>(source: Emitter<R>, name: string, done: () => boolean, timeoutMs: number): Promise<boolean> {
  if (done()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (result: boolean) => {
      clearTimeout(timer);
      source.offref(ref);
      resolve(result);
    };
    const ref = source.on(name, () => {
      if (done()) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}
