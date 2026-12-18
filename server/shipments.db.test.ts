// DATABASE tests against joan_integrations_test with a fake courier (no network). Run with INTEGRATIONS_DB_TESTS=1; they delete their own rows.
import "dotenv/config";
import { asc, and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { catalogueProducts, integrationSettings, orderRequestItems, orderRequests, orderShipping, productLogistics, shipmentEvents, shipments } from "../drizzle/schema";
import { createOrderRequest } from "./catalogueService";
import { shippingQuoteSecret } from "./couriers/cartPlan";
import type { ShippingProvider } from "./couriers/provider";
import { SpeedyApiError } from "./couriers/speedy/client";
import { hashParcels, signQuote } from "./couriers/quoteToken";
import { getDb } from "./db";
import { cancelShipmentForOrder, createShipmentForOrder, getShipmentLabel, getShipmentView, refreshTracking } from "./shipments";

import { holdIntegrationSettingsLock, productSlice } from "./dbTestIsolation";
const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;
const customer = { fullName: "Тест Клиент", email: "synthetic+shipments@example.test", phone: "0888000000", address: "ул. Тестова 1", city: "София", postcode: "1000" };
const created = { shipmentNumber: "900000001", parcelNumbers: ["900000001"], priceEur: 3.54, pickupDate: "2026-12-16", deliveryDeadline: "2026-12-17T17:30:00+0200" };
const actor = { id: 1, name: "Тест Оператор" };

function fakeProvider(overrides: Partial<ShippingProvider> = {}): ShippingProvider & { calls: Record<string, ReturnType<typeof vi.fn>> } {
  const calls = {
    createShipment: vi.fn(async () => created),
    findShipmentByRef: vi.fn(async () => null),
    printLabel: vi.fn(async () => Buffer.from("%PDF-1.5 fake")),
    track: vi.fn(async () => [{ code: "148", label: "Получена информация за пратка", place: null, occurredAt: "2026-12-16T08:59:12+0200" }]),
    cancelShipment: vi.fn(async () => undefined),
  };
  return { searchSites: vi.fn(), listOffices: vi.fn(), quote: vi.fn(), validateAddress: vi.fn(), ...calls, ...overrides, calls } as any;
}

let productSlug = "";
let productId = 0;
const requestNumbers: string[] = [];

suite("shipment lifecycle (REAL database, fake courier)", () => {
  // Registered first: takes the settings lock before setup and, as the first afterAll, releases it last.
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => { releaseLock = await holdIntegrationSettingsLock(); }, 320_000);
  afterAll(async () => { await releaseLock?.(); });
  beforeAll(async () => {
    const db = (await getDb())!;
    const [row] = await db.select({ id: catalogueProducts.id, slug: catalogueProducts.slug, price: catalogueProducts.priceEur }).from(catalogueProducts)
      .where(and(eq(catalogueProducts.availability, "in_stock"), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false))).orderBy(asc(catalogueProducts.id)).offset(productSlice.shipments).limit(1);
    productId = row.id; productSlug = row.slug;
    await db.delete(productLogistics).where(eq(productLogistics.productId, productId));
    await db.insert(productLogistics).values({ productId, weightKg: "2.000" });
    await db.delete(integrationSettings).where(eq(integrationSettings.provider, "speedy"));
  });
  afterAll(async () => {
    const db = (await getDb())!;
    for (const requestNumber of requestNumbers) {
      const [order] = await db.select({ id: orderRequests.id }).from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
      if (!order) continue;
      const [ship] = await db.select({ id: orderShipping.id }).from(orderShipping).where(eq(orderShipping.orderRequestId, order.id));
      if (ship) {
        const rows = await db.select({ id: shipments.id }).from(shipments).where(eq(shipments.orderShippingId, ship.id));
        if (rows.length) await db.delete(shipmentEvents).where(inArray(shipmentEvents.shipmentId, rows.map((r) => r.id)));
        await db.delete(shipments).where(eq(shipments.orderShippingId, ship.id));
        await db.delete(orderShipping).where(eq(orderShipping.id, ship.id));
      }
      await db.delete(orderRequestItems).where(eq(orderRequestItems.orderRequestId, order.id));
      await db.delete(orderRequests).where(eq(orderRequests.id, order.id));
    }
    await db.delete(productLogistics).where(eq(productLogistics.productId, productId));
    await db.delete(integrationSettings).where(eq(integrationSettings.provider, "speedy"));
  });

  const quote = () => signQuote({ provider: "speedy", serviceId: 505, deliveryType: "office", officeCode: "2", parcelsHash: hashParcels([{ weightKg: 2 }]), amountEur: 3.54, exp: Date.now() + 60_000 }, shippingQuoteSecret());
  async function placeOrder(status: "new" | "confirmed" = "confirmed", shipping: any = { quoteToken: quote(), provider: "speedy", deliveryType: "office", officeCode: "2" }) {
    const { requestNumber } = await createOrderRequest({ ...customer, items: [{ productSlug, quantity: 1 }], shipping });
    requestNumbers.push(requestNumber);
    const db = (await getDb())!;
    await db.update(orderRequests).set({ status }).where(eq(orderRequests.requestNumber, requestNumber));
    const [order] = await db.select().from(orderRequests).where(eq(orderRequests.requestNumber, requestNumber));
    return order;
  }

  it("creates a waybill for a confirmed order and is idempotent on a repeat click", async () => {
    const order = await placeOrder();
    const provider = fakeProvider();
    const first = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    const second = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    expect(first).toMatchObject({ state: "created", shipmentNumber: "900000001", parcelNumbers: ["900000001"], priceEur: 3.54, isTest: true });
    expect(second.id).toBe(first.id);
    expect(provider.calls.createShipment).toHaveBeenCalledTimes(1);
    const input = provider.calls.createShipment.mock.calls[0][0] as any;
    expect(input).toMatchObject({ serviceId: 505, reference: order.requestNumber, deliveryType: "office", officeCode: "2", payer: "recipient", parcels: [{ weightKg: 2 }], recipient: { name: customer.fullName, phone: customer.phone } });
  });

  it("refuses unconfirmed orders, pickup, and orders waiting for an individual quote", async () => {
    const provider = fakeProvider();
    const unconfirmed = await placeOrder("new");
    await expect(createShipmentForOrder({ orderRequestId: unconfirmed.id, actor, provider })).rejects.toThrow("Товарителница може да се създаде само за потвърдена поръчка.");
    const pickup = await placeOrder("confirmed", { deliveryType: "pickup" });
    await expect(createShipmentForOrder({ orderRequestId: pickup.id, actor, provider })).rejects.toThrow("Тази поръчка няма доставка с куриер.");
    const pending = await placeOrder("confirmed", { deliveryType: "quote_pending" });
    await expect(createShipmentForOrder({ orderRequestId: pending.id, actor, provider })).rejects.toThrow("Тази поръчка няма доставка с куриер.");
    expect(provider.calls.createShipment).not.toHaveBeenCalled();
  });

  it("creates only one waybill when two staff members click at once", async () => {
    const order = await placeOrder();
    const provider = fakeProvider({ createShipment: vi.fn(async () => { await new Promise((r) => setTimeout(r, 80)); return created; }) as any });
    const results = await Promise.allSettled([createShipmentForOrder({ orderRequestId: order.id, actor, provider }), createShipmentForOrder({ orderRequestId: order.id, actor, provider })]);
    expect((provider.createShipment as any).mock.calls).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toBe("Товарителницата вече се създава.");
  });

  it("after a timeout it looks the shipment up before ever creating again", async () => {
    const order = await placeOrder();
    const timeout = new SpeedyApiError("Speedy не отговори навреме.", "timeout", null, true);
    const provider = fakeProvider({ createShipment: vi.fn(async () => { throw timeout; }) as any });
    await expect(createShipmentForOrder({ orderRequestId: order.id, actor, provider })).rejects.toThrow("Резултатът от Speedy е неясен");
    expect((await getShipmentView(order.id))?.state).toBe("unknown");
    // the waybill did exist at Speedy: the next attempt adopts it instead of creating a duplicate
    provider.calls.findShipmentByRef.mockResolvedValueOnce({ shipmentNumber: "900000777", parcelNumbers: ["900000777"], priceEur: null, pickupDate: null, deliveryDeadline: null });
    const adopted = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    expect(adopted).toMatchObject({ state: "created", shipmentNumber: "900000777" });
    expect(provider.createShipment).toHaveBeenCalledTimes(1);
  });

  it("allows a new attempt only when the lookup proves nothing was created", async () => {
    const order = await placeOrder();
    let attempt = 0;
    const provider = fakeProvider({ createShipment: vi.fn(async () => { if (attempt++ === 0) throw new SpeedyApiError("Няма връзка със Speedy.", "network", null, true); return created; }) as any });
    await expect(createShipmentForOrder({ orderRequestId: order.id, actor, provider })).rejects.toThrow("Резултатът от Speedy е неясен");
    const view = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    expect(view.state).toBe("created");
    expect(provider.calls.findShipmentByRef).toHaveBeenCalledWith(order.requestNumber);
    expect(provider.createShipment).toHaveBeenCalledTimes(2);
  });

  it("records a definite Speedy rejection as failed with its message and allows a retry", async () => {
    const order = await placeOrder();
    let attempt = 0;
    const provider = fakeProvider({ createShipment: vi.fn(async () => { if (attempt++ === 0) throw new SpeedyApiError("Невалиден телефонен номер.", "1", 200, false); return created; }) as any });
    await expect(createShipmentForOrder({ orderRequestId: order.id, actor, provider })).rejects.toThrow("Невалиден телефонен номер.");
    expect((await getShipmentView(order.id))?.state).toBe("failed");
    expect((await createShipmentForOrder({ orderRequestId: order.id, actor, provider })).state).toBe("created");
  });

  it("enforces the configured cash-on-delivery rules", async () => {
    const db = (await getDb())!;
    const order = await placeOrder();
    const provider = fakeProvider();
    await expect(createShipmentForOrder({ orderRequestId: order.id, actor, provider, codAmountEur: 50 })).rejects.toThrow("Наложеният платеж не е разрешен за този куриер.");
    await db.insert(integrationSettings).values({ provider: "speedy", enabled: true, mode: "test", configJson: JSON.stringify({ codEnabled: true, codMaxEur: 100 }) });
    await expect(createShipmentForOrder({ orderRequestId: order.id, actor, provider, codAmountEur: 150 })).rejects.toThrow("Наложеният платеж надвишава зададения лимит от 100 €.");
    await createShipmentForOrder({ orderRequestId: order.id, actor, provider, codAmountEur: 80 });
    expect((provider.calls.createShipment.mock.calls[0][0] as any).codAmountEur).toBe(80);
    await db.delete(integrationSettings).where(eq(integrationSettings.provider, "speedy"));
  });

  it("returns the label, stores tracking events once, and cancels", async () => {
    const order = await placeOrder();
    const provider = fakeProvider();
    await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    expect((await getShipmentLabel({ orderRequestId: order.id, provider })).toString()).toContain("%PDF");
    expect(provider.calls.printLabel).toHaveBeenCalledWith(["900000001"]);
    await refreshTracking({ orderRequestId: order.id, provider });
    const view = await refreshTracking({ orderRequestId: order.id, provider });
    expect(view.events).toHaveLength(1);
    expect(view.events[0]).toMatchObject({ code: "148", label: "Получена информация за пратка" });
    const cancelled = await cancelShipmentForOrder({ orderRequestId: order.id, actor, provider, comment: "Клиентът отказа" });
    expect(cancelled.state).toBe("cancelled");
    expect(provider.calls.cancelShipment).toHaveBeenCalledWith("900000001", "Клиентът отказа");
    await expect(getShipmentLabel({ orderRequestId: order.id, provider })).rejects.toThrow("Няма активна товарителница.");
  });

  it("keeps the waybill when the courier refuses to cancel it", async () => {
    const order = await placeOrder();
    const provider = fakeProvider({ cancelShipment: vi.fn(async () => { throw new SpeedyApiError("Пратката не може да бъде отказана", "1", 200, false); }) as any });
    await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    await expect(cancelShipmentForOrder({ orderRequestId: order.id, actor, provider, comment: "x" })).rejects.toThrow("Пратката не може да бъде отказана");
    expect((await getShipmentView(order.id))?.state).toBe("created");
  });

  it("allows a fresh waybill after the previous one was cancelled, with its own reference", async () => {
    const order = await placeOrder();
    const provider = fakeProvider();
    const first = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    await cancelShipmentForOrder({ orderRequestId: order.id, actor, provider, comment: "Грешен адрес" });
    const second = await createShipmentForOrder({ orderRequestId: order.id, actor, provider });
    expect(second.id).not.toBe(first.id);
    expect(second.state).toBe("created");
    const references = provider.calls.createShipment.mock.calls.map((call) => (call[0] as any).reference);
    expect(new Set(references).size).toBe(2);
    expect(references.every((reference: string) => reference.length <= 20)).toBe(true);
  });
});
