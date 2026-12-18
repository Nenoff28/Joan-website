import { describe, expect, it } from "vitest";
import { planParcels } from "./couriers/parcelPlanner";

const row = (weightKg: string | number | null, extra: Partial<{ restricted: boolean; oversized: boolean }> = {}) => ({ weightKg, restricted: false, oversized: false, ...extra });

describe("planParcels", () => {
  it("sums quantity-weighted product weights into one parcel", () => {
    const plan = planParcels([
      { productId: 1, quantity: 3, logistics: row("2.000") },
      { productId: 2, quantity: 4, logistics: row(0.5) },
    ]);
    expect(plan).toEqual({ status: "ok", parcels: [{ weightKg: 8 }], totalWeightKg: 8 });
  });

  it("needs review when a product has no logistics row", () => {
    const plan = planParcels([{ productId: 1, quantity: 1, logistics: row(1) }, { productId: 7, quantity: 1, logistics: null }]);
    expect(plan).toEqual({ status: "needs_review", missingProductIds: [7], reasons: ["no_weight"] });
  });

  it("needs review when the weight is unknown or not positive", () => {
    expect(planParcels([{ productId: 3, quantity: 1, logistics: row(null) }])).toMatchObject({ status: "needs_review", missingProductIds: [3] });
    expect(planParcels([{ productId: 4, quantity: 1, logistics: row("0.000") }])).toMatchObject({ status: "needs_review", missingProductIds: [4] });
  });

  it("needs review for restricted and oversized products", () => {
    expect(planParcels([{ productId: 5, quantity: 1, logistics: row(1, { restricted: true }) }])).toMatchObject({ status: "needs_review", reasons: ["restricted"] });
    expect(planParcels([{ productId: 6, quantity: 1, logistics: row(1, { oversized: true }) }])).toMatchObject({ status: "needs_review", reasons: ["oversized"] });
  });

  it("needs review for an empty cart", () => {
    expect(planParcels([])).toMatchObject({ status: "needs_review", missingProductIds: [] });
  });

  it("avoids floating point drift in the total", () => {
    const plan = planParcels([{ productId: 1, quantity: 3, logistics: row("0.100") }]);
    expect(plan).toMatchObject({ status: "ok", totalWeightKg: 0.3 });
  });
});
