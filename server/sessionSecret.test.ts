import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ENV, isStrongSecret } from "./_core/env";

const saved = { session: process.env.JOAN_CUSTOMER_SESSION_SECRET, jwt: process.env.JWT_SECRET };
afterEach(() => {
  process.env.JOAN_CUSTOMER_SESSION_SECRET = saved.session;
  process.env.JWT_SECRET = saved.jwt;
});

describe("session secret strength (>= 256 bits)", () => {
  it("accepts 32 random bytes as hex or base64url", () => {
    expect(isStrongSecret(randomBytes(32).toString("hex"))).toBe(true);
    expect(isStrongSecret(randomBytes(32).toString("base64url"))).toBe(true);
    expect(isStrongSecret(randomBytes(32).toString("base64"))).toBe(true);
  });

  it("rejects short, low-variety or too-small secrets", () => {
    expect(isStrongSecret("")).toBe(false);
    expect(isStrongSecret("joan2026")).toBe(false);
    expect(isStrongSecret("test-only-session-secret")).toBe(false);
    expect(isStrongSecret(randomBytes(16).toString("hex"))).toBe(false); // 128 bits
    expect(isStrongSecret("a".repeat(100))).toBe(false);
    expect(isStrongSecret("abababababababababababababababababababababababababababababababababab")).toBe(false);
  });

  it("never signs sessions with a weak secret", () => {
    process.env.JOAN_CUSTOMER_SESSION_SECRET = "joan2026-weak-secret";
    process.env.JWT_SECRET = "";
    expect(ENV.customerSessionSecret).toBe("");
    const strong = randomBytes(32).toString("hex");
    process.env.JOAN_CUSTOMER_SESSION_SECRET = strong;
    expect(ENV.customerSessionSecret).toBe(strong);
  });

  it("falls back to JWT_SECRET when the session secret is empty", () => {
    const strong = randomBytes(32).toString("base64url");
    process.env.JOAN_CUSTOMER_SESSION_SECRET = "";
    process.env.JWT_SECRET = strong;
    expect(ENV.customerSessionSecret).toBe(strong);
  });
});
