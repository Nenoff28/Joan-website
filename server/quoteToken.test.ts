import { describe, expect, it } from "vitest";
import { hashParcels, signQuote, verifyQuote, type QuotePayload } from "./couriers/quoteToken";

const secret = "unit-test-secret";
const now = 1_800_000_000_000;
const payload = (over: Partial<QuotePayload> = {}): QuotePayload => ({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", parcelsHash: hashParcels([{ weightKg: 2 }]), amountEur: 3.54, exp: now + 15 * 60_000, ...over });

describe("shipping quote tokens", () => {
  it("round-trips a signed quote", () => {
    expect(verifyQuote(signQuote(payload(), secret), secret, now)).toEqual(payload());
  });

  it("rejects a token whose amount was edited", () => {
    const [body, sig] = signQuote(payload(), secret).split(".");
    const edited = Buffer.from(JSON.stringify({ ...payload(), amountEur: 0.01 })).toString("base64url");
    expect(() => verifyQuote(`${edited}.${sig}`, secret, now)).toThrow("Офертата за доставка е невалидна или изтекла.");
    expect(body).not.toBe(edited);
  });

  it("rejects an expired token and a token signed with another secret", () => {
    const token = signQuote(payload(), secret);
    expect(() => verifyQuote(token, secret, now + 16 * 60_000)).toThrow("Офертата за доставка е невалидна или изтекла.");
    expect(() => verifyQuote(token, "other-secret", now)).toThrow("Офертата за доставка е невалидна или изтекла.");
  });

  it("rejects garbage", () => {
    for (const bad of ["", "abc", "a.b", "a.b.c", "..."]) expect(() => verifyQuote(bad, secret, now)).toThrow("Офертата за доставка е невалидна или изтекла.");
  });

  it("hashes parcels deterministically and detects any change", () => {
    expect(hashParcels([{ weightKg: 2 }])).toBe(hashParcels([{ weightKg: 2 }]));
    expect(hashParcels([{ weightKg: 2 }])).not.toBe(hashParcels([{ weightKg: 2.001 }]));
    expect(hashParcels([{ weightKg: 2 }])).not.toBe(hashParcels([{ weightKg: 1 }, { weightKg: 1 }]));
  });
});
