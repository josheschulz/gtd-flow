import { describe, it, expect, vi } from "vitest";
import { Ready } from "../src/ready";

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
