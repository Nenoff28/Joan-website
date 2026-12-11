import { describe, expect, it } from "vitest";
import { hashCustomerPassword, verifyCustomerPassword } from "./customerAccounts";

describe("customer password hashing", () => {
  it("uses a salted hash and rejects wrong passwords", () => {
    const hash = hashCustomerPassword("A secure new customer password 2026");
    expect(hash).toMatch(/^scrypt-v1\$/);
    expect(verifyCustomerPassword("A secure new customer password 2026", hash)).toBe(true);
    expect(verifyCustomerPassword("incorrect password", hash)).toBe(false);
    expect(hashCustomerPassword("A secure new customer password 2026")).not.toBe(hash);
  });
});
