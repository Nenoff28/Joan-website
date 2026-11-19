// Pure-JS (no AI, no network) logic for the SubagentStart/SubagentStop hook, importable by tests.
// A batch is attributed to an agent ONLY when the files make it unambiguous; otherwise the agent is reported without a batch.
import fs from "node:fs";
import path from "node:path";

const BATCH = /^[bt]\d{4,}$/;
const rj = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

export const roleOf = agent => agent === "joan-product-writer" ? "generation" : agent === "joan-quality-reviewer" ? "review" : null;
export const STAGE_LABEL = { generation: "генериране", review: "рецензия" };

const batchDirs = work => { try { return fs.readdirSync(path.join(work, "batches")).filter(d => BATCH.test(d)); } catch { return []; } };
const has = (work, b, f) => fs.existsSync(path.join(work, "batches", b, f));

/** Batches that are waiting for this role: writer → writer.json without output.json; reviewer → review-packet.json without review.json. */
export function waitingBatches(work, role) {
  const [need, missing] = role === "generation" ? ["writer.json", "output.json"] : ["review-packet.json", "review.json"];
  return batchDirs(work).filter(b => has(work, b, need) && !has(work, b, missing));
}

export function readEventsRaw(work) {
  try { return fs.readFileSync(path.join(work, "events.jsonl"), "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; }
}
export function emitRaw(work, ev) {
  fs.mkdirSync(work, { recursive: true });
  fs.appendFileSync(path.join(work, "events.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...ev }) + "\n");
}

export function onStart(work, agent, agentId) {
  const role = roleOf(agent);
  const waiting = role ? waitingBatches(work, role) : [];
  const batch = waiting.length === 1 ? waiting[0] : undefined; // 0 or several candidates → do not guess
  const input = batch ? rj(path.join(work, "batches", batch, "input.json")) : null;
  emitRaw(work, { type: "agent_start", agent, agent_id: agentId, role, batch, total: input?.items?.length, ...(role && !batch ? { note: waiting.length ? `чакат ${waiting.length} партиди: ${waiting.join(", ")}` : "няма чакаща партида" } : {}) });
}

export function onStop(work, agent, agentId) {
  const role = roleOf(agent);
  const start = [...readEventsRaw(work)].reverse().find(e => e.type === "agent_start" && e.agent_id === agentId);
  const since = start ? Date.parse(start.ts) : 0;
  let batch = start?.batch;
  const resultFile = role === "generation" ? "output.json" : "review.json";
  if (role && !batch) { // attribute by evidence: exactly one batch whose result file was written after the agent started
    const fresh = batchDirs(work).filter(b => mtime(path.join(work, "batches", b, resultFile)) >= since);
    if (fresh.length === 1) batch = fresh[0];
  }
  if (!role || !batch) { emitRaw(work, { type: "agent_stop", agent, agent_id: agentId, role, batch, ok: true }); return; }
  const dir = path.join(work, "batches", batch);
  const input = rj(path.join(dir, "input.json"));
  const names = new Map((input?.items ?? []).map(i => [i.productId, { name: i.source?.name, sku: i.source?.sku }]));
  const file = rj(path.join(dir, resultFile));
  const written = file && mtime(path.join(dir, resultFile)) >= since;
  if (!written) { emitRaw(work, { type: "agent_stop", agent, agent_id: agentId, role, batch, ok: false, note: `${resultFile} не е записан от агента` }); return; }
  if (role === "generation") {
    const items = file.items ?? [];
    const low = items.filter(i => i.confidence === "ниска").length;
    emitRaw(work, { type: "generation_result", batch, agent, count: items.length, expected: input?.items?.length, low });
    emitRaw(work, { type: "agent_stop", agent, agent_id: agentId, role, batch, ok: true, detail: `${items.length} продукта, ${low} с ниска увереност` });
    return;
  }
  const output = rj(path.join(dir, "output.json"));
  const conf = new Map((output?.items ?? []).map(i => [i.productId, i.confidence]));
  const decisions = file.decisions ?? [];
  const rejected = decisions.filter(d => d.decision !== "approve");
  const drafts = decisions.filter(d => d.decision === "approve" && conf.get(d.productId) === "ниска");
  emitRaw(work, {
    type: "review_result", batch, agent, approved: decisions.length - rejected.length - drafts.length, drafts: drafts.length, rejected: rejected.length,
    rejectedItems: rejected.slice(0, 20).map(d => ({ productId: d.productId, ...names.get(d.productId), cause: d.cause, reason: String((d.reasons ?? [])[0] ?? "").slice(0, 240) })),
    draftIds: drafts.slice(0, 20).map(d => d.productId),
  });
  emitRaw(work, { type: "agent_stop", agent, agent_id: agentId, role, batch, ok: true, detail: `одобрени ${decisions.length - rejected.length}, отхвърлени ${rejected.length}` });
}
