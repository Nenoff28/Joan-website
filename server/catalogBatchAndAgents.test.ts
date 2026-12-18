import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adoptOrphans, applyReviews, checkConsistency, nextBatchId, runCheckpointed, selectEligible, type BatchFiles, type State } from "../scripts/catalog-content/state";
import { currentActivity } from "../scripts/catalog-content/events";
// @ts-expect-error plain JS module shared with the Claude Code hook
import { onStart, onStop, readEventsRaw } from "../scripts/catalog-content/agent-report.mjs";

const st = (products: State["products"] = {}): State => ({ products });
const p = (batch: string, status: State["products"][string]["status"] = "batched") => ({ status, batch, attempts: 1, at: "t" });
const batch = (id: string, ids: number[], extra: Partial<BatchFiles> = {}): BatchFiles => ({ id, input: { batchId: id, items: ids.map(productId => ({ productId })) }, ...extra });

describe("batch ids", () => {
  it("real and test sequences are independent and never reuse a number", () => {
    const state = st({ 1: p("b0005"), 2: p("t0001") });
    expect(nextBatchId("b", ["b0005", "t0001"], state)).toBe("b0006");
    expect(nextBatchId("t", ["b0005", "t0001"], state)).toBe("t0002");
  });
  it("a batch removed from disk but still referenced by state is not reused", () => {
    expect(nextBatchId("b", ["b0001"], st({ 9: p("b0004") }))).toBe("b0005");
  });
  it("several ids in one run are unique", () => {
    const taken = new Set<string>(); const ids: string[] = [];
    for (let i = 0; i < 3; i++) { const id = nextBatchId("t", [], st(), taken); taken.add(id); ids.push(id); }
    expect(ids).toEqual(["t0001", "t0002", "t0003"]);
  });
  it("ignores unrelated folders", () => { expect(nextBatchId("b", ["pilot1", "b0002x"], st())).toBe("b0001"); });
});

describe("batch selection does not write state", () => {
  it("excludes conflicting/finished products but leaves state byte-identical", () => {
    const state = st({ 1: p("b0001", "imported"), 2: p("b0001", "rejected") });
    const before = JSON.stringify(state);
    const queue = [1, 2, 3, 4].map(productId => ({ productId, source: { conflict: productId === 3 } }));
    const pool = selectEligible(queue, state, 3, s => (s.conflict ? "противоречие" : null));
    expect(pool.map(q => q.productId)).toEqual([2, 4]);
    expect(JSON.stringify(state)).toBe(before);
    expect(state.products[3]).toBeUndefined(); // a conflicting product is NOT recorded as skipped
  });
});

