import { describe, expect, it } from "vitest";
import { currentActivity, type Ev } from "../scripts/catalog-content/events";

const t = (min: number) => new Date(Date.UTC(2026, 10, 19, 12, min)).toISOString();
const now = Date.parse(t(5));
const run = (pid: number, min = 0): Ev => ({ ts: t(min), type: "run_start", pid, command: "import", batch: "b0005" });

describe("dashboard activity from events", () => {
  it("shows a live run with its current product and progress", () => {
    const a = currentActivity([run(10), { ts: t(1), type: "product_start", pid: 10, productId: 7, name: "X", sku: "5", index: 3, total: 20 }], now, () => true);
    expect(a).toMatchObject({ state: "running", batch: "b0005", product: { id: 7, sku: "5" }, done: 2, total: 20 });
  });
  it("counts finished products after product_end", () => {
    const a = currentActivity([run(10), { ts: t(1), type: "product_end", pid: 10, productId: 7, result: "imported", done: 3, total: 20 }], now, () => true);
    expect(a).toMatchObject({ state: "running", done: 3, total: 20 });
  });
  it("never says 'running' for a run whose process died without run_end", () => {
    expect(currentActivity([run(10)], now, () => false).state).toBe("interrupted");
  });
  it("shows the error of a failed run and 'idle' after a successful one", () => {
    expect(currentActivity([run(10), { ts: t(1), type: "run_end", pid: 10, command: "import", ok: false, error: "Друг importer работи" }], now, () => false)).toMatchObject({ state: "error", note: "Друг importer работи" });
    expect(currentActivity([run(10), { ts: t(1), type: "run_end", pid: 10, command: "import", ok: true }], now, () => false).state).toBe("idle");
  });
  it("tracks subagents from the hook and marks a silent one as interrupted", () => {
    const start: Ev = { ts: t(0), type: "agent_start", agent: "joan-product-writer", agent_id: "a1" };
    expect(currentActivity([start], now, () => true).state).toBe("running");
    expect(currentActivity([start], now + 20 * 60_000, () => true).state).toBe("interrupted");
    expect(currentActivity([start, { ts: t(2), type: "agent_stop", agent: "joan-product-writer", agent_id: "a1" }], now, () => true).state).toBe("idle");
  });
});
