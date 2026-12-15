import { describe, expect, it, vi } from "vitest";
import { verifyQuote } from "./couriers/quoteToken";
import { parseIntegrationConfig } from "./couriers/settings";
import { buildShippingQuote, describeRuntime, createQuoteLimiter } from "./couriers/shippingQuote";
import { SpeedyApiError } from "./couriers/speedy/client";

const secret = "unit-test-secret-long-enough";
const config = parseIntegrationConfig(null);
const ok = { status: "ok" as const, parcels: [{ weightKg: 2 }], totalWeightKg: 2 };
const quotes = [{ provider: "speedy" as const, serviceId: 515, serviceName: "ПАКЕТ", priceEur: 4.1, deliveryDeadline: "2026-12-17T17:30:00Z" }, { provider: "speedy" as const, serviceId: 505, serviceName: "СТАНДАРТ 24 ЧАСА", priceEur: 3.54, deliveryDeadline: null }];
const providerWith = (quote: any) => ({ quote, validateAddress: vi.fn(async () => ({ ok: true })) }) as any;
const request = { deliveryType: "office" as const, officeCode: "2" };

describe("describeRuntime", () => {
  const settings = { enabled: true, mode: "test" as const };
  const env = { SPEEDY_API_USERNAME: "u", SPEEDY_API_PASSWORD: "p", INTEGRATIONS_ENV: "local-test" };
  it("is ready only when enabled, credentialed and allowed in this environment", () => {
    expect(describeRuntime(settings, env)).toBe("ready");
    expect(describeRuntime({ ...settings, enabled: false }, env)).toBe("disabled");
    expect(describeRuntime(settings, { ...env, SPEEDY_API_PASSWORD: "" })).toBe("no_credentials");
    expect(describeRuntime({ ...settings, mode: "live" }, env)).toBe("live_forbidden");
    expect(describeRuntime({ ...settings, mode: "live" }, { ...env, INTEGRATIONS_ENV: "production" })).toBe("ready");
  });
});

describe("buildShippingQuote", () => {
  it("returns signed quotes sorted by price; the token carries the server-confirmed amount", async () => {
    const result = await buildShippingQuote({ plan: ok, provider: providerWith(vi.fn(async () => quotes)), config, secret, request, now: 1_800_000_000_000 });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.quotes.map((q) => q.serviceId)).toEqual([505, 515]);
    const payload = verifyQuote(result.quotes[0].token, secret, 1_800_000_000_000);
    expect(payload).toMatchObject({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", amountEur: 3.54 });
    expect(result).toMatchObject({ payer: "recipient", shippingInTotal: false });
  });

  it("sends unknown transport data to the operator without calling the courier", async () => {
    const quote = vi.fn();
    const result = await buildShippingQuote({ plan: { status: "needs_review", missingProductIds: [1], reasons: ["no_weight"] }, provider: providerWith(quote), config, secret, request });
    expect(result).toMatchObject({ status: "needs_review" });
    expect(quote).not.toHaveBeenCalled();
  });

  it("reports an address Speedy rejects without quoting it", async () => {
    const provider = { quote: vi.fn(), validateAddress: vi.fn(async () => ({ ok: false, message: "Улицата не е намерена." })) } as any;
    const result = await buildShippingQuote({ plan: ok, provider, config, secret, request: { deliveryType: "address", address: { siteId: 1, city: "София", postcode: "1000", street: "Х", streetNo: "1" } } });
    expect(result).toEqual({ status: "invalid_address", message: "Улицата не е намерена." });
    expect(provider.quote).not.toHaveBeenCalled();
  });

  it("reports an outage as unavailable and never exposes the courier's raw message", async () => {
    const result = await buildShippingQuote({ plan: ok, provider: providerWith(vi.fn(async () => { throw new SpeedyApiError("secret upstream detail", "timeout", null, true); })), config, secret, request });
    expect(result).toEqual({ status: "unavailable", message: "Доставката със Speedy временно не може да бъде изчислена." });
  });

  it("says so when the courier offers no service for the route", async () => {
    const result = await buildShippingQuote({ plan: ok, provider: providerWith(vi.fn(async () => [])), config, secret, request });
    expect(result).toMatchObject({ status: "unavailable" });
  });

  it("caches an identical request for fifteen minutes but signs a fresh token each time", async () => {
    const quote = vi.fn(async () => quotes);
    const cache = new Map();
    const args = { plan: ok, provider: providerWith(quote), config, secret, request, cache };
    const a = await buildShippingQuote({ ...args, now: 1_000 });
    const b = await buildShippingQuote({ ...args, now: 61_000 });
    expect(quote).toHaveBeenCalledTimes(1);
    expect((a as any).quotes[0].token).not.toBe((b as any).quotes[0].token);
    await buildShippingQuote({ ...args, now: 16 * 60_000 + 2_000 });
    expect(quote).toHaveBeenCalledTimes(2);
  });
});

describe("createQuoteLimiter", () => {
  it("allows a burst and then refuses until the minute passes", () => {
    let now = 0;
    const limiter = createQuoteLimiter(3, () => now);
    for (let i = 0; i < 3; i++) limiter("1.1.1.1");
    expect(() => limiter("1.1.1.1")).toThrow("Твърде много заявки за цена. Опитайте след минута.");
    expect(() => limiter("2.2.2.2")).not.toThrow();
    now = 61_000;
    expect(() => limiter("1.1.1.1")).not.toThrow();
  });
});
