// DATABASE test against joan_integrations_test. Run with INTEGRATIONS_DB_TESTS=1; it restores every product it touches and deletes its activity rows.
import "dotenv/config";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { adminActivities, catalogueProducts, users } from "../drizzle/schema";
import { setAdminProductsActive } from "./catalogueService";
import { getDb } from "./db";
import { holdDbTestLock } from "./dbTestIsolation";

const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;

suite("bulk publish/hide (REAL database)", () => {
  // Registered first: takes the lock before setup and, as the first afterAll, releases it last.
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => { releaseLock = await holdDbTestLock("catalogue-visibility"); }, 320_000);
  afterAll(async () => { await releaseLock?.(); });
  let touched: number[] = [];
  let startedAt = new Date();
  let actorId = 0;
  afterAll(async () => {
    const db = (await getDb())!;
    for (let i = 0; i < touched.length; i += 1000) await db.update(catalogueProducts).set({ isActive: false }).where(inArray(catalogueProducts.id, touched.slice(i, i + 1000)));
    if (actorId) await db.delete(adminActivities).where(and(eq(adminActivities.adminUserId, actorId), eq(adminActivities.action, "product.published"), gte(adminActivities.createdAt, startedAt)));
  });

  it("publishes 2 500 hidden products across several batches, with one activity row each", async () => {
    const db = (await getDb())!;
    const [actor] = await db.select({ id: users.id }).from(users).limit(1);
    actorId = actor.id;
    const hidden = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).where(and(eq(catalogueProducts.isActive, false), eq(catalogueProducts.isArchived, false))).orderBy(desc(catalogueProducts.id)).limit(2500); // from the end: other DB test files take products from the start
    expect(hidden.length).toBe(2500);
    touched = hidden.map((row) => row.id);
    startedAt = new Date(Date.now() - 1000);
    const result = await setAdminProductsActive(touched, true, actorId);
    expect(result).toMatchObject({ requested: 2500, updated: 2500, skippedArchived: 0, isActive: true });
    const nowActive = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).where(and(inArray(catalogueProducts.id, touched), eq(catalogueProducts.isActive, true)));
    expect(nowActive.length).toBe(2500);
    const logged = await db.select({ id: adminActivities.id }).from(adminActivities).where(and(eq(adminActivities.adminUserId, actorId), eq(adminActivities.action, "product.published"), gte(adminActivities.createdAt, startedAt)));
    expect(logged.length).toBe(2500);
  }, 120_000);
});
