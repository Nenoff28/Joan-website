import { describe, expect, it } from "vitest";
import { displayPrice, priceCents, sumPrices } from "../client/src/lib/price";

describe("displayPrice", () => {
  it("shows euro prices in the Bulgarian format", () => {
    expect(displayPrice("2.71€")).toBe("2,71 €");
    expect(displayPrice("1234.50€")).toBe("1234,50 €");
    expect(displayPrice("0.00€")).toBe("0,00 €");
  });

  it("leaves missing or unexpected values unchanged", () => {
    expect(displayPrice(undefined)).toBeUndefined();
    expect(displayPrice(null)).toBeUndefined();
    expect(displayPrice("По запитване")).toBe("По запитване");
  });
});

describe("priceCents / sumPrices", () => {
  it("reads the server's price format into whole cents", () => {
    expect(priceCents("12.50€")).toBe(1250);
    expect(priceCents("0.10€")).toBe(10);
    expect(priceCents("1234.05 €")).toBe(123405);
    expect(priceCents("7€")).toBe(700);
  });

  it("returns null for a missing or non-numeric price instead of a fake 0", () => {
    expect(priceCents(undefined)).toBeNull();
    expect(priceCents("")).toBeNull();
    expect(priceCents("По запитване")).toBeNull();
  });

  it("adds line totals without floating-point drift", () => {
    // 0.1 + 0.2 in floats is 0.30000000000000004; three lines of 0.10€ and one of 0.20€ must be exactly 0.50.
    expect(sumPrices([{ price: "0.10€", quantity: 3 }, { price: "0.20€", quantity: 1 }])).toBe(0.5);
    expect(sumPrices([{ price: "19.99€", quantity: 3 }, { price: undefined, quantity: 2 }])).toBe(59.97);
  });
});
