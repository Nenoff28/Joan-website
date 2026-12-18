import { beforeEach, describe, expect, it, vi } from "vitest";

const getDbMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ getDb: getDbMock }));
vi.mock("./_core/env", () => ({ ENV: { customerSessionSecret: "test-secret-for-login-tests" } }));

import { consumeCustomerAuthRateLimit, hashCustomerPassword, loginCustomer, normalizeStaffUsername, verifyCustomerPassword } from "./customerAccounts";
import { isDuplicateDatabaseError } from "./dbAccess";

/** Fake drizzle chain: select().from().innerJoin().where().limit() resolves to `rows`; update().set().where() records the patch. */
function fakeDb(rows: unknown[]) {
  const patches: Array<Record<string, unknown>> = [];
  const wheres: unknown[] = [];
  const select = { from: () => select, innerJoin: () => select, where: (condition: unknown) => { wheres.push(condition); return select; }, limit: async () => rows };
  return {
    patches,
    wheres,
    db: {
      select: () => select,
      update: () => ({ set: (patch: Record<string, unknown>) => { patches.push(patch); return { where: async () => undefined }; } }),
    },
  };
}

const password = "A correct horse battery staple";
const passwordHash = await hashCustomerPassword(password);
function account(overrides: { failedLoginCount?: number; lockedUntil?: Date | null; accountStatus?: string } = {}) {
  return [{
    profile: { id: 5, accountStatus: overrides.accountStatus ?? "active" },
    credential: { id: 9, passwordHash, sessionVersion: 3, failedLoginCount: overrides.failedLoginCount ?? 0, lockedUntil: overrides.lockedUntil ?? null },
  }];
}
/** Each test uses its own account so the per-process brute-force counters never leak between tests. */
const someone = () => `client-${Math.random().toString(36).slice(2)}@example.com`;
const response = () => ({ cookie: vi.fn() });

