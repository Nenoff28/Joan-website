import { bathCategoryIds, bathNamedOutsideTree, fieldProblems, type CategoryRow, type ProductRow } from "./rules";
import type { Item, Store } from "./manual";

export const currentStatuses = ["ready", "imported", "manual", "draft", "rejected", "skipped", "processing", "unprocessed"] as const;
export const isComplete = (status: string) => ["ready", "imported", "manual"].includes(status);

type CurrentRow = ProductRow & { aiStatus: string | null; aiProvider: string | null };
type State = Record<string, { status: string; batch?: string; at?: string; note?: string }>;

export function currentCatalog(rows: CurrentRow[], categories: CategoryRow[], links: Map<number, number[]>, state: State, historical: Item[], manual: ReturnType<Store["load"]>) {
  const categoryMap = new Map(categories.map(category => [category.id, category]));
  const bath = bathCategoryIds(categories);
  const excluded = new Set([...bath, ...bathNamedOutsideTree(categories, bath).map(category => category.id)]);
  const history = new Map(historical.map(item => [item.id, item]));
  const counts = Object.fromEntries(currentStatuses.map(key => [key, 0])) as Record<(typeof currentStatuses)[number], number>;
  const all: Item[] = [];
  const ids = new Set<number>();
  let published = 0;
  for (const row of rows) {
    if (ids.has(row.id)) throw new Error("Duplicate product ID in joan_local snapshot");
    ids.add(row.id);
    const category = categoryMap.get(row.categoryId);
    if (!row.isActive || row.isArchived || !category?.isActive || category.isArchived) continue;
    published++;
    if ([row.categoryId, ...(links.get(row.id) ?? [])].some(id => excluded.has(id))) continue;
    const s = state[row.id], m = manual[row.id], old = history.get(row.id);
    let status: (typeof currentStatuses)[number] = "unprocessed";
    if (row.aiStatus === "published") status = row.aiProvider === "manual" ? "manual" : "imported";
    else if (m?.rejected || ["rejected", "validation_failed", "failed", "input_conflict"].includes(s?.status)) status = "rejected";
    else if (["batched", "generated", "approved"].includes(s?.status)) status = "processing";
    else if (m?.draft || ["generated", "reviewed"].includes(row.aiStatus ?? "") || s?.status === "staged_low") status = "draft";
    else if (s?.status === "skipped") status = "skipped";
    else if (s?.status === "imported" || row.aiStatus === "error") status = "rejected";
    else if (!Object.keys(fieldProblems(row)).length) status = "ready";
    counts[status]++;
    all.push({ id: row.id, name: row.name, sku: row.sku, brand: row.brand, category: old?.category || category.name,
      batch: s?.batch ?? old?.batch ?? null, status, reason: (s?.status === "imported" && row.aiStatus !== "published" ? "Исторически импорт без текущо публикувано AI съдържание. " : "") + (old?.reason ?? ""), confidence: old?.confidence ?? null,
      at: m?.updatedAt || s?.at || null, manual: status === "manual", requeue: !isComplete(status) && !!m?.requeue });
  }
  const eligible = all.length, completed = counts.ready + counts.imported + counts.manual;
  const remaining = eligible - completed;
  if (Object.values(counts).reduce((a, b) => a + b, 0) !== eligible) throw new Error("Invalid catalog status partition");
  return { all, stats: { published, eligible, counts, completed, remaining, percent: eligible ? Math.round(completed / eligible * 1000) / 10 : null,
    requeue: all.filter(item => item.requeue).length } };
}
