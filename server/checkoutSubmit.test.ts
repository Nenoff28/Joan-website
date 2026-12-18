import { describe, expect, it } from "vitest";
import { orderAttempt, quoteNeedsRefresh, QUOTE_FRESH_MS, runExclusive } from "../client/src/lib/submitGuard";

describe("runExclusive", () => {
  it("runs a double-clicked submit once and frees the lock afterwards", async () => {
    const lock = { current: false };
    let runs = 0;
    let release!: () => void;
    const task = () => { runs += 1; return new Promise<void>((resolve) => { release = resolve; }); };
    const first = runExclusive(lock, task);
    const second = runExclusive(lock, task);
    release();
    await Promise.all([first, second]);
    expect(runs).toBe(1);
    await runExclusive(lock, async () => { runs += 1; });
    expect(runs).toBe(2);
  });

  it("frees the lock when the submit fails", async () => {
    const lock = { current: false };
    await expect(runExclusive(lock, async () => { throw new Error("network"); })).rejects.toThrow("network");
    expect(lock.current).toBe(false);
  });
});

describe("orderAttempt", () => {
  it("keeps the idempotency key while the order content is unchanged and makes a new one when it changes", () => {
    const first = orderAttempt(null, '{"items":[1]}');
    expect(first.key).toMatch(/^[a-f0-9]{32}$/);
    expect(orderAttempt(first, '{"items":[1]}')).toBe(first);
    expect(orderAttempt(first, '{"items":[2]}').key).not.toBe(first.key);
  });
});

describe("quoteNeedsRefresh", () => {
  it("asks for a fresh delivery quote only shortly before the signed quote expires", () => {
    const now = 1_800_000_000_000;
    expect(quoteNeedsRefresh(undefined, now)).toBe(false);
    expect(quoteNeedsRefresh(now - QUOTE_FRESH_MS + 1000, now)).toBe(false);
    expect(quoteNeedsRefresh(now - QUOTE_FRESH_MS - 1, now)).toBe(true);
    expect(QUOTE_FRESH_MS).toBeLessThan(15 * 60_000);
  });
});