describe("state consistency and resume", () => {
  it("a consistent batch has no problems", () => {
    expect(checkConsistency(st({ 1: p("t0001") }), [batch("t0001", [1], { writer: { batchId: "t0001", items: [{ productId: 1 }] } })])).toEqual([]);
  });
  it("reports a wrong batchId, a mismatching writer.json, a foreign product and a state pointing nowhere", () => {
    const b = batch("t0001", [1], { writer: { batchId: "b0006", items: [{ productId: 2 }] }, output: { batchId: "t0001", items: [{ productId: 7 }] } });
    const out = checkConsistency(st({ 1: p("t0001"), 5: p("b0099") }), [b]).join("\n");
    expect(out).toContain("writer.json е с batchId b0006");
    expect(out).toContain("writer.json не съвпада");
    expect(out).toContain("чужд продукт 7");
    expect(out).toContain("липсваща партида b0099");
  });
  it("a product retried in a later batch is consistent; a skipped one with no batch too", () => {
    const state = st({ 1: p("b0002", "batched"), 2: p("", "skipped") });
    expect(checkConsistency(state, [batch("b0001", [1, 2]), batch("b0002", [1])])).toEqual([]);
  });
  it("a rejection in review.json that state does not know about is flagged, then repaired without touching finished products", () => {
    const review = { batchId: "t0001", decisions: [{ productId: 1, decision: "reject", cause: "generator", reasons: ["лошо"] }, { productId: 2, decision: "approve" }, { productId: 3, decision: "reject", reasons: ["x"] }] };
    const files = [batch("t0001", [1, 2, 3], { review })];
    const state = st({ 1: p("t0001", "generated"), 2: p("t0001", "generated"), 3: p("t0001", "imported") });
    expect(checkConsistency(state, files).join()).toContain("продукт 1 е отхвърлен");
    expect(applyReviews(state, files)).toBe(2);
    expect(state.products[1]).toMatchObject({ status: "rejected", note: "[generator] лошо" });
    expect(state.products[2].status).toBe("approved");
    expect(state.products[3].status).toBe("imported"); // already imported: never overwritten
    expect(applyReviews(state, files)).toBe(0); // idempotent
    expect(checkConsistency(state, files)).toEqual([]);
  });
  it("crash between writing a batch folder and saving state: orphans are re-registered once", () => {
    const state = st({ 1: p("b0001") });
    const files = [batch("b0001", [1]), batch("b0002", [2, 3])];
    expect(adoptOrphans(state, files)).toEqual([2, 3]);
    expect(state.products[2]).toMatchObject({ batch: "b0002", status: "batched" });
    expect(adoptOrphans(state, files)).toEqual([]);
  });
  it("interruption mid-import keeps every finished product and the resume does not redo it", async () => {
    const log = { results: {} as Record<string, { result: string; at: string }> }; const seen: number[] = [];
    const run = (fail: number | null) => runCheckpointed([1, 2, 3], x => x, log, async n => { if (n === fail) throw new Error("boom"); seen.push(n); log.results[n] = { result: "imported", at: "t" }; }, () => {});
    await expect(run(2)).rejects.toThrow("boom");
    expect(Object.keys(log.results)).toEqual(["1"]);
    await run(null);
    expect(seen).toEqual([1, 2, 3]);
    expect(Object.keys(log.results).sort()).toEqual(["1", "2", "3"]);
  });
});

