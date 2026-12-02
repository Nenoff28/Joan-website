// Pure state/checkpoint helpers for the catalogue pipeline (no I/O), so they can be unit-tested.
export type Status = "batched" | "generated" | "validation_failed" | "approved" | "rejected" | "imported" | "staged_low" | "skipped" | "failed" | "input_conflict";
export type ProductState = { status: Status; batch: string; attempts: number; note?: string; at: string };
export type State = { products: Record<string, ProductState> };
export type ImportLog = { results: Record<string, { result: string; detail?: string; fields?: string[]; at: string }> };

export const setStatus = (state: State, id: number, patch: Partial<ProductState>, at = new Date().toISOString()) => {
  const prev = state.products[id] ?? { status: "batched" as const, batch: "", attempts: 0, at };
  state.products[id] = { ...prev, ...patch, at };
};

/** Only never-processed products and retryable failures (within the attempt limit) may be generated again. */
export const canGenerate = (s: ProductState | undefined, maxAttempts: number) =>
  !s || ((["rejected", "validation_failed", "failed"].includes(s.status) || (s.status === "skipped" && !!s.note?.startsWith("конфликт"))) && s.attempts < maxAttempts);

/** A product the importer already finished (live or staged draft) is never written again. */
export const isDone = (log: ImportLog, pid: number) => ["imported", "staged_low"].includes(log.results[pid]?.result ?? "");

/**
 * Runs `handle` for each item that is not done yet and persists state/log after EVERY item,
 * whatever way the handler ends (return, early return or throw) — so an interruption loses nothing.
 */
export async function runCheckpointed<T>(items: T[], idOf: (t: T) => number, log: ImportLog, handle: (t: T) => Promise<void>, save: () => void, onDone: (pid: number) => void = () => {}, hooks: { start?: (pid: number, index: number, total: number) => void; end?: (pid: number, index: number, total: number) => void } = {}) {
  let index = 0;
  for (const item of items) {
    const pid = idOf(item);
    index++;
    if (isDone(log, pid)) { onDone(pid); continue; }
    hooks.start?.(pid, index, items.length);
    try { await handle(item); } finally { save(); hooks.end?.(pid, index, items.length); }
  }
}

// ---------- batch identity ----------
/** b = real batches, t = test batches. The two sequences never share a number or a name. */
export type BatchKind = "b" | "t";
export const BATCH_ID = /^([bt])(\d{4,})$/;
export const isBatchId = (s: string) => BATCH_ID.test(s);

/** Next free id of a kind: above every existing directory AND every batch the state file refers to, so an id is never reused (even if a folder was removed). */
export function nextBatchId(kind: BatchKind, dirs: string[], state: State, taken: Iterable<string> = []): string {
  const used = new Set<string>([...dirs, ...taken, ...Object.values(state.products).map(p => p.batch)]);
  let max = 0;
  used.forEach(id => { const m = BATCH_ID.exec(id); if (m && m[1] === kind) max = Math.max(max, Number(m[2])); });
  return `${kind}${String(max + 1).padStart(4, "0")}`;
}

// ---------- consistency ----------
export type BatchFiles = {
  id: string;
  input?: { batchId?: string; items?: Array<{ productId: number }> };
  writer?: { batchId?: string; items?: Array<{ productId: number }> };
  output?: { batchId?: string; items?: Array<{ productId: number }> };
  validation?: { batchId?: string; results?: Array<{ productId: number }> };
  review?: { batchId?: string; decisions?: Array<{ productId: number; decision: string; reasons?: string[]; cause?: string }> };
};

