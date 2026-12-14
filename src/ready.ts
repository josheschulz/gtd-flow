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
