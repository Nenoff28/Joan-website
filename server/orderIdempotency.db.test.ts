// DATABASE test against joan_integrations_test with synthetic customers. Run with INTEGRATIONS_DB_TESTS=1; it writes and then deletes its own rows.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { asc, and, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { catalogueProducts, orderRequestItems, orderRequests } from "../drizzle/schema";
import { createOrderRequest, OrderReplayMismatchError } from "./catalogueService";
import { getDb } from "./db";

import { productSlice } from "./dbTestIsolation";
const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;
const customer = { fullName: "Тест Клиент", email: "synthetic+orderIdempotency@example.test", phone: "0888000000", address: "ул. Тестова 1", city: "София", postcode: "1000" };
const created = new Set<string>();

suite("createOrderRequest idempotency (REAL database, synthetic data)", () => {
  afterAll(async () => {
    const db = (await getDb())!;
    const orders = created.size ? await db.select({ id: orderRequests.id }).from(orderRequests).where(inArray(orderRequests.requestNumber, Array.from(created))) : [];
    const ids = orders.map((order) => order.id);
    if (ids.length) {
      await db.delete(orderRequestItems).where(inArray(orderRequestItems.orderRequestId, ids));
      await db.delete(orderRequests).where(inArray(orderRequests.id, ids));
    }
  });

  it("returns the first order for a repeated key, also when both requests race", async () => {
    const db = (await getDb())!;
    const [product] = await db.select({ slug: catalogueProducts.slug }).from(catalogueProducts)
      .where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.orderIdempotency).limit(1);
    const idempotencyKey = randomUUID();
    const input = { ...customer, items: [{ productSlug: product.slug, quantity: 1 }], idempotencyKey };
    const results = await Promise.all([createOrderRequest(input), createOrderRequest(input)]);
    const again = await createOrderRequest(input);
    for (const result of [...results, again]) created.add(result.requestNumber);
    expect(new Set([...results, again].map((result) => result.requestNumber)).size).toBe(1);
    const rows = await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.idempotencyKey, idempotencyKey));
    expect(rows).toHaveLength(1);
  });

  it("creates separate orders for different keys", async () => {
    const db = (await getDb())!;
    const [product] = await db.select({ slug: catalogueProducts.slug }).from(catalogueProducts)
      .where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.orderIdempotency).limit(1);
    const base = { ...customer, items: [{ productSlug: product.slug, quantity: 1 }] };
    const first = await createOrderRequest({ ...base, idempotencyKey: randomUUID() });
    const second = await createOrderRequest({ ...base, idempotencyKey: randomUUID() });
    created.add(first.requestNumber); created.add(second.requestNumber);
    expect(first.requestNumber).not.toBe(second.requestNumber);
  });

  it("never hands someone else's order to a request that reuses its key with another email", async () => {
    const db = (await getDb())!;
    const [product] = await db.select({ slug: catalogueProducts.slug }).from(catalogueProducts)
      .where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.orderIdempotency).limit(1);
    const idempotencyKey = randomUUID();
    const items = [{ productSlug: product.slug, quantity: 1 }];
    const victim = await createOrderRequest({ ...customer, items, idempotencyKey });
    created.add(victim.requestNumber);
    await expect(createOrderRequest({ ...customer, email: "someone.else@example.test", items, idempotencyKey })).rejects.toThrow(OrderReplayMismatchError);
    // The owner's own retry (lost response) still gets the order, whatever the letter case of the email.
    expect((await createOrderRequest({ ...customer, email: customer.email.toUpperCase(), items, idempotencyKey })).requestNumber).toBe(victim.requestNumber);
    expect(await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.idempotencyKey, idempotencyKey))).toHaveLength(1);
  });
});
