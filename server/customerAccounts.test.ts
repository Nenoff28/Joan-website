import { describe, expect, it } from "vitest";
import { hashCustomerPassword, verifyCustomerPassword } from "./customerAccounts";

describe("customer password hashing", () => {
  it("uses a salted hash and rejects wrong passwords", async () => {
    const hash = await hashCustomerPassword("A secure new customer password 2026");
    expect(hash).toMatch(/^scrypt-v1\$/);
    expect(await verifyCustomerPassword("A secure new customer password 2026", hash)).toBe(true);
    expect(await verifyCustomerPassword("incorrect password", hash)).toBe(false);
    expect(await hashCustomerPassword("A secure new customer password 2026")).not.toBe(hash);
  });

  it("does not block the event loop while hashing (other work runs in between)", async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    await Promise.all([hashCustomerPassword("one password"), hashCustomerPassword("two password")]);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});
