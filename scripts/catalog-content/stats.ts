/** Pure statistics for the read-only dashboard: unique products, derived only from audit summary + queue + state.json + import.json files. */
export type Summary = { at?: string; totalProducts?: number; eligible?: number; skippedByReason?: Record<string, number> };
type St = { status: string; batch?: string; note?: string };

const NOT_PUBLISHED = ["архивиран", "непубликуван/скрит", "липсва основна категория", "основната категория е скрита/архивирана"];
const EXCLUDED = (r: string) => r.startsWith("Баня") || r.startsWith("изключена категория");
const READY_BEFORE = ["всички полета са валидни", "вече обработен (AI published)", "ръчно редактиран от администратор"];
const REJECTED = ["rejected", "validation_failed", "failed", "skipped"];
const IN_FLIGHT = ["batched", "generated", "approved"];

export function computeStats(summary: Summary | null, queueIds: Set<number> | null, state: Record<string, St>, imported: Map<number, string>) {
  const warnings: string[] = [];
  if (!summary?.skippedByReason || summary.totalProducts == null || !queueIds) return { confirmed: false as const, warnings: ["Няма потвърдени данни: липсва .catalog-work/audit (summary.json / queue.jsonl)"] };
  const sum = (pred: (r: string) => boolean) => Object.entries(summary.skippedByReason!).filter(([r]) => pred(r)).reduce((a, [, n]) => a + n, 0);
  const unknown = Object.keys(summary.skippedByReason).filter(r => !NOT_PUBLISHED.includes(r) && !EXCLUDED(r) && !READY_BEFORE.includes(r));
  const adminDrafts = sum(r => r.startsWith("чакаща чернова"));
  for (const r of unknown) if (!r.startsWith("чакаща чернова")) warnings.push(`Непозната причина в одита: „${r}“ (${summary.skippedByReason[r]})`);
  const published = summary.totalProducts - sum(r => NOT_PUBLISHED.includes(r));
  const excludedBath = sum(EXCLUDED);
  const eligible = published - excludedBath;
  const readyBefore = sum(r => READY_BEFORE.includes(r));
  if (queueIds.size !== summary.eligible) warnings.push(`queue.jsonl (${queueIds.size}) ≠ summary.eligible (${summary.eligible})`);
  if (eligible !== queueIds.size + readyBefore + adminDrafts) warnings.push(`Одитът не се събира: допустими ${eligible} ≠ опашка ${queueIds.size} + готови ${readyBefore} + чернови в админа ${adminDrafts}`);

  let success = 0, drafts = 0, rejected = 0, conflicts = 0, inFlight = 0, outside = 0, stateImp = 0, stateLow = 0;
  for (const [id, s] of Object.entries(state)) {
    if (!queueIds.has(+id)) { outside++; continue; }
    if (s.status === "imported") { stateImp++; if (imported.get(+id) === "imported") success++; }
    else if (s.status === "staged_low") { stateLow++; drafts++; }
    else if (REJECTED.includes(s.status)) { rejected++; if (s.status === "skipped" && s.note?.startsWith("конфликт")) conflicts++; }
    else if (IN_FLIGHT.includes(s.status)) inFlight++;
  }
  if (outside) warnings.push(`${outside} продукта в state.json не са в опашката от одита (одитът може да е остарял)`);
  if (stateImp !== success) warnings.push(`state.json: ${stateImp} „imported“, но само ${success} са потвърдени в import.json на партидата им`);
  const importLow = [...imported.entries()].filter(([id, r]) => r === "staged_low" && state[id]?.status === "staged_low").length;
  if (importLow !== stateLow) warnings.push(`state.json: ${stateLow} чернови, import.json потвърждава ${importLow} (останалите чакат запис)`);

  const pendingAuto = queueIds.size - success - drafts - rejected; // untouched + in flight
  const done = readyBefore + success;
  return { confirmed: true as const, auditAt: summary.at, warnings, published, eligible, readyBefore, success, drafts, rejected, conflicts, inFlight, pendingAuto,
    remaining: queueIds.size - success, manual: drafts + rejected, percent: eligible ? Math.round((done / eligible) * 1000) / 10 : null, done, adminDrafts };
}
