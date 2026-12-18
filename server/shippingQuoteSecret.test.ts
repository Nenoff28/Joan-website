import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { shippingQuoteSecret } from "./couriers/cartPlan";

// Audit finding 8 for the Speedy integration's signed quotes (cartPlan.ts). Lands with that integration.
const saved = { session: process.env.JOAN_CUSTOMER_SESSION_SECRET, jwt: process.env.JWT_SECRET };
afterEach(() => {
  process.env.JOAN_CUSTOMER_SESSION_SECRET = saved.session;
  process.env.JWT_SECRET = saved.jwt;
});

describe("shipping quote secret", () => {
  it("refuses to sign quotes with a weak secret", () => {
    process.env.JOAN_CUSTOMER_SESSION_SECRET = "joan2026-weak-secret";
    process.env.JWT_SECRET = "";
    expect(() => shippingQuoteSecret()).toThrow();
    const strong = randomBytes(32).toString("hex");
    process.env.JOAN_CUSTOMER_SESSION_SECRET = strong;
    expect(shippingQuoteSecret()).toBe(strong);
  });
});
