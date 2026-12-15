import { describe, it, expect, vi } from "vitest";
import { Ready, waitForEvent } from "../src/ready";

describe("Ready", () => {
  it("waits until opened", async () => {
    const r = new Ready();
    expect(r.isReady).toBe(false);
    const w = r.wait(1000);
    r.open();
    expect(await w).toBe(true);
    expect(r.isReady).toBe(true);
  });

  it("times out when never opened", async () => {
    vi.useFakeTimers();
    const r = new Ready();
    const w = r.wait(10_000);
    vi.advanceTimersByTime(10_000);
    expect(await w).toBe(false);
    vi.useRealTimers();
  });

  it("returns immediately once open, and opening twice is harmless", async () => {
    const r = new Ready();
    r.open();
    r.open();
    expect(await r.wait(0)).toBe(true);
  });
});

describe("waitForEvent", () => {
  function emitter() {
    const subs = new Set<() => void>();
    return { subs, on: (_: string, f: () => void) => (subs.add(f), f), offref: (f: () => void) => void subs.delete(f), fire: () => [...subs].forEach((f) => f()) };
  }
  it("resolves at once, or on the first event that satisfies it", async () => {
    const e = emitter();
    expect(await waitForEvent(e, "changed", () => true, 10)).toBe(true);
    let n = 0;
    const p = waitForEvent(e, "changed", () => n === 2, 1000);
    n = 1;
    e.fire(); // some other note
    expect(e.subs.size).toBe(1);
    n = 2;
    e.fire();
    expect(await p).toBe(true);
    expect(e.subs.size).toBe(0);
  });
  it("gives up after the timeout and stops listening", async () => {
    const e = emitter();
    expect(await waitForEvent(e, "changed", () => false, 5)).toBe(false);
    expect(e.subs.size).toBe(0);
  });
});
