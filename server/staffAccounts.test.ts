import { beforeEach, describe, expect, it, vi } from "vitest";

const getDbMock = vi.hoisted(() => vi.fn());
vi.mock("./db", () => ({ getDb: getDbMock }));
vi.mock("./_core/env", () => ({ ENV: { customerSessionSecret: "test-secret" } }));

import { assignAccessRole, createStaffAccount, resetCustomerPassword, setStaffUsername, type StaffAccess } from "./accessControl";
import { verifyCustomerPassword } from "./customerAccounts";
import { ALL_PERMISSIONS } from "../shared/permissions";

/** Fake tx: each select().from().where().limit() resolves to the next queued rows; inserts/updates are recorded. */
function fakeDb(selects: unknown[][], insertError?: Error) {
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  const updates: Array<Record<string, unknown>> = [];
  let ids = 100;
  const tx = {
    select: () => {
      const chain = { from: () => chain, where: () => chain, limit: () => chain, for: () => chain, then: (resolve: (rows: unknown[]) => void) => resolve(selects.shift() ?? []) };
      return chain;
    },
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        if (insertError && inserts.length === 0) throw insertError;
        inserts.push({ table, values });
        return [{ insertId: ++ids }];
      },
    }),
    update: () => ({ set: (patch: Record<string, unknown>) => { updates.push(patch); return { where: async () => undefined }; } }),
  };
  getDbMock.mockResolvedValue({ transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) });
  return { inserts, updates };
}

const actor = (permissions: string[]) =>
  ({ user: { id: 1 }, id: 1, customerId: 1, canAccess: true, permissions, role: { id: 1, slug: "admin" } }) as unknown as StaffAccess;
const admin = actor(["users.assign_roles", "users.manage_passwords", "orders.read"]);
const staffRole = { id: 7, slug: "operator", name: "Оператор", permissionsJson: JSON.stringify(["orders.read"]) };
const input = { username: " Ivan.P ", firstName: "Иван", lastName: "Петров", email: "Ivan@Example.com", password: "123", roleId: 7 };

describe("staff accounts", () => {
  beforeEach(() => getDbMock.mockReset());

  it("createStaffAccount requires both permissions", async () => {
    fakeDb([]);
    await expect(createStaffAccount(actor(["users.assign_roles"]), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createStaffAccount(actor(["users.manage_passwords"]), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects an invalid username", async () => {
    fakeDb([]);
    await expect(createStaffAccount(admin, { ...input, username: "a@b" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("maps a duplicate email/username to CONFLICT", async () => {
    fakeDb([[staffRole]], Object.assign(new Error("Failed query"), { cause: { code: "ER_DUP_ENTRY" } }));
    await expect(createStaffAccount(admin, input)).rejects.toMatchObject({ code: "CONFLICT", message: "Имейлът или потребителското име вече се използват." });
  });

  it("creates profile, credential (short password) and staff user", async () => {
    const { inserts, updates } = fakeDb([[staffRole]]);
    await expect(createStaffAccount(admin, input)).resolves.toEqual({ success: true, customerId: 101 });
    const [profile, credential, user, log] = inserts.map(i => i.values);
    expect(profile).toMatchObject({ email: "ivan@example.com", username: "ivan.p", accountStatus: "active", accessRoleId: 7 });
    expect(profile.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await verifyCustomerPassword("123", credential.passwordHash as string)).toBe(true);
    expect(user).toMatchObject({ openId: "joan-customer:101" });
    expect(updates[0]).toEqual({ staffUserId: 103 });
    expect(log).toMatchObject({ action: "customer.staff_created" });
  });

  it("refuses the customer role", async () => {
    fakeDb([[{ ...staffRole, slug: "customer" }]]);
    await expect(createStaffAccount(admin, input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("setStaffUsername validates, clears with null, and refuses customer-role profiles", async () => {
    fakeDb([]);
    await expect(setStaffUsername(admin, 5, "x")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { updates, inserts } = fakeDb([[{ id: 5, accessRoleId: 7, username: "old" }], [staffRole]]);
    await setStaffUsername(admin, 5, null);
    expect(updates[0]).toEqual({ username: null });
    expect(inserts[0].values).toMatchObject({ action: "customer.username_changed" });
    fakeDb([[{ id: 5, accessRoleId: null }]]);
    await expect(setStaffUsername(admin, 5, "valid.name")).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("refuses targets/roles with permissions the actor lacks", async () => {
    const strong = { id: 8, slug: "boss", name: "Boss", permissionsJson: JSON.stringify(["orders.read", "roles.write"]) };
    fakeDb([[{ id: 5, accessRoleId: 8, username: "old" }], [strong]]);
    await expect(setStaffUsername(admin, 5, "valid.name")).rejects.toMatchObject({ code: "FORBIDDEN" });
    fakeDb([[{ id: 5, accessRoleId: 8 }], [strong]]);
    await expect(resetCustomerPassword(admin, 5, "x")).rejects.toMatchObject({ code: "FORBIDDEN" });
    fakeDb([[strong]]);
    await expect(createStaffAccount(admin, { ...input, roleId: 8 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("treats the admin role as every permission, whatever its stored list says (no escalation)", async () => {
    // The production seed stores only these 24 keys for "admin"; the role itself always grants ALL_PERMISSIONS.
    const seeded = ["dashboard.read", "products.read", "products.write", "inventory.read", "inventory.write", "promotions.read", "promotions.write", "categories.read", "categories.write", "brochures.read", "brochures.write", "orders.read", "orders.write", "enquiries.read", "enquiries.write", "customers.read", "customers.import", "legacy_orders.read", "legacy_orders.import", "activity.read", "users.read", "users.assign_roles", "roles.read", "roles.write"];
    const adminRole = { id: 3, slug: "admin", name: "Администратор", permissionsJson: JSON.stringify(seeded) };
    const manager = actor([...seeded, "users.manage_passwords"]);
    fakeDb([[adminRole]]);
    await expect(assignAccessRole(manager, 5, 3)).rejects.toMatchObject({ code: "FORBIDDEN" });
    fakeDb([[{ id: 5, email: "owner@example.com", firstName: "A", lastName: "B", accessRoleId: 3 }], [adminRole]]);
    await expect(resetCustomerPassword(manager, 5, "taken-over")).rejects.toMatchObject({ code: "FORBIDDEN" });
    fakeDb([[adminRole]]);
    await expect(createStaffAccount(manager, { ...input, roleId: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const { updates } = fakeDb([[adminRole], [{ id: 5, accessRoleId: null, staffUserId: 9, accountStatus: "active", firstName: "A", lastName: "B" }]]);
    await assignAccessRole(actor([...ALL_PERMISSIONS]), 5, 3);
    expect(updates[0]).toMatchObject({ accessRoleId: 3 });
  });

  it("demotion to customer clears the username", async () => {
    const customerRole = { id: 2, slug: "customer", name: "Клиент", permissionsJson: "[]" };
    const { updates } = fakeDb([[customerRole], [{ id: 5, accessRoleId: 7, staffUserId: 9, accountStatus: "active", firstName: "A", lastName: "B" }], [staffRole]]);
    await assignAccessRole(admin, 5, 2);
    expect(updates[0]).toMatchObject({ accessRoleId: 2, username: null });
  });
});
