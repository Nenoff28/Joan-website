import { expect, it } from "vitest";
import { currentCatalog } from "../scripts/catalog-content/current-catalog";
import { listItems } from "../scripts/catalog-content/manual";

it("partitions live products, ignores historical publication, and reconciles the filters", () => {
  const category = { id: 1, slug: "tools", name: "Tools", parentId: null, legacyCategoryId: null, legacyParentCategoryId: null, isActive: true, isArchived: false };
  const row = { id: 1, name: "Tool", slug: "tool", sku: "1", brand: null, categoryId: 1, description: "", featuresJson: "[]", legacyMetaTitleBg: null, legacyMetaDescriptionBg: null, legacySeoKeywordBg: null, isActive: true, isArchived: false, aiStatus: null, aiProvider: null };
  const rows = [
    { ...row, aiStatus: "published", aiProvider: "manual" },
    { ...row, id: 2, aiStatus: "published", aiProvider: "claude-code" },
    { ...row, id: 3, aiStatus: "reviewed" },
    { ...row, id: 4 },
    { ...row, id: 5 },
    { ...row, id: 6 },
    { ...row, id: 7, isArchived: true },
  ];
  const state = { 1: { status: "staged_low" }, 2: { status: "rejected" }, 4: { status: "imported" }, 5: { status: "input_conflict" } };
  const result = currentCatalog(rows, [category, { ...category, id: 99, slug: "banya" }], new Map([[6, [99]]]), state, [], {});
  expect(result.stats).toMatchObject({ published: 6, eligible: 5, completed: 2, remaining: 3, percent: 40, counts: { manual: 1, imported: 1, draft: 1, rejected: 2 } });
  for (const [tab, count] of Object.entries(result.stats.counts)) {
    expect(listItems(result.all, { tab }, true).total).toBe(count);
  }
  expect(listItems(result.all, { tab: "completed" }, true).total).toBe(result.stats.completed);
  expect(listItems(result.all, { tab: "remaining" }, true).total).toBe(result.stats.remaining);
});
