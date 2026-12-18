import { describe, it, expect, beforeEach } from "vitest";
import { Coord, sha1, queueClass } from "../scripts/catalog-content/coord";

let c: Coord; let t: number;
beforeEach(() => { c = new Coord(":memory:"); t = 1_000_000; c.registerAgent("claude-1", "claude"); c.registerAgent("codex-1", "codex"); });
const q = () => { c.enqueue(1, "rejected", "h1"); c.enqueue(2, "draft", "h2"); c.enqueue(3, "new", "h3"); };
/** claim product 1 as claude, submit result r1, approve by codex → ready to publish */
const approved = (now = t) => { q(); const [a] = c.claim("claude-1", 1, 60, now); c.submit(1, "claude-1", a.token, "r1", now + 1); expect(c.review(1, "codex-1", "approve", "r1", now + 2).ok).toBe(true); return a; };

describe("catalog coordination", () => {
  it("claims by priority Rejected → Draft → new, no matter who asks", () => {
    q();
    expect(c.claim("codex-1", 1, 60, t).map(x => x.productId)).toEqual([1]);
    expect(c.claim("claude-1", 5, 60, t).map(x => x.productId)).toEqual([2, 3]);
  });
  it("never hands the same product to two agents", () => {
    q(); expect(c.claim("claude-1", 3, 60, t)).toHaveLength(3); expect(c.claim("codex-1", 3, 60, t)).toHaveLength(0);
  });
  it("re-enqueue is idempotent and does not reset a claimed task", () => {
    q(); c.claim("claude-1", 1, 60, t); c.enqueue(1, "rejected", "h1");
    expect(c.claim("codex-1", 1, 60, t).map(x => x.productId)).toEqual([2]);
  });
  it("expired lease is reclaimed; the old owner's token is fenced out", () => {
    q(); const [old] = c.claim("claude-1", 1, 60, t);
    const re = c.claim("codex-1", 3, 60, t + 61_000).find(x => x.productId === 1)!;
    expect(re.attempts).toBe(2);
    expect(c.heartbeatTask(1, "claude-1", old.token, 60, t + 62_000)).toBe(false);
    expect(c.submit(1, "claude-1", old.token, "r1", t + 62_000)).toBe(false);
  });
  it("heartbeat extends the lease", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t);
    expect(c.heartbeatTask(1, "claude-1", a.token, 60, t + 50_000)).toBe(true);
    expect(c.claim("codex-1", 1, 60, t + 90_000).map(x => x.productId)).toEqual([2]);
  });

  // ---- regressions from Codex's independent audit ----
  it("REG1: cannot publish without independent QA (claimed / submitted / self-approved)", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 1)).toMatchObject({ ok: false, reason: "not_approved" });
    c.submit(1, "claude-1", a.token, "r1", t + 2);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 3)).toMatchObject({ ok: false, reason: "not_approved" });
    expect(c.review(1, "claude-1", "approve", "r1", t + 4)).toMatchObject({ ok: false, reason: "self_review" });
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 5).ok).toBe(false);
  });
  it("REG2: approved publish with a wrong/foreign token is refused (also for the reviewer)", () => {
    const a = approved();
    for (const [ag, tok] of [["claude-1", "forged"], ["codex-1", a.token], ["codex-1", "forged"], ["claude-1", ""]] as const)
      expect(c.beginPublish(1, ag, tok, "h1", "r1", t + 10)).toMatchObject({ ok: false, reason: "not_owner_or_lease_expired" });
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10).ok).toBe(true);
  });
  it("REG3: finishPublish needs the same owner AND token AND live lease", () => {
    const a = approved(); c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.finishPublish(1, "claude-1", "forged", t + 11)).toBe(false);
    expect(c.finishPublish(1, "codex-1", a.token, t + 11)).toBe(false);
    expect(c.finishPublish(1, "claude-1", a.token, t + 10 + 200_000)).toBe(false); // lease (120 s) expired
    expect(c.status().published ?? 0).toBe(0);
    expect(c.finishPublish(1, "claude-1", a.token, t + 12)).toBe(true);
  });
  it("an approval lapses when its lease expires; the old owner cannot publish afterwards", () => {
    const a = approved(); const re = c.claim("codex-1", 1, 60, t + 1_000_000); // approval lease is 900 s
    expect(re.map(x => x.productId)).toEqual([1]);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 1_000_001).ok).toBe(false);
  });
  it("review/publish are bound to the exact result: a changed result needs a new approval", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t); c.submit(1, "claude-1", a.token, "r1", t + 1);
    expect(c.review(1, "codex-1", "approve", "OTHER", t + 2)).toMatchObject({ ok: false, reason: "stale_result" });
    c.review(1, "codex-1", "approve", "r1", t + 2);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r2", t + 3)).toMatchObject({ ok: false, reason: "stale_result" });
  });
  it("a rejected result goes back to the queue and its token dies", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t); c.submit(1, "claude-1", a.token, "r1", t + 1);
    c.review(1, "codex-1", "reject", "r1", t + 2, "bad");
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 3).ok).toBe(false);
    expect(c.claim("codex-1", 1, 60, t + 4)[0].productId).toBe(1);
  });
  it("assertPublishing (the importer's per-write gate) is false until begin-publish, and for any other token/result", () => {
    const a = approved();
    expect(c.assertPublishing(1, "claude-1", a.token, "r1", t + 10)).toBe(false);
    c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.assertPublishing(1, "claude-1", a.token, "r1", t + 11)).toBe(true);
    expect(c.assertPublishing(1, "claude-1", "forged", "r1", t + 11)).toBe(false);
    expect(c.assertPublishing(1, "claude-1", a.token, "r2", t + 11)).toBe(false);
    expect(c.assertPublishing(1, "claude-1", a.token, "r1", t + 500_000)).toBe(false); // lease expired
  });

  it("abortPublish (DB write rolled back) returns the product to the queue; a forged abort does nothing", () => {
    const a = approved(); c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.abortPublish(1, "claude-1", "forged", t + 11)).toBe(false);
    expect(c.abortPublish(1, "claude-1", a.token, t + 11)).toBe(true);
    expect(c.status().queued).toBe(3);
  });
  it("sha1 is stable regardless of key order", () => { expect(sha1({ a: 1, b: [2] })).toBe(sha1({ b: [2], a: 1 })); });
  it("REG4: unregistered agents cannot claim, review or publish", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t); c.submit(1, "claude-1", a.token, "r1", t + 1);
    expect(c.review(1, "ghost", "approve", "r1", t + 2)).toMatchObject({ ok: false, reason: "unknown_agent" });
    expect(c.claim("ghost", 1, 60, t + 3)).toEqual([]);
  });
  it("REG5: empty digests are refused (submit, review, publish)", () => {
    q(); const [a] = c.claim("claude-1", 1, 60, t);
    expect(c.submit(1, "claude-1", a.token, "", t + 1)).toBe(false);
    c.submit(1, "claude-1", a.token, "r1", t + 1);
    expect(c.review(1, "codex-1", "approve", "", t + 2).ok).toBe(false);
    c.review(1, "codex-1", "approve", "r1", t + 2);
    expect(c.beginPublish(1, "claude-1", a.token, "", "r1", t + 3).ok).toBe(false);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "", t + 3).ok).toBe(false);
  });
  it("REG6: an old coord.db without result_hash is migrated in place, keeping agents and messages", async () => {
    const { DatabaseSync } = (await import("node:module")).createRequire(import.meta.url)("node:sqlite"), os = await import("node:os"), fs = await import("node:fs"), p = `${os.tmpdir()}/legacy-${Date.now()}.db`;
    const old = new DatabaseSync(p);
    old.exec(`CREATE TABLE agents(id TEXT PRIMARY KEY, kind TEXT NOT NULL, last_seen INTEGER); INSERT INTO agents VALUES('codex-1','codex',1);
      CREATE TABLE tasks(product_id INTEGER PRIMARY KEY, cls TEXT NOT NULL, prio INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued', owner TEXT, token TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, source_hash TEXT NOT NULL, author TEXT, reviewer TEXT, note TEXT, updated INTEGER);
      CREATE TABLE messages(id INTEGER PRIMARY KEY, from_agent TEXT, to_agent TEXT, kind TEXT, body TEXT, at INTEGER); INSERT INTO messages VALUES(1,'codex-1','*','note','{}',1);`);
    old.close();
    const m = new Coord(p); m.registerAgent("claude-1", "claude"); m.enqueue(9, "new", "h");
    const [a] = m.claim("claude-1", 1, 60, t); expect(m.submit(9, "claude-1", a.token, "r", t + 1)).toBe(true);
    expect(m.agents().map(x => x.id)).toContain("codex-1"); expect(m.inbox("claude-1")).toHaveLength(1);
    m.close(); fs.rmSync(p, { force: true });
  });
  it("REG7: a staged draft is its own terminal state, not 'published'; an uncertain commit is quarantined, not requeued", () => {
    const a = approved(); c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.finishPublish(1, "claude-1", a.token, t + 11, "staged")).toBe(true);
    expect(c.status()).toMatchObject({ staged: 1 });
    c.enqueue(4, "new", "h4"); const [b] = c.claim("claude-1", 1, 60, t + 20); expect(b.productId).toBe(2);
    c.submit(2, "claude-1", b.token, "r2", t + 21); c.review(2, "codex-1", "approve", "r2", t + 22); c.beginPublish(2, "claude-1", b.token, "h2", "r2", t + 23);
    expect(c.markUnknown(2, "claude-1", b.token, t + 24)).toBe(true);
    expect(c.abortPublish(2, "claude-1", b.token, t + 25)).toBe(false);
    expect(c.status().publish_unknown).toBe(1);
  });
  it("seed mapping: pipeline state → queue class (finished, in-flight and conflicting products are not queued)", () => {
    expect(["rejected", "validation_failed", "failed"].map(s => queueClass(s))).toEqual(["rejected", "rejected", "rejected"]);
    expect(queueClass("staged_low")).toBe("draft"); expect(queueClass(undefined)).toBe("new");
    for (const s of ["imported", "batched", "generated", "approved", "input_conflict", "skipped"]) expect(queueClass(s)).toBeNull();
  });
  it("REG8: abort after lease expiry is refused; reconcile validates agent and outcome", () => {
    const a = approved(); c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.abortPublish(1, "claude-1", a.token, t + 10 + 200_000)).toBe(false);
    c.claim("codex-1", 1, 60, t + 300_000); expect(c.status().publish_unknown).toBe(1);
    expect(() => c.reconcile(1, "queued", "ghost", t + 300_001)).toThrow();
    expect(() => c.reconcile(1, "bogus" as any, "codex-1", t + 300_001)).toThrow();
    expect(c.status().publish_unknown).toBe(1);
  });
  it("blocks publishing when the source product changed since claim", () => {
    const a = approved();
    expect(c.beginPublish(1, "claude-1", a.token, "CHANGED", "r1", t + 10)).toMatchObject({ ok: false, reason: "source_changed" });
  });
  it("publishes once; a retry is a no-op, not a second write", () => {
    const a = approved();
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10).ok).toBe(true);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 11)).toMatchObject({ ok: false, reason: "already_publishing" });
    c.finishPublish(1, "claude-1", a.token, t + 12);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 13)).toMatchObject({ ok: false, reason: "already_published" });
    expect(c.history(1).map(h => h.event)).toEqual(["claimed", "submitted", "approved", "publish_started", "published"]);
  });
  it("a crash during publishing is never silently re-run: it needs reconcile", () => {
    const a = approved(); c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 10);
    expect(c.claim("codex-1", 5, 60, t + 200_000).map(x => x.productId)).toEqual([2, 3]);
    expect(c.status().publish_unknown).toBe(1);
    expect(c.beginPublish(1, "claude-1", a.token, "h1", "r1", t + 200_001)).toMatchObject({ ok: false, reason: "needs_reconcile" });
    c.reconcile(1, "queued", "codex-1", t + 230_000);
    expect(c.claim("codex-1", 1, 60, t + 231_000).map(x => x.productId)).toEqual([1]);
  });
  it("messages: send, inbox, ack, broadcast, task delegation", () => {
    c.send("claude-1", "codex-1", "task", { productIds: [5] }, t);
    c.send("codex-1", "*", "note", { text: "hi" }, t);
    expect(c.inbox("codex-1").map(m => m.kind)).toEqual(["task"]);
    c.send("claude-1", "*", "note", {}, t); expect(c.inbox("codex-1").map(m => m.kind)).toEqual(["task", "note"]);
    expect(c.inbox("claude-1").map(m => m.kind)).toEqual(["note"]);
    c.ack(c.inbox("codex-1")[0].id, "codex-1", t);
    expect(c.inbox("codex-1").map(m => m.kind)).toEqual(["note"]);
  });
  it("two connections on one file never double-claim", async () => {
    const fs = await import("node:fs"), os = await import("node:os"), p = `${os.tmpdir()}/coord-${Date.now()}.db`;
    const a = new Coord(p), b = new Coord(p); a.registerAgent("claude-1", "claude"); b.registerAgent("codex-1", "codex");
    for (let i = 1; i <= 50; i++) a.enqueue(i, "new", "h");
    const got = [...a.claim("claude-1", 30, 60, t), ...b.claim("codex-1", 30, 60, t), ...a.claim("claude-1", 30, 60, t)].map(x => x.productId);
    expect(new Set(got).size).toBe(got.length); expect(got.length).toBe(50);
    a.close(); b.close(); fs.rmSync(p, { force: true });
  });
});
