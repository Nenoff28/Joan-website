import { beforeEach, describe, expect, it, vi } from "vitest";

const getDbMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ getDb: getDbMock }));
vi.mock("./_core/env", () => ({ ENV: { customerSessionSecret: "test-secret-for-login-tests" } }));

import { clientAddress } from "./customerAuthRouter";
import { consumeCustomerAuthRateLimit, hashCustomerPassword, loginCustomer } from "./customerAccounts";

/** Fake drizzle chain: select().from().innerJoin().where().limit() resolves to `rows`; update().set().where() records the patch. */
function fakeDb(rows: unknown[]) {
  const patches: Array<Record<string, unknown>> = [];
  const select = { from: () => select, innerJoin: () => select, where: () => select, limit: async () => rows };
  return {
    patches,
    db: {
      select: () => select,
      update: () => ({ set: (patch: Record<string, unknown>) => { patches.push(patch); return { where: async () => undefined }; } }),
    },
  };
}

const password = "A correct horse battery staple";
function account(overrides: { failedLoginCount?: number; lockedUntil?: Date | null; accountStatus?: string } = {}) {
  return [{
    profile: { id: 5, accountStatus: overrides.accountStatus ?? "active" },
    credential: { id: 9, passwordHash: hashCustomerPassword(password), sessionVersion: 3, failedLoginCount: overrides.failedLoginCount ?? 0, lockedUntil: overrides.lockedUntil ?? null },
  }];
}
const response = () => ({ cookie: vi.fn() });

describe("customer login", () => {
  beforeEach(() => getDbMock.mockReset());

  it("sets the session cookie and clears the failure counter on a correct password", async () => {
    const { db, patches } = fakeDb(account({ failedLoginCount: 2 }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await loginCustomer("Client@Example.com", password, res);
    expect(res.cookie).toHaveBeenCalledTimes(1);
    expect(patches[0]).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
  });

  it("counts a wrong password and locks the account on the 5th failure", async () => {
    const { db, patches } = fakeDb(account({ failedLoginCount: 4 }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await expect(loginCustomer("client@example.com", "wrong password here", res)).rejects.toThrow("Невалиден имейл или парола.");
    expect(res.cookie).not.toHaveBeenCalled();
    expect(patches[0].lockedUntil).toBeInstanceOf(Date);
  });

  it("refuses a locked account even with the correct password", async () => {
    const { db } = fakeDb(account({ lockedUntil: new Date(Date.now() + 60_000) }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await expect(loginCustomer("client@example.com", password, res)).rejects.toThrow("заключен");
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it("refuses accounts that are not active", async () => {
    const { db } = fakeDb(account({ accountStatus: "pending_activation" }));
    getDbMock.mockResolvedValue(db);
    await expect(loginCustomer("client@example.com", password, response())).rejects.toThrow("Невалиден имейл или парола.");
  });
});

describe("visitor address and throttling", () => {
  it("uses the last forwarded hop, which the hosting proxy added, not a client-supplied first hop", () => {
    expect(clientAddress({ headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.9" } })).toBe("203.0.113.9");
    expect(clientAddress({ headers: {}, socket: { remoteAddress: "10.0.0.1" } })).toBe("10.0.0.1");
  });

  it("allows 8 attempts per key, then blocks, and keeps other keys independent", () => {
    const key = `test:${Math.random()}`;
    for (let attempt = 0; attempt < 8; attempt += 1) expect(consumeCustomerAuthRateLimit(key)).toBe(true);
    expect(consumeCustomerAuthRateLimit(key)).toBe(false);
    expect(consumeCustomerAuthRateLimit(`${key}:other`)).toBe(true);
  });
});
