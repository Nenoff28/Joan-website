// Pure state/checkpoint helpers for the catalogue pipeline (no I/O), so they can be unit-tested.
export type Status = "batched" | "generated" | "validation_failed" | "approved" | "rejected" | "imported" | "staged_low" | "skipped" | "failed";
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
