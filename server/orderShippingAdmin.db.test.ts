// DATABASE tests (joan_integrations_test, synthetic data, fake courier). Run with INTEGRATIONS_DB_TESTS=1.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { asc, and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { catalogueProducts, integrationSettings, orderRequestItems, orderRequests, orderShipping, productLogistics } from "../drizzle/schema";
import { createOrderRequest } from "./catalogueService";
import { shippingQuoteSecret } from "./couriers/cartPlan";
import { getOrderShippingAdminView, recalculateOrderShipping } from "./couriers/orderShippingAdmin";
import { hashParcels, signQuote } from "./couriers/quoteToken";
import { getDb } from "./db";

import { holdIntegrationSettingsLock, productSlice } from "./dbTestIsolation";
const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;
const customer = { fullName: "Тест Клиент", email: "synthetic+orderShippingAdmin@example.test", phone: "0888000000", address: "ул. Тестова 1", city: "София", postcode: "1000" };
const numbers: string[] = [];
let productId = 0;
let slug = "";

suite("order shipping admin (REAL database, fake courier)", () => {
  // Registered first: takes the settings lock before setup and, as the first afterAll, releases it last.
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => { releaseLock = await holdIntegrationSettingsLock(); }, 320_000);
  afterAll(async () => { await releaseLock?.(); });
  beforeAll(async () => {
    const db = (await getDb())!;
    const [row] = await db.select({ id: catalogueProducts.id, slug: catalogueProducts.slug }).from(catalogueProducts).where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.orderShippingAdmin).limit(1);
    productId = row.id; slug = row.slug;
    await db.delete(productLogistics).where(eq(productLogistics.productId, productId));
    await db.delete(integrationSettings).where(eq(integrationSettings.provider, "speedy"));
  });
  afterAll(async () => {
    const db = (await getDb())!;
    for (const requestNumber of numbers) {
      const [order] = await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
      if (!order) continue;
      await db.delete(orderShipping).where(eq(orderShipping.orderRequestId, order.id));
      await db.delete(orderRequestItems).where(eq(orderRequestItems.orderRequestId, order.id));
      await db.delete(orderRequests).where(eq(orderRequests.id, order.id));
    }
    await db.delete(productLogistics).where(eq(productLogistics.productId, productId));
    await db.delete(integrationSettings).where(eq(integrationSettings.provider, "speedy"));
  });

  it("recalculates an order that was sent to review once the product has a weight", async () => {
    const { requestNumber } = await createOrderRequest({ ...customer, items: [{ productSlug: slug, quantity: 3 }], shipping: { provider: "speedy", deliveryType: "office", officeCode: "2" } });
    numbers.push(requestNumber);
    const db = (await getDb())!;
    const [order] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
    expect((await getOrderShippingAdminView(order.id)).shipping).toMatchObject({ status: "needs_review", quoteAmountEur: null });

    const provider = { quote: vi.fn(async () => [{ provider: "speedy" as const, serviceId: 505, serviceName: "СТАНДАРТ 24 ЧАСА", priceEur: 4.2, deliveryDeadline: null }]) } as any;
    await expect(recalculateOrderShipping(order.id, { provider })).rejects.toThrow("Все още липсват транспортни данни");

    await db.insert(productLogistics).values({ productId, weightKg: "1.500" });
    expect(await recalculateOrderShipping(order.id, { provider })).toMatchObject({ priceEur: 4.2 });
    expect(provider.quote.mock.calls[0][0].parcels).toEqual([{ weightKg: 4.5 }]);
    const view = await getOrderShippingAdminView(order.id);
    expect(view.shipping).toMatchObject({ status: "quoted", quoteAmountEur: 4.2, serviceId: 505, parcels: [{ weightKg: 4.5 }] });
    expect(view.blockedReason).toBe("Товарителница може да се създаде само за потвърдена поръчка.");
  });

  it("explains why a waybill cannot be created for pickup and for a disabled courier", async () => {
    const pickup = await createOrderRequest({ ...customer, items: [{ productSlug: slug, quantity: 1 }], shipping: { deliveryType: "pickup" } });
    numbers.push(pickup.requestNumber);
    const db = (await getDb())!;
    const [pickupOrder] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, pickup.requestNumber));
    expect((await getOrderShippingAdminView(pickupOrder.id)).blockedReason).toBe("Тази поръчка няма доставка с куриер.");

    await db.insert(productLogistics).values({ productId, weightKg: "2.000" }).onDuplicateKeyUpdate({ set: { weightKg: "2.000" } });
    const token = signQuote({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", parcelsHash: hashParcels([{ weightKg: 2 }]), amountEur: 3.54, exp: Date.now() + 60_000 }, shippingQuoteSecret());
    const office = await createOrderRequest({ ...customer, items: [{ productSlug: slug, quantity: 1 }], shipping: { quoteToken: token, provider: "speedy", deliveryType: "office", officeCode: "2" } });
    numbers.push(office.requestNumber);
    const [officeOrder] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, office.requestNumber));
    await db.update(orderRequests).set({ status: "confirmed" }).where(eq(orderRequests.id, officeOrder.id));
    await db.insert(integrationSettings).values({ provider: "speedy", enabled: false, mode: "test", configJson: "{}" });
    expect((await getOrderShippingAdminView(officeOrder.id)).blockedReason).toBe("Интеграцията с куриера е изключена.");
    await db.update(integrationSettings).set({ enabled: true }).where(eq(integrationSettings.provider, "speedy"));
    const enabledView = await getOrderShippingAdminView(officeOrder.id);
    expect(enabledView.canCreate).toBe(process.env.SPEEDY_API_USERNAME ? true : false);
  });
});

describe("integration router permissions (source check)", () => {
  const source = readFileSync("server/integrationsRouter.ts", "utf8");
  it("protects every procedure with a permission and never returns credentials", () => {
    expect(source).not.toMatch(/publicProcedure/);
    expect(source).not.toContain("SPEEDY_API_PASSWORD");
    expect(source).toContain('permissionProcedure("integrations.write")');
    expect(source).toContain('assertPermission(ctx.staff, "integrations.read")');
  });
});
