import { describe, expect, it } from "vitest";
import { filterAdminRows, inBatches, operationsOverview, sortAdminRows, type AdminListRow } from "@shared/adminProductList";

const row = (id: number, over: Partial<AdminListRow> = {}): AdminListRow => ({ id, name: `Артикул ${id}`, brand: "Bosch", sku: `S${id}`, priceCents: 1000, availability: "in_stock", stockQuantity: 5, isActive: true, isArchived: false, categoryName: "Инструменти", updatedAt: id, needsReview: false, hasDiscount: false, ...over });

describe("filterAdminRows", () => {
  const rows = [
    row(1, { name: "Ударна Бормашина", brand: "Makita" }),
    row(2, { isActive: false }),
    row(3, { isArchived: true, isActive: false }),
    row(4, { needsReview: true, availability: "out_of_stock" }),
  ];

  it("matches search case-insensitively across name, brand and code", () => {
    expect(filterAdminRows(rows, { search: "бормашина" }).map((r) => r.id)).toEqual([1]);
    expect(filterAdminRows(rows, { search: "makita" }).map((r) => r.id)).toEqual([1]);
    expect(filterAdminRows(rows, { search: "s4" }).map((r) => r.id)).toEqual([4]);
  });

  it("applies brand, category, availability, publication and quality filters", () => {
    expect(filterAdminRows(rows, { brand: "Makita" }).map((r) => r.id)).toEqual([1]);
    expect(filterAdminRows(rows, { categoryProductIds: new Set([2, 4]) }).map((r) => r.id)).toEqual([2, 4]);
    expect(filterAdminRows(rows, { availability: "out_of_stock" }).map((r) => r.id)).toEqual([4]);
    expect(filterAdminRows(rows, { publication: "hidden" }).map((r) => r.id)).toEqual([2]);
    expect(filterAdminRows(rows, { publication: "archived" }).map((r) => r.id)).toEqual([3]);
    expect(filterAdminRows(rows, { publication: "published" }).map((r) => r.id)).toEqual([1, 4]);
    expect(filterAdminRows(rows, { qualityOnly: true }).map((r) => r.id)).toEqual([4]);
  });
});

describe("sortAdminRows", () => {
  it("sorts by price with missing prices first and name as tie-break, without mutating the input", () => {
    const rows = [row(1, { priceCents: 500, name: "Б" }), row(2, { priceCents: null }), row(3, { priceCents: 500, name: "А" })];
    expect(sortAdminRows(rows, "price-asc").map((r) => r.id)).toEqual([2, 3, 1]);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("puts products needing review first for quality-asc and newest first by default", () => {
    const rows = [row(1), row(2, { needsReview: true }), row(3)];
    expect(sortAdminRows(rows, "quality-asc")[0].id).toBe(2);
    expect(sortAdminRows(rows, "updated-desc").map((r) => r.id)).toEqual([3, 2, 1]);
  });

  it("orders ties by id so pages never overlap", () => {
    const rows = [row(5, { updatedAt: 1 }), row(2, { updatedAt: 1 }), row(9, { updatedAt: 1 })];
    expect(sortAdminRows(rows, "updated-desc").map((r) => r.id)).toEqual([9, 5, 2]);
    expect(sortAdminRows(rows, "stock-asc").map((r) => r.id)).toEqual([2, 5, 9]);
  });
});

describe("operationsOverview", () => {
  it("counts every active product while the queues keep only the newest few", () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, index) => row(index + 1, { needsReview: true })),
      ...Array.from({ length: 5 }, (_, index) => row(100 + index, { needsReview: true, priceCents: null })),
      ...Array.from({ length: 20 }, (_, index) => row(200 + index, { stockQuantity: 1 })),
      row(300, { stockQuantity: 0, availability: "out_of_stock" }),
      ...Array.from({ length: 30 }, (_, index) => row(400 + index, { hasDiscount: true })),
      row(500, { isActive: false, needsReview: false, hasDiscount: true, stockQuantity: 0 }),
    ];
    const overview = operationsOverview(rows);
    expect(overview.metrics).toEqual({ activeProducts: 86, promotions: 30, catalogueIssues: 35, missingPrice: 5, stockAttention: 20 });
    expect(overview.qualityIds).toHaveLength(12);
    expect(overview.qualityIds[0]).toBe(104);
    expect(overview.inventoryIds).toHaveLength(12);
    expect(overview.promotionIds).toHaveLength(24);
    expect(overview.promotionIds).not.toContain(500);
  });
});

describe("inBatches", () => {
  it("splits 50 000 ids into statements of at most 1 000, keeping every id once and in order", () => {
    const ids = Array.from({ length: 50_000 }, (_, index) => index + 1);
    const batches = inBatches(ids);
    expect(batches).toHaveLength(50);
    expect(Math.max(...batches.map((batch) => batch.length))).toBe(1000);
    expect(batches.flat()).toEqual(ids);
    expect(inBatches([])).toEqual([]);
    expect(inBatches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});
