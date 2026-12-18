import { describe, expect, it } from "vitest";
import { buildIndex, checkForm, listItems } from "../scripts/catalog-content/manual";

const p = (id: number, batch: string, extra: object = {}) => ({ productId: id, batch, name: `P${id}`, sku: `S${id}`, brand: null, category: "Градина › А", generated: { confidence: "ниска" }, review: null, validation: null, ...extra });
const queue = new Map([[1, {}], [2, {}], [3, { source: { name: "Q3", sku: "S3", brand: null, category: "Дом › Б" } }], [4, { source: { name: "Q4", sku: "S4", brand: null, category: "Дом › Б" } }]] as any);
const state = { 1: { status: "imported", batch: "b1", at: "2026-01-01" }, 2: { status: "staged_low", batch: "b1", at: "2026-01-02" }, 3: { status: "rejected", batch: "b2", at: "2026-01-03", note: "x" } };

describe("manual review index", () => {
  const all = buildIndex([p(1, "b1"), p(2, "b1"), p(3, "b2")], queue, state, { 4: { approved: { at: "t", before: {} as any }, updatedAt: "2026-02-01" } });
  it("derives unique tabs from state and manual store", () => {
    const l = listItems(all, {});
    expect(l.counts).toMatchObject({ all: 4, imported: 1, draft: 1, rejected: 1, manual: 1, unprocessed: 0 });
    expect(all.find(i => i.id === 4)!.status).toBe("manual"); // manual approval wins over "unprocessed"
  });
  it("filters, sorts and paginates", () => {
    expect(listItems(all, { tab: "draft" }).items.map(i => i.id)).toEqual([2]);
    expect(listItems(all, { q: "s3" }).items.map(i => i.id)).toEqual([3]);
    expect(listItems(all, { category: "Дом" }).total).toBe(1);
    expect(listItems(all, { sort: "newest", size: 5 }).items[0].id).toBe(4);
    expect(listItems(all, { size: 5, page: 2 }).items).toEqual([]);
  });
});
describe("manual form checks", () => {
  it("blocks empty and over-long fields before any DB access", () => {
    const f = { name: "", description: "", features: "", seo_title: "", seo_description: "", keywords: "k".repeat(300) };
    const r = checkForm(f, { productId: 1, name: "n", brand: null, sku: null, category: "", description: "", features: [] });
    expect(r.hard.join()).toContain("Наименованието е празно");
    expect(r.hard.join()).toContain("255");
  });
});
