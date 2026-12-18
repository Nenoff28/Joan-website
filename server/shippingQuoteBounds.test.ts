import { describe, expect, it } from "vitest";
import { buildShippingQuote, createQuoteLimiter, type QuoteCache } from "./couriers/shippingQuote";
import type { IntegrationConfig } from "./couriers/settings";

// Audit finding 2 for the Speedy integration's quote cache and limiter (shippingQuote.ts). Lands with that integration.
describe("shipping quote bounds", () => {
  it("the shipping-quote cache and the per-visitor limiter stay bounded", async () => {
    const cache: QuoteCache = new Map();
    const config: IntegrationConfig = { allowedServiceIds: [], payer: "recipient", shippingInTotal: false, codEnabled: false, codMaxEur: null, sender: null };
    const provider = { quote: async () => [{ provider: "speedy" as const, serviceId: 1, serviceName: "S", priceEur: 5, deliveryDeadline: null }], validateAddress: async () => ({ ok: true }) };
    for (let index = 0; index < 2100; index += 1)
      await buildShippingQuote({ plan: { status: "ok", parcels: [{ weightKg: 1 }] } as never, provider: provider as never, config, secret: "s".repeat(64), request: { deliveryType: "office", officeCode: String(index) }, cache });
    expect(cache.size).toBeLessThanOrEqual(2000);

    let clock = 0;
    const limit = createQuoteLimiter(2, () => clock);
    for (let index = 0; index < 20_000; index += 1) limit(`198.51.${index >> 8}.${index & 255}`);
    expect(() => { limit("203.0.113.1"); limit("203.0.113.1"); }).not.toThrow();
    expect(() => limit("203.0.113.1")).toThrow();
    clock += 60_000;
    expect(() => limit("203.0.113.1")).not.toThrow();
  });
});
