import { describe, expect, it } from "vitest";
import { canGenerate, isDone, runCheckpointed, setStatus, type ImportLog, type State } from "../scripts/catalog-content/state";

// Mirrors the importer's per-product outcomes: what it writes to state/log for each kind of result.
type Outcome = "imported" | "low" | "rejected" | "boom";
function harness(outcomes: Record<number, Outcome>, log: ImportLog = { results: {} }, state: State = { products: {} }) {
  const saved: Array<{ log: string; state: string }> = [];
  const handled: number[] = [];
  const handle = async (id: number) => {
    handled.push(id);
    const o = outcomes[id];
    if (o === "boom") throw new Error("прекъсване");
    if (o === "rejected") { setStatus(state, id, { status: "rejected" }); log.results[id] = { result: "skipped", at: "t" }; return; } // early return, like `continue`
    if (o === "low") { setStatus(state, id, { status: "staged_low" }); log.results[id] = { result: "staged_low", at: "t" }; return; }
    setStatus(state, id, { status: "imported" }); log.results[id] = { result: "imported", at: "t" };
  };
  const save = () => saved.push({ log: JSON.stringify(log), state: JSON.stringify(state) });
  const run = (ids: number[]) => runCheckpointed(ids, id => id, log, handle, save);
  return { log, state, saved, handled, run };
}

describe("catalogue content state sync", () => {
  it("gives each outcome the right status; low confidence is never 'imported'", async () => {
    const h = harness({ 1: "imported", 2: "low", 3: "rejected" });
    await h.run([1, 2, 3]);
    expect(h.state.products[1].status).toBe("imported");
    expect(h.state.products[2].status).toBe("staged_low");
    expect(h.state.products[3].status).toBe("rejected");
  });

  it("persists after the LAST product even when it is a low-confidence draft or a rejection (the old bug)", async () => {
    const h = harness({ 1: "imported", 2: "low", 3: "rejected" });
    await h.run([1, 2, 3]);
    expect(h.saved).toHaveLength(3);
    const last = JSON.parse(h.saved[2].state) as State;
    expect(last.products[2].status).toBe("staged_low");
    expect(last.products[3].status).toBe("rejected");
  });

  it("an interruption keeps finished work and resumes without redoing it", async () => {
    const outcomes: Record<number, Outcome> = { 1: "imported", 2: "low", 3: "boom", 4: "imported" };
    const first = harness(outcomes);
    await expect(first.run([1, 2, 3, 4])).rejects.toThrow("прекъсване");
    const persisted = JSON.parse(first.saved.at(-1)!.log) as ImportLog;
    expect(Object.keys(persisted.results)).toEqual(["1", "2"]);
    const second = harness({ ...outcomes, 3: "imported" }, persisted, JSON.parse(first.saved.at(-1)!.state));
    await second.run([1, 2, 3, 4]);
    expect(second.handled).toEqual([3, 4]); // 1 and 2 are not written again
  });

  it("never handles a finished product twice", async () => {
    const h = harness({ 1: "imported", 2: "low" });
    await h.run([1, 2]);
    h.handled.length = 0;
    await h.run([1, 2]);
    expect(h.handled).toEqual([]);
    expect(isDone(h.log, 1) && isDone(h.log, 2)).toBe(true);
  });

  it("does not regenerate processed products, only retryable failures within the attempt limit", () => {
    const s = (status: any, attempts = 1, note?: string) => ({ status, batch: "b1", attempts, at: "t", note });
    expect(canGenerate(undefined, 3)).toBe(true);
    for (const st of ["imported", "staged_low", "approved", "generated", "batched"]) expect(canGenerate(s(st), 3)).toBe(false);
    expect(canGenerate(s("rejected"), 3)).toBe(true);
    expect(canGenerate(s("rejected", 3), 3)).toBe(false);
    expect(canGenerate(s("skipped", 1, "конфликт: ръчна редакция"), 3)).toBe(true);
  });
});
