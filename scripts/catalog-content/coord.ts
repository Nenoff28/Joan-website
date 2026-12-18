// Shared work queue + mailbox for parallel agents (Claude Code, Codex). One SQLite file, every mutation in BEGIN IMMEDIATE,
// so cross-process claims are atomic. No product data here: only ids, hashes, ownership and messages.
import { createRequire } from "node:module";
import type { DatabaseSync as DB } from "node:sqlite";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite"); // require: vite/vitest cannot resolve the node:sqlite specifier
import { randomUUID, createHash } from "node:crypto";

/** Stable content hash (sorted keys) for source rows and generated results. */
export const sha1 = (x: unknown) => createHash("sha1").update(JSON.stringify(x, (_k, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)).digest("hex");

/** Pipeline state.json status → queue class; null = do not queue (done, being processed, or needs a human). */
export const queueClass = (status?: string): Cls | null => !status ? "new" : ["rejected", "validation_failed", "failed"].includes(status) ? "rejected" : status === "staged_low" ? "draft" : null;

export type Cls = "rejected" | "draft" | "new";
const PRIO: Record<Cls, number> = { rejected: 0, draft: 1, new: 2 }; // equal for every agent
type Row = { product_id: number; cls: Cls; status: string; owner: string | null; token: string | null; lease_until: number | null; attempts: number; source_hash: string; author: string | null; reviewer: string | null; result_hash: string | null };
export type Claim = { productId: number; cls: Cls; token: string; attempts: number; sourceHash: string };

export class Coord {
  private db: DB;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY, kind TEXT NOT NULL, last_seen INTEGER);
      CREATE TABLE IF NOT EXISTS tasks(product_id INTEGER PRIMARY KEY, cls TEXT NOT NULL, prio INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
        owner TEXT, token TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, source_hash TEXT NOT NULL, author TEXT, reviewer TEXT, result_hash TEXT, note TEXT, updated INTEGER);
      CREATE INDEX IF NOT EXISTS tasks_q ON tasks(status, prio, product_id);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, product_id INTEGER, agent TEXT, event TEXT, at INTEGER, detail TEXT);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, from_agent TEXT, to_agent TEXT, kind TEXT, body TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS acks(message_id INTEGER, agent TEXT, at INTEGER, PRIMARY KEY(message_id, agent));`);
    // non-destructive migration of files created by older versions
    const cols = (this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(x => x.name);
    if (!cols.includes("result_hash")) this.db.exec("ALTER TABLE tasks ADD COLUMN result_hash TEXT");
  }
  close() { this.db.close(); }
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  private known(agent: string) { return !!this.db.prepare("SELECT 1 FROM agents WHERE id=?").get(agent); }
  private get(pid: number) { return this.db.prepare("SELECT * FROM tasks WHERE product_id=?").get(pid) as Row | undefined; }
  private ev(pid: number, agent: string, event: string, at: number, detail = "") { this.db.prepare("INSERT INTO events(product_id,agent,event,at,detail) VALUES(?,?,?,?,?)").run(pid, agent, event, at, detail); }
  private upd(pid: number, f: Record<string, unknown>) { const k = Object.keys(f); this.db.prepare(`UPDATE tasks SET ${k.map(x => `${x}=?`).join(",")} WHERE product_id=?`).run(...(k.map(x => f[x]) as any[]), pid); }

  registerAgent(id: string, kind: string, now = Date.now()) { this.db.prepare("INSERT INTO agents VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen").run(id, kind, now); }
  agentSeen(id: string, now = Date.now()) { this.db.prepare("UPDATE agents SET last_seen=? WHERE id=?").run(now, id); }
  agents() { return this.db.prepare("SELECT id,kind,last_seen FROM agents ORDER BY id").all() as { id: string; kind: string; last_seen: number }[]; }

  /** Idempotent. Never touches a task that is being worked on or finished; a changed hash only refreshes an idle task. */
  enqueue(pid: number, cls: Cls, sourceHash: string, now = Date.now()) {
    this.tx(() => {
      const t = this.get(pid);
      if (!t) this.db.prepare("INSERT INTO tasks(product_id,cls,prio,source_hash,updated) VALUES(?,?,?,?,?)").run(pid, cls, PRIO[cls], sourceHash, now);
      else if (t.status === "queued") this.upd(pid, { cls, prio: PRIO[cls], source_hash: sourceHash, updated: now });
    });
  }

  /** Atomic claim of up to n products in global priority order. Also recovers expired leases. */
  claim(agent: string, n: number, leaseSec: number, now = Date.now(), accept: (pid: number) => boolean = () => true): Claim[] {
    return this.tx(() => {
      for (const t of this.db.prepare("SELECT * FROM tasks WHERE status IN ('claimed','approved','publishing') AND lease_until<?").all(now) as Row[]) {
        if (t.status === "claimed" || t.status === "approved") { this.upd(t.product_id, { status: "queued", owner: null, token: null, lease_until: null, updated: now }); this.ev(t.product_id, t.owner ?? "", t.status === "approved" ? "approval_expired" : "lease_expired", now); }
        else { this.upd(t.product_id, { status: "publish_unknown", lease_until: null, updated: now }); this.ev(t.product_id, t.owner ?? "", "publish_unknown", now); }
      }
      if (!this.known(agent)) return [];
      this.agentSeen(agent, now);
      const rows = (this.db.prepare("SELECT * FROM tasks WHERE status='queued' ORDER BY prio, product_id").all() as Row[]).filter(r => accept(r.product_id)).slice(0, n); // accept: caller-side eligibility (e.g. enough facts); skipped products stay queued
      return rows.map(r => {
        const token = randomUUID();
        this.upd(r.product_id, { status: "claimed", owner: agent, token, lease_until: now + leaseSec * 1000, attempts: r.attempts + 1, updated: now });
        this.ev(r.product_id, agent, "claimed", now);
        return { productId: r.product_id, cls: r.cls, token, attempts: r.attempts + 1, sourceHash: r.source_hash };
      });
    });
  }

  private mine(t: Row | undefined, agent: string, token: string, now: number) {
    return !!t && t.owner === agent && t.token === token && ["claimed", "approved", "publishing"].includes(t.status) && (t.lease_until ?? 0) >= now;
  }
  heartbeatTask(pid: number, agent: string, token: string, leaseSec: number, now = Date.now()) {
    return this.tx(() => { const t = this.get(pid); if (!this.mine(t, agent, token, now)) return false; this.upd(pid, { lease_until: now + leaseSec * 1000 }); this.agentSeen(agent, now); return true; });
  }
  /** Work finished by the author, bound to the exact result (hash); waits for a DIFFERENT agent to verify. */
  submit(pid: number, agent: string, token: string, resultHash: string, now = Date.now()) {
    return this.tx(() => { const t = this.get(pid); if (!resultHash || !this.known(agent) || !this.mine(t, agent, token, now) || t!.status !== "claimed") return false; this.upd(pid, { status: "submitted", author: agent, result_hash: resultHash, lease_until: null, updated: now }); this.ev(pid, agent, "submitted", now, resultHash); return true; });
  }
  /** Independent QA: reviewer must differ from the author and must have seen the CURRENT result. Approval carries a lease; the author keeps the token. */
  review(pid: number, agent: string, verdict: "approve" | "reject", resultHash: string, now = Date.now(), note = "", leaseSec = 900) {
    return this.tx(() => {
      const t = this.get(pid);
      if (!this.known(agent)) return { ok: false, reason: "unknown_agent" };
      if (!resultHash) return { ok: false, reason: "empty_hash" };
      if (!t || t.status !== "submitted") return { ok: false, reason: "not_submitted" };
      if (t.author === agent) return { ok: false, reason: "self_review" };
      if (t.result_hash !== resultHash) return { ok: false, reason: "stale_result" };
      if (verdict === "approve") this.upd(pid, { status: "approved", reviewer: agent, lease_until: now + leaseSec * 1000, updated: now });
      else this.upd(pid, { status: "queued", owner: null, token: null, reviewer: agent, note, updated: now });
      this.ev(pid, agent, verdict === "approve" ? "approved" : "rejected", now, note);
      return { ok: true };
    });
  }

  /** The only door to a production-affecting write: approved by another agent, same owner+token, live lease, same result, unchanged source. */
  beginPublish(pid: number, agent: string, token: string, currentSourceHash: string, resultHash: string, now = Date.now(), leaseSec = 120): { ok: boolean; reason?: string } {
    return this.tx(() => {
      const t = this.get(pid);
      if (!t) return { ok: false, reason: "unknown" };
      if (!currentSourceHash || !resultHash || !this.known(agent)) return { ok: false, reason: "empty_hash_or_unknown_agent" };
      if (t.status === "published" || t.status === "staged") return { ok: false, reason: "already_published" };
      if (t.status === "publishing") return { ok: false, reason: "already_publishing" };
      if (t.status === "publish_unknown") return { ok: false, reason: "needs_reconcile" };
      if (t.status !== "approved" || !t.reviewer || t.reviewer === t.author) return { ok: false, reason: "not_approved" };
      if (!this.mine(t, agent, token, now) || agent !== t.author) return { ok: false, reason: "not_owner_or_lease_expired" };
      if (t.result_hash !== resultHash) return { ok: false, reason: "stale_result" };
      if (t.source_hash !== currentSourceHash) { this.ev(pid, agent, "source_changed", now); return { ok: false, reason: "source_changed" }; }
      this.upd(pid, { status: "publishing", lease_until: now + leaseSec * 1000, updated: now });
      this.ev(pid, agent, "publish_started", now);
      return { ok: true };
    });
  }
  /** Read-only gate the importer calls right before EVERY database write. */
  assertPublishing(pid: number, agent: string, token: string, resultHash: string, now = Date.now()) {
    const t = this.get(pid);
    return !!t && t.status === "publishing" && this.mine(t, agent, token, now) && t.result_hash === resultHash;
  }
  finishPublish(pid: number, agent: string, token: string, now = Date.now(), outcome: "published" | "staged" = "published") {
    return this.tx(() => { const t = this.get(pid); if (!t || t.status !== "publishing" || !this.mine(t, agent, token, now)) return false; this.upd(pid, { status: outcome, lease_until: null, updated: now }); this.ev(pid, agent, outcome, now); return true; });
  }
  /** COMMIT outcome not known (connection lost): quarantine for reconcile instead of requeue. */
  markUnknown(pid: number, agent: string, token: string, now = Date.now()) {
    return this.tx(() => { const t = this.get(pid); if (!t || t.status !== "publishing" || t.owner !== agent || t.token !== token) return false; this.upd(pid, { status: "publish_unknown", lease_until: null, updated: now }); this.ev(pid, agent, "publish_unknown", now); return true; });
  }
  /** The DB write was rolled back / never happened (known by the importer): the product returns to the queue. */
  abortPublish(pid: number, agent: string, token: string, now = Date.now()) {
    return this.tx(() => { const t = this.get(pid); if (!t || t.status !== "publishing" || t.owner !== agent || t.token !== token || (t.lease_until ?? 0) < now) return false; this.upd(pid, { status: "queued", owner: null, token: null, lease_until: null, updated: now }); this.ev(pid, agent, "publish_aborted", now); return true; }); // after lease expiry the write may have happened: the sweep quarantines it
  }
  /** Human/agent decision after a publish that may or may not have reached the DB (checked against the DB by the caller). */
  reconcile(pid: number, outcome: "queued" | "published", agent: string, now = Date.now()) {
    this.tx(() => {
      if (!this.known(agent) || (outcome !== "queued" && outcome !== "published")) throw new Error("reconcile: unknown agent or invalid outcome");
      const t = this.get(pid); if (!t || t.status !== "publish_unknown") return;
      this.upd(pid, outcome === "published" ? { status: "published", updated: now } : { status: "queued", owner: null, token: null, updated: now });
      this.ev(pid, agent, `reconciled_${outcome}`, now);
    });
  }
  history(pid: number) { return this.db.prepare("SELECT event,agent,at,detail FROM events WHERE product_id=? ORDER BY id").all(pid) as { event: string; agent: string; at: number; detail: string }[]; }
  status() { const o: Record<string, number> = {}; for (const r of this.db.prepare("SELECT status, COUNT(*) n FROM tasks GROUP BY status").all() as any[]) o[r.status] = Number(r.n); return o; }
  byAgent() { return this.db.prepare("SELECT agent, event, COUNT(*) n FROM events WHERE event IN ('claimed','submitted','approved','published') GROUP BY agent, event").all() as { agent: string; event: string; n: number }[]; }

  // ---- mailbox: "*" = broadcast. Tasks for another agent are messages of kind "task" ----
  send(from: string, to: string, kind: string, body: unknown, now = Date.now()) {
    return Number(this.db.prepare("INSERT INTO messages(from_agent,to_agent,kind,body,at) VALUES(?,?,?,?,?)").run(from, to, kind, JSON.stringify(body), now).lastInsertRowid);
  }
  inbox(agent: string) {
    return this.db.prepare(`SELECT id,from_agent,to_agent,kind,body,at FROM messages m WHERE (to_agent=? OR to_agent='*') AND from_agent<>? AND NOT EXISTS(SELECT 1 FROM acks a WHERE a.message_id=m.id AND a.agent=?) ORDER BY id`).all(agent, agent, agent) as { id: number; from_agent: string; to_agent: string; kind: string; body: string; at: number }[];
  }
  ack(id: number, agent: string, now = Date.now()) { this.db.prepare("INSERT OR IGNORE INTO acks VALUES(?,?,?)").run(id, agent, now); }
}