/** Read-only check that state.json and every file of every batch agree. Returns human-readable problems (empty = consistent). */
export function checkConsistency(state: State, batches: BatchFiles[]): string[] {
  const problems: string[] = [];
  const byId = new Map(batches.map(b => [b.id, b]));
  const inputIds = (b?: BatchFiles) => new Set((b?.input?.items ?? []).map(i => i.productId));
  for (const b of batches) {
    if (!isBatchId(b.id)) { problems.push(`${b.id}: невалидно име на партида`); continue; }
    if (!b.input) { problems.push(`${b.id}: липсва input.json`); continue; }
    for (const [name, f] of [["input", b.input], ["writer", b.writer], ["output", b.output], ["validation", b.validation], ["review", b.review]] as const) if (f && f.batchId !== b.id) problems.push(`${b.id}: ${name}.json е с batchId ${f.batchId ?? "—"}`);
    const ids = inputIds(b);
    if (ids.size !== (b.input.items ?? []).length) problems.push(`${b.id}: повтарящи се продукти в input.json`);
    if (b.writer) { const w = new Set((b.writer.items ?? []).map(i => i.productId)); if (w.size !== ids.size || Array.from(ids).some(i => !w.has(i))) problems.push(`${b.id}: writer.json не съвпада с input.json`); }
    for (const [name, list] of [["output", b.output?.items], ["validation", b.validation?.results], ["review", b.review?.decisions]] as const) for (const x of list ?? []) if (!ids.has(Number(x.productId))) problems.push(`${b.id}: ${name}.json съдържа чужд продукт ${x.productId}`);
    for (const pid of Array.from(ids)) { // state must point to this batch, or to a later retry batch that really contains the product
      const s = state.products[pid];
      if (!s) { problems.push(`${b.id}: продукт ${pid} няма запис в state.json`); continue; }
      if (s.status !== "skipped" && s.batch !== b.id && !inputIds(byId.get(s.batch)).has(pid)) problems.push(`${b.id}: продукт ${pid} сочи към ${s.batch || "—"}, която не го съдържа`);
    }
    // a decision already written by the reviewer must be reflected in state (rejections drive retries)
    for (const d of b.review?.decisions ?? []) {
      const s = state.products[d.productId];
      if (s?.batch === b.id && d.decision === "reject" && s.status === "generated") problems.push(`${b.id}: продукт ${d.productId} е отхвърлен в review.json, но state е „generated“`);
    }
  }
  for (const [pid, s] of Object.entries(state.products)) if (isBatchId(s.batch) && !byId.has(s.batch)) problems.push(`state: продукт ${pid} сочи към липсваща партида ${s.batch}`);
  return problems;
}

/** Re-registers products of batch folders that have no state record (a crash between writing the folder and saving state). Returns the repaired product ids. */
export function adoptOrphans(state: State, batches: BatchFiles[], at = new Date().toISOString()): number[] {
  const adopted: number[] = [];
  for (const b of batches) for (const i of b.input?.items ?? []) if (!state.products[i.productId]) { setStatus(state, i.productId, { status: "batched", batch: b.id, attempts: 1 }, at); adopted.push(i.productId); }
  return adopted;
}

/** Copies reviewer decisions into state: approvals stay approved, rejections become retryable with their reasons. Does not touch finished products. */
export function applyReviews(state: State, batches: BatchFiles[]): number {
  let changed = 0;
  for (const b of batches) for (const dec of b.review?.decisions ?? []) {
    const s = state.products[dec.productId];
    if (s?.batch !== b.id || !["generated", "rejected", "validation_failed"].includes(s.status)) continue;
    if (dec.decision !== "approve" && dec.cause === "input") { setStatus(state, dec.productId, { status: "input_conflict", note: (dec.reasons ?? []).join("; ") }); changed++; continue; } // contradictory source data: manual review, never regenerated
    if (dec.decision === "approve") { if (s.status === "generated") { setStatus(state, dec.productId, { status: "approved" }); changed++; } continue; }
    const reasons = (dec.reasons ?? []).filter(r => !s.note?.includes(r)).map(r => dec.cause ? `[${dec.cause}] ${r}` : r);
    if (reasons.length || s.status === "generated") { setStatus(state, dec.productId, { status: s.status === "validation_failed" ? "validation_failed" : "rejected", note: [s.note, ...reasons].filter(Boolean).join("; ") }); changed++; }
  }
  return changed;
}

/** Pure selection of products that may be batched: retryable/new per state and without contradicting source data. Never writes to state. */
export function selectEligible<T extends { productId: number; source: unknown }>(queue: T[], state: State, maxAttempts: number, conflictOf: (source: T["source"]) => string | null | undefined): T[] {
  return queue.filter(q => canGenerate(state.products[q.productId], maxAttempts) && !conflictOf(q.source));
}
