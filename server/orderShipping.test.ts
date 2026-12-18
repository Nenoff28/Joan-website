import { describe, expect, it } from "vitest";
import { hashAddress, hashParcels, ShippingQuoteError, signQuote } from "./couriers/quoteToken";
import { parseIntegrationConfig } from "./couriers/settings";
import { resolveOrderShipping } from "./couriers/orderShipping";

const secret = "s";
const now = 1_800_000_000_000;
const config = parseIntegrationConfig(null);
const okPlan = { status: "ok" as const, parcels: [{ weightKg: 2 }], totalWeightKg: 2 };
const token = (over: object = {}) => signQuote({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", parcelsHash: hashParcels(okPlan.parcels), amountEur: 3.54, exp: now + 60_000, ...over } as any, secret);
const base = { plan: okPlan, config, secret, now, isTest: true };

describe("parseIntegrationConfig", () => {
  it("defaults to recipient pays, shipping not in the total, no COD and no service restriction", () => {
    expect(parseIntegrationConfig(null)).toEqual({ allowedServiceIds: [], payer: "recipient", shippingInTotal: false, codEnabled: false, codMaxEur: null, sender: null });
  });
  it("keeps valid saved values and ignores garbage", () => {
    expect(parseIntegrationConfig(JSON.stringify({ payer: "sender", shippingInTotal: true, codEnabled: true, codMaxEur: 500, allowedServiceIds: [505, "x"] }))).toMatchObject({ payer: "sender", shippingInTotal: true, codEnabled: true, codMaxEur: 500, allowedServiceIds: [505] });
    expect(parseIntegrationConfig("{not json")).toMatchObject({ payer: "recipient" });
  });
});

describe("resolveOrderShipping", () => {
  it("returns null when the customer did not choose a delivery (old behaviour)", () => {
    expect(resolveOrderShipping({ ...base, shipping: undefined })).toBeNull();
  });

  it("stores the signed amount, service and payer for an office delivery", () => {
    const values = resolveOrderShipping({ ...base, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "2" } })!;
    expect(values).toMatchObject({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", quoteAmountEur: 3.54, payer: "recipient", status: "quoted", isTest: true });
    expect(JSON.parse(values.parcelsJson)).toEqual([{ weightKg: 2 }]);
  });

  it("rejects an office delivery without a token: no unconfirmed prices", () => {
    expect(() => resolveOrderShipping({ ...base, shipping: { provider: "speedy", deliveryType: "office", officeCode: "2" } })).toThrow("Липсва потвърдена оферта за доставка.");
  });

  it("rejects a token for another office, another type or another courier", () => {
    expect(() => resolveOrderShipping({ ...base, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "999" } })).toThrow("Офертата не съответства на избраната доставка.");
    expect(() => resolveOrderShipping({ ...base, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "locker", officeCode: "2" } })).toThrow("Офертата не съответства на избраната доставка.");
    expect(() => resolveOrderShipping({ ...base, shipping: { quoteToken: token({ provider: "econt" }), provider: "speedy", deliveryType: "office", officeCode: "2" } })).toThrow("Офертата не съответства на избраната доставка.");
  });

  it("rejects when the cart changed after the quote", () => {
    const changed = { ...base, plan: { status: "ok" as const, parcels: [{ weightKg: 5 }], totalWeightKg: 5 } };
    expect(() => resolveOrderShipping({ ...changed, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "2" } })).toThrow("Количката е променена. Преизчислете доставката.");
  });

  it("rejects an expired or tampered token", () => {
    expect(() => resolveOrderShipping({ ...base, now: now + 120_000, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "2" } })).toThrow("Офертата за доставка е невалидна или изтекла.");
  });

  it("binds an address delivery to the address that was quoted", () => {
    const address = { siteId: 68134, city: "София", postcode: "1000", street: "Абагар", streetNo: "22" };
    const t = token({ deliveryType: "address", officeCode: undefined, addressHash: hashAddress(address) });
    expect(resolveOrderShipping({ ...base, shipping: { quoteToken: t, provider: "speedy", deliveryType: "address", address } })!.addressJson).toContain("Абагар");
    expect(() => resolveOrderShipping({ ...base, shipping: { quoteToken: t, provider: "speedy", deliveryType: "address", address: { ...address, streetNo: "23" } } })).toThrow("Офертата не съответства на избраната доставка.");
  });

  it("marks goods without transport data as needing an operator quote and stores no price", () => {
    const plan = { status: "needs_review" as const, missingProductIds: [7], reasons: ["no_weight" as const] };
    const values = resolveOrderShipping({ ...base, plan, shipping: { provider: "speedy", deliveryType: "office", officeCode: "2" } })!;
    expect(values).toMatchObject({ status: "needs_review", quoteAmountEur: null, serviceId: null });
    expect(JSON.parse(values.parcelsJson)).toMatchObject({ missingProductIds: [7] });
  });

  it("keeps the chosen office but asks for an operator quote when the courier could not price it", () => {
    const values = resolveOrderShipping({ ...base, shipping: { provider: "speedy", deliveryType: "locker", officeCode: "8001", unconfirmed: true } })!;
    expect(values).toMatchObject({ deliveryType: "locker", officeCode: "8001", status: "needs_review", quoteAmountEur: null, serviceId: null });
  });

  it("accepts an explicit individual-quote request and pickup without a token", () => {
    expect(resolveOrderShipping({ ...base, shipping: { deliveryType: "quote_pending" } })).toMatchObject({ status: "needs_review", provider: null });
    expect(resolveOrderShipping({ ...base, shipping: { deliveryType: "pickup" } })).toMatchObject({ deliveryType: "pickup", quoteAmountEur: null, status: "confirmed" });
  });

  it("uses the configured payer", () => {
    const values = resolveOrderShipping({ ...base, config: { ...config, payer: "sender" }, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "2" } })!;
    expect(values.payer).toBe("sender");
  });
});

describe("ShippingQuoteError", () => {
  // Checkout refreshes the quote only for these errors, so they must be recognisable; other failures must not trigger a courier call.
  it("marks expired, mismatched, missing and cart-changed quotes, and nothing else", () => {
    const cases = [
      { quoteToken: token({ exp: now - 1 }), provider: "speedy", deliveryType: "office", officeCode: "2" },
      { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "999" },
      { provider: "speedy", deliveryType: "office", officeCode: "2" },
      { quoteToken: token({ parcelsHash: "other" }), provider: "speedy", deliveryType: "office", officeCode: "2" },
    ] as const;
    const thrown = (shipping: unknown) => { try { resolveOrderShipping({ ...base, shipping: shipping as any }); } catch (error) { return error; } return null; };
    for (const shipping of cases) expect(thrown(shipping)).toBeInstanceOf(ShippingQuoteError);
    expect(resolveOrderShipping({ ...base, shipping: { quoteToken: token(), provider: "speedy", deliveryType: "office", officeCode: "2" } })).not.toBeNull();
  });
});