describe("agent hook reporting", () => {
  const dirs: string[] = [];
  const mk = () => { const w = fs.mkdtempSync(path.join(os.tmpdir(), "joan-work-")); dirs.push(w); return w; };
  afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true }); });
  const write = (w: string, b: string, f: string, v: unknown) => { fs.mkdirSync(path.join(w, "batches", b), { recursive: true }); fs.writeFileSync(path.join(w, "batches", b, f), JSON.stringify(v)); };
  const input = (ids: number[]) => ({ batchId: "t0001", items: ids.map(id => ({ productId: id, source: { name: `Продукт ${id}`, sku: `S${id}` } })) });

  it("attributes the batch to a writer only when exactly one batch is waiting", () => {
    const w = mk(); write(w, "t0001", "input.json", input([1, 2])); write(w, "t0001", "writer.json", {});
    onStart(w, "joan-product-writer", "a1");
    let ev = readEventsRaw(w);
    expect(ev[0]).toMatchObject({ type: "agent_start", role: "generation", batch: "t0001", total: 2 });
    write(w, "b0002", "writer.json", {}); // two are waiting now → no guessing
    onStart(w, "joan-product-writer", "a2");
    ev = readEventsRaw(w);
    expect(ev[1].batch).toBeUndefined();
    expect(ev[1].note).toContain("b0002, t0001");
  });
  it("writer stop reports the result; a writer that wrote nothing is an error, not a success", () => {
    const w = mk(); write(w, "t0001", "input.json", input([1, 2])); write(w, "t0001", "writer.json", {});
    onStart(w, "joan-product-writer", "a1"); onStop(w, "joan-product-writer", "a1");
    expect(readEventsRaw(w).at(-1)).toMatchObject({ type: "agent_stop", ok: false });
    onStart(w, "joan-product-writer", "a3");
    write(w, "t0001", "output.json", { items: [{ productId: 1, confidence: "висока" }, { productId: 2, confidence: "ниска" }] });
    onStop(w, "joan-product-writer", "a3");
    const ev = readEventsRaw(w);
    expect(ev.at(-2)).toMatchObject({ type: "generation_result", batch: "t0001", count: 2, low: 1 });
    expect(ev.at(-1)).toMatchObject({ type: "agent_stop", ok: true });
  });
  it("reviewer stop emits the review result with the rejected product, its sku and reason", () => {
    const w = mk(); write(w, "t0001", "input.json", input([1, 2, 3])); write(w, "t0001", "review-packet.json", {});
    write(w, "t0001", "output.json", { items: [{ productId: 1, confidence: "висока" }, { productId: 2, confidence: "ниска" }, { productId: 3, confidence: "висока" }] });
    onStart(w, "joan-quality-reviewer", "r1");
    write(w, "t0001", "review.json", { decisions: [{ productId: 1, decision: "approve" }, { productId: 2, decision: "approve" }, { productId: 3, decision: "reject", cause: "generator", reasons: ["измислен размер"] }] });
    onStop(w, "joan-quality-reviewer", "r1");
    const r = readEventsRaw(w).find((e: any) => e.type === "review_result");
    expect(r).toMatchObject({ batch: "t0001", approved: 1, drafts: 1, rejected: 1, draftIds: [2] });
    expect(r.rejectedItems[0]).toEqual({ productId: 3, name: "Продукт 3", sku: "S3", cause: "generator", reason: "измислен размер" });
  });
  it("a review.json older than the agent start is not reported as this agent's result", () => {
    const w = mk(); write(w, "t0001", "input.json", input([1])); write(w, "t0001", "review.json", { decisions: [] });
    const old = new Date(Date.now() - 3600_000); fs.utimesSync(path.join(w, "batches/t0001/review.json"), old, old);
    fs.appendFileSync(path.join(w, "events.jsonl"), JSON.stringify({ ts: new Date().toISOString(), type: "agent_start", agent: "joan-quality-reviewer", agent_id: "r9", role: "review", batch: "t0001" }) + "\n");
    onStop(w, "joan-quality-reviewer", "r9");
    expect(readEventsRaw(w).at(-1)).toMatchObject({ type: "agent_stop", ok: false });
    expect(readEventsRaw(w).some((e: any) => e.type === "review_result")).toBe(false);
  });
  it("other agents are reported without a batch and never fail", () => {
    const w = mk(); onStart(w, "joan-final-qa", "q1"); onStop(w, "joan-final-qa", "q1");
    expect(readEventsRaw(w).map((e: any) => e.type)).toEqual(["agent_start", "agent_stop"]);
  });
});

describe("dashboard activity from agent events", () => {
  const T = Date.parse("2026-11-19T12:00:00Z"); const iso = (ms: number) => new Date(ms).toISOString();
  it("shows agent + batch + stage and does not invent a product", () => {
    const a = currentActivity([{ ts: iso(T - 1000), type: "agent_start", agent: "joan-quality-reviewer", agent_id: "r", role: "review", batch: "t0001", total: 3 }], T, () => true);
    expect(a).toMatchObject({ state: "running", who: "joan-quality-reviewer", batch: "t0001" });
    expect(a.step).toContain("рецензира партидата"); expect(a.step).toContain("текущият не е известен"); expect(a.product).toBeUndefined();
  });
  it("an agent that never stopped is shown as interrupted, not running", () => {
    expect(currentActivity([{ ts: iso(T - 30 * 60_000), type: "agent_start", agent: "joan-product-writer", agent_id: "w", role: "generation", batch: "t0001" }], T, () => true).state).toBe("interrupted");
  });
  it("an agent that ended without a result is an error; a normal end is idle", () => {
    const start = { ts: iso(T - 5000), type: "agent_start", agent: "joan-product-writer", agent_id: "w", batch: "t0001" };
    expect(currentActivity([start, { ts: iso(T - 1000), type: "agent_stop", agent: "joan-product-writer", agent_id: "w", ok: false, note: "output.json не е записан от агента" }], T, () => true)).toMatchObject({ state: "error", note: "output.json не е записан от агента" });
    expect(currentActivity([start, { ts: iso(T - 1000), type: "agent_stop", agent: "joan-product-writer", agent_id: "w", ok: true, detail: "3 продукта" }], T, () => true).state).toBe("idle");
  });
});
