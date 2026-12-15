// MOCK: the database handle is faked; this checks what the logger writes, not MySQL.
import { beforeEach, describe, expect, it, vi } from "vitest";

const inserted: { table: unknown; values: any }[] = [];
const updated: { table: unknown; values: any }[] = [];
let failDb = false;
vi.mock("./db", () => ({
  getDb: async () => {
    if (failDb) throw new Error("db down");
    return {
      insert: (table: unknown) => ({ values: async (values: any) => void inserted.push({ table, values }) }),
      update: (table: unknown) => ({ set: (values: any) => ({ where: async () => void updated.push({ table, values }) }) }),
    };
  },
}));

import { integrationOperations, integrationSettings } from "../drizzle/schema";
import { dbOperationLogger } from "./couriers/operationsLog";

beforeEach(() => { inserted.length = 0; updated.length = 0; failDb = false; });

describe("dbOperationLogger", () => {
  it("writes the journal row and marks the last success on the settings row", async () => {
    await dbOperationLogger({ provider: "speedy", operation: "calculate", isTest: true, ok: true, durationMs: 120, httpStatus: 200, orderRequestId: 5 });
    expect(inserted[0].table).toBe(integrationOperations);
    expect(inserted[0].values).toMatchObject({ provider: "speedy", operation: "calculate", isTest: true, ok: true, durationMs: 120, orderRequestId: 5 });
    expect(updated[0].table).toBe(integrationSettings);
    expect(updated[0].values).toHaveProperty("lastSuccessAt");
  });

  it("records the last error message on failure", async () => {
    await dbOperationLogger({ provider: "speedy", operation: "client", isTest: true, ok: false, durationMs: 9, errorCode: "100", errorMessage: "Invalid credentials" });
    expect(updated[0].values).toMatchObject({ lastErrorMessage: "Invalid credentials" });
    expect(updated[0].values).toHaveProperty("lastErrorAt");
  });

  it("never throws when the database is unavailable", async () => {
    failDb = true;
    await expect(dbOperationLogger({ provider: "speedy", operation: "x", isTest: true, ok: true, durationMs: 1 })).resolves.toBeUndefined();
  });
});
