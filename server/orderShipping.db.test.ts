// DATABASE tests against joan_integrations_test with synthetic customers. Run with INTEGRATIONS_DB_TESTS=1; they write and then delete their own rows.
import "dotenv/config";
import { asc, and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalogueProducts, orderRequestItems, orderRequests, orderShipping, productLogistics } from "../drizzle/schema";
import { createOrderRequest } from "./catalogueService";
import { shippingQuoteSecret } from "./couriers/cartPlan";
import { hashParcels, signQuote } from "./couriers/quoteToken";
import { getDb } from "./db";

import { holdIntegrationSettingsLock, productSlice } from "./dbTestIsolation";
const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;

const customer = { fullName: "Тест Клиент", email: "synthetic+orderShipping@example.test", phone: "0888000000", address: "ул. Тестова 1", city: "София", postcode: "1000" };
let withData: { id: number; slug: string };
let withoutData: { id: number; slug: string };
const created: string[] = [];

async function pickProducts() {
  const db = (await getDb())!;
  const rows = await db.select({ id: catalogueProducts.id, slug: catalogueProducts.slug, price: catalogueProducts.priceEur }).from(catalogueProducts)
    .where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.orderShipping).limit(40);
  const priced = rows.filter((row) => row.price);
  return { db, a: priced[0], b: priced[1] };
}

suite("createOrderRequest with shipping (REAL database, synthetic data)", () => {
  // Registered first: takes the settings lock before setup and, as the first afterAll, releases it last.
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => { releaseLock = await holdIntegrationSettingsLock(); }, 320_000);
  afterAll(async () => { await releaseLock?.(); });
  beforeAll(async () => {
    const { db, a, b } = await pickProducts();
    withData = a; withoutData = b;
    await db.delete(productLogistics).where(inArray(productLogistics.productId, [a.id, b.id]));
    await db.insert(productLogistics).values({ productId: a.id, weightKg: "2.000", restricted: false, oversized: false, fragile: false });
  });
  afterAll(async () => {
    const db = (await getDb())!;
    for (const requestNumber of created) {
      const [order] = await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
      if (!order) continue;
      await db.delete(orderShipping).where(eq(orderShipping.orderRequestId, order.id));
      await db.delete(orderRequestItems).where(eq(orderRequestItems.orderRequestId, order.id));
      await db.delete(orderRequests).where(eq(orderRequests.id, order.id));
    }
    await db.delete(productLogistics).where(inArray(productLogistics.productId, [withData.id, withoutData.id]));
  });

  const quote = (over: object = {}) => signQuote({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", parcelsHash: hashParcels([{ weightKg: 2 }]), amountEur: 3.54, exp: Date.now() + 60_000, ...over } as any, shippingQuoteSecret());
  const place = async (items: { productSlug: string; quantity: number }[], shipping?: any) => {
    const result = await createOrderRequest({ ...customer, items, shipping });
    created.push(result.requestNumber);
    return result;
  };
  const shippingRow = async (requestNumber: string) => {
    const db = (await getDb())!;
    const [order] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
    const [row] = await db.select().from(orderShipping).where(eq(orderShipping.orderRequestId, order.id));
    return { order, row };
  };

  it("stores the confirmed quote with the order", async () => {
    const { requestNumber } = await place([{ productSlug: withData.slug, quantity: 1 }], { quoteToken: quote(), provider: "speedy", deliveryType: "office", officeCode: "2" });
    const { row } = await shippingRow(requestNumber);
    expect(row).toMatchObject({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", status: "quoted", isTest: true });
    expect(Number(row.quoteAmountEur)).toBe(3.54);
  });

  it("rejects a tampered price and creates no order", async () => {
    const db = (await getDb())!;
    const before = (await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.email, customer.email))).length;
    const [body, sig] = quote().split(".");
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), amountEur: 0.01 })).toString("base64url")}.${sig}`;
    await expect(place([{ productSlug: withData.slug, quantity: 1 }], { quoteToken: forged, provider: "speedy", deliveryType: "office", officeCode: "2" })).rejects.toThrow("Офертата за доставка е невалидна или изтекла.");
    expect((await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.email, customer.email))).length).toBe(before);
  });

  it("rejects a changed cart (different quantity means different weight)", async () => {
    await expect(place([{ productSlug: withData.slug, quantity: 2 }], { quoteToken: quote(), provider: "speedy", deliveryType: "office", officeCode: "2" })).rejects.toThrow("Количката е променена. Преизчислете доставката.");
  });

  it("sends a product without transport data to operator review and stores no price", async () => {
    const { requestNumber } = await place([{ productSlug: withoutData.slug, quantity: 1 }], { provider: "speedy", deliveryType: "office", officeCode: "2" });
    const { row } = await shippingRow(requestNumber);
    expect(row).toMatchObject({ status: "needs_review", quoteAmountEur: null, serviceId: null });
  });

  it("keeps the old behaviour when no delivery was chosen", async () => {
    const { requestNumber } = await place([{ productSlug: withData.slug, quantity: 1 }]);
    const db = (await getDb())!;
    const [order] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
    expect(await db.select().from(orderShipping).where(eq(orderShipping.orderRequestId, order.id))).toHaveLength(0);
  });
});
