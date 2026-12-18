import { describe, expect, it } from "vitest";
import { productQualityIssues } from "@shared/productQuality";

const product = (id: number, over: Partial<{ sku: string; price: string; features: string[]; availabilityCode: "in_stock" | "on_request" | "out_of_stock"; stockQuantity: number | null }> = {}) =>
  ({ id, sku: "SKU", price: "1.00€", features: ["x"], availabilityCode: "in_stock" as const, stockQuantity: 10, ...over });

describe("productQualityIssues", () => {
  it("names every missing field", () => {
    expect(productQualityIssues(product(1, { sku: "", price: "", features: [] }))).toEqual(["Липсва код", "Липсва цена", "Липсват характеристики"]);
    expect(productQualityIssues(product(2))).toEqual([]);
  });
});
