import { describe, expect, it } from "vitest";
import { MAX_ITEM_QUANTITY, parseQuantityInput, safeQuantity } from "@shared/cart";

describe("parseQuantityInput", () => {
  it("keeps digits only and commits a valid number", () => {
    expect(parseQuantityInput("1a2")).toEqual({ text: "12", quantity: 12 });
  });
  it("does not commit zero or empty input", () => {
    expect(parseQuantityInput("0")).toEqual({ text: "0", quantity: null });
    expect(parseQuantityInput("")).toEqual({ text: "", quantity: null });
  });
  it("caps at four digits and the maximum", () => {
    expect(parseQuantityInput("123456")).toEqual({ text: "1234", quantity: 1234 });
    expect(parseQuantityInput("9999").quantity).toBe(MAX_ITEM_QUANTITY);
  });
});

describe("safeQuantity", () => {
  it("floors fractions and clamps to 1..MAX", () => {
    expect(safeQuantity(2.5)).toBe(2);
    expect(safeQuantity(0.4)).toBe(1);
    expect(safeQuantity(-3)).toBe(1);
    expect(safeQuantity(Number.NaN)).toBe(1);
    expect(safeQuantity(50000)).toBe(MAX_ITEM_QUANTITY);
  });
});