describe("customer login", () => {
  beforeEach(() => getDbMock.mockReset());

  it("sets the session cookie and clears the failure counter on a correct password", async () => {
    const { db, patches } = fakeDb(account({ failedLoginCount: 2 }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await loginCustomer(someone(), password, res);
    expect(res.cookie).toHaveBeenCalledTimes(1);
    expect(patches[0]).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
  });

  it("signs in with a staff username and queries the username column", async () => {
    const { db, wheres } = fakeDb(account());
    getDbMock.mockResolvedValue(db);
    const res = response();
    await loginCustomer(" Admin ", password, res);
    expect(res.cookie).toHaveBeenCalledTimes(1);
    const column = (wheres[0] as { queryChunks: Array<{ name?: string }> }).queryChunks.find((chunk) => chunk?.name)?.name;
    expect(column).toBe("username");
  });

  it("queries the email column when the identifier contains @", async () => {
    const { db, wheres } = fakeDb(account());
    getDbMock.mockResolvedValue(db);
    await loginCustomer("Client@Example.com", password, response());
    const column = (wheres[0] as { queryChunks: Array<{ name?: string }> }).queryChunks.find((chunk) => chunk?.name)?.name;
    expect(column).toBe("email");
  });

  it("rejects an invalid identifier without querying", async () => {
    const { db, wheres } = fakeDb(account());
    getDbMock.mockResolvedValue(db);
    await expect(loginCustomer("ab", password, response())).rejects.toThrow("Невалиден имейл или парола.");
    expect(wheres).toHaveLength(0);
  });

  it("does not lock the account in the database on wrong passwords (no lock-out by strangers)", async () => {
    const { db, patches } = fakeDb(account({ failedLoginCount: 4 }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await expect(loginCustomer(someone(), "wrong password here", res, "198.51.100.1")).rejects.toThrow("Невалиден имейл или парола.");
    expect(res.cookie).not.toHaveBeenCalled();
    expect(patches[0]).not.toHaveProperty("lockedUntil");
  });

  it("ignores a lock left in the database by the old lock-out rule", async () => {
    const { db } = fakeDb(account({ lockedUntil: new Date(Date.now() + 60_000) }));
    getDbMock.mockResolvedValue(db);
    const res = response();
    await loginCustomer(someone(), password, res, "198.51.100.2");
    expect(res.cookie).toHaveBeenCalledTimes(1);
  });

  it("blocks one address after 5 wrong passwords for an account, but not other addresses", async () => {
    const { db } = fakeDb(account());
    getDbMock.mockResolvedValue(db);
    const victim = someone();
    for (let attempt = 0; attempt < 5; attempt += 1) await expect(loginCustomer(victim, "wrong", response(), "203.0.113.66")).rejects.toThrow("Невалиден имейл или парола.");
    await expect(loginCustomer(victim, password, response(), "203.0.113.66")).rejects.toThrow("Твърде много");
    const owner = response();
    await loginCustomer(victim, password, owner, "192.0.2.10");
    expect(owner.cookie).toHaveBeenCalledTimes(1);
  });

  it("caps guesses per account across addresses, yet the owner's known address still signs in", async () => {
    const { db } = fakeDb(account());
    getDbMock.mockResolvedValue(db);
    const victim = someone();
    await loginCustomer(victim, password, response(), "192.0.2.20"); // the owner's usual address becomes known
    for (let address = 0; address < 4; address += 1)
      for (let attempt = 0; attempt < 5; attempt += 1)
        await expect(loginCustomer(victim, "wrong", response(), `203.0.113.${address}`)).rejects.toThrow("Невалиден имейл или парола.");
    await expect(loginCustomer(victim, password, response(), "203.0.113.200")).rejects.toThrow("Твърде много");
    const owner = response();
    await loginCustomer(victim, password, owner, "192.0.2.20");
    expect(owner.cookie).toHaveBeenCalledTimes(1);
  });

  it("refuses accounts that are not active", async () => {
    const { db } = fakeDb(account({ accountStatus: "pending_activation" }));
    getDbMock.mockResolvedValue(db);
    await expect(loginCustomer("client@example.com", password, response())).rejects.toThrow("Невалиден имейл или парола.");
  });
});

describe("staff username and password hashing", () => {
  it("normalises usernames and rejects invalid ones", () => {
    expect(normalizeStaffUsername(" Admin ")).toBe("admin");
    expect(normalizeStaffUsername("a@b")).toBeNull();
    expect(normalizeStaffUsername("ab")).toBeNull();
    expect(normalizeStaffUsername("-abc")).toBeNull();
    expect(normalizeStaffUsername(".abc")).toBeNull();
    expect(normalizeStaffUsername("a.b")).toBe("a.b");
  });

  it("detects duplicate-key errors by code/errno only, never by message", () => {
    expect(isDuplicateDatabaseError({ code: "ER_DUP_ENTRY" })).toBe(true);
    expect(isDuplicateDatabaseError(Object.assign(new Error("Failed query"), { cause: { errno: 1062 } }))).toBe(true);
    expect(isDuplicateDatabaseError(new Error("Failed query: params Unique duplicate"))).toBe(false);
  });

  it("hashes short admin-set passwords but refuses an empty one", async () => {
    expect(await verifyCustomerPassword("123", await hashCustomerPassword("123"))).toBe(true);
    await expect(hashCustomerPassword("")).rejects.toThrow();
  });
});

describe("throttling", () => {
  it("allows 8 attempts per key, then blocks, and keeps other keys independent", () => {
    const key = `test:${Math.random()}`;
    for (let attempt = 0; attempt < 8; attempt += 1) expect(consumeCustomerAuthRateLimit(key)).toBe(true);
    expect(consumeCustomerAuthRateLimit(key)).toBe(false);
    expect(consumeCustomerAuthRateLimit(`${key}:other`)).toBe(true);
  });
});
