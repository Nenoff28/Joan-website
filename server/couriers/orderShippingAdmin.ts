import { eq } from "drizzle-orm";
import { orderRequestItems, orderRequests, orderShipping } from "../../drizzle/schema";
import { getDb } from "../db";
import { loadPlanLines } from "./cartPlan";
import { planParcels } from "./parcelPlanner";
import type { ShippingProvider } from "./provider";
import { getSpeedyRuntime, speedyCredentialsConfigured } from "./registry";
import { parseIntegrationConfig, readProviderSettings } from "./settings";
import { getShipmentView } from "../shipments";

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database connection is unavailable");
  return db;
}

/** What the order screen needs: the confirmed delivery choice, the waybill state and what the operator is allowed to do now. */
export async function getOrderShippingAdminView(orderRequestId: number) {
  const db = await requireDb();
  const [row] = await db.select({ order: orderRequests, shipping: orderShipping }).from(orderRequests).leftJoin(orderShipping, eq(orderShipping.orderRequestId, orderRequests.id)).where(eq(orderRequests.id, orderRequestId)).limit(1);
  if (!row) throw new Error("Поръчката не е намерена.");
  const { shipping, order } = row;
  if (!shipping) return { shipping: null, shipment: null, courier: null, canCreate: false, blockedReason: null as string | null };
  const settings = shipping.provider ? await readProviderSettings(shipping.provider) : null;
  const shipment = await getShipmentView(orderRequestId);
  let blockedReason: string | null = null;
  if (!shipping.provider || shipping.deliveryType === "pickup" || shipping.deliveryType === "quote_pending") blockedReason = "Тази поръчка няма доставка с куриер.";
  else if (shipping.status === "needs_review") blockedReason = "Липсват транспортни данни или цена. Попълнете логистичните данни и преизчислете доставката.";
  else if (order.status !== "confirmed") blockedReason = "Товарителница може да се създаде само за потвърдена поръчка.";
  else if (settings && !settings.enabled) blockedReason = "Интеграцията с куриера е изключена.";
  else if (shipping.provider === "speedy" && !speedyCredentialsConfigured()) blockedReason = "Липсват данни за достъп до куриера.";
  else if (shipping.provider !== "speedy") blockedReason = "Този куриер още не се поддържа за товарителници.";
  return {
    shipping: {
      provider: shipping.provider,
      serviceId: shipping.serviceId,
      deliveryType: shipping.deliveryType,
      officeCode: shipping.officeCode,
      address: shipping.addressJson ? JSON.parse(shipping.addressJson) : null,
      quoteAmountEur: shipping.quoteAmountEur === null ? null : Number(shipping.quoteAmountEur),
      payer: shipping.payer,
      status: shipping.status,
      isTest: shipping.isTest,
      parcels: JSON.parse(shipping.parcelsJson),
    },
    shipment,
    courier: settings ? { enabled: settings.enabled, mode: settings.mode, codEnabled: settings.config.codEnabled, codMaxEur: settings.config.codMaxEur } : null,
    canCreate: !blockedReason && shipment?.state !== "created",
    blockedReason,
  };
}

/** Re-plans the parcels from current transport data and asks the courier again. Used when an order was sent to review because data was missing. */
export async function recalculateOrderShipping(orderRequestId: number, deps: { provider?: ShippingProvider } = {}) {
  const db = await requireDb();
  const [row] = await db.select({ order: orderRequests, shipping: orderShipping }).from(orderRequests).innerJoin(orderShipping, eq(orderShipping.orderRequestId, orderRequests.id)).where(eq(orderRequests.id, orderRequestId)).limit(1);
  if (!row) throw new Error("Поръчката няма данни за доставка.");
  const { shipping } = row;
  if (!shipping.provider || shipping.deliveryType === "pickup" || shipping.deliveryType === "quote_pending") throw new Error("Тази поръчка няма доставка с куриер.");
  const items = await db.select({ productId: orderRequestItems.productId, quantity: orderRequestItems.quantity }).from(orderRequestItems).where(eq(orderRequestItems.orderRequestId, orderRequestId));
  const plan = planParcels(await loadPlanLines(db, items.filter((item): item is { productId: number; quantity: number } => item.productId !== null)));
  if (plan.status === "needs_review") throw new Error("Все още липсват транспортни данни за част от продуктите.");
  const provider = deps.provider ?? (await getSpeedyRuntime())?.provider;
  if (!provider) throw new Error("Интеграцията със Speedy не е активна.");
  const settings = await readProviderSettings("speedy");
  const quotes = await provider.quote({ deliveryType: shipping.deliveryType, officeCode: shipping.officeCode ?? undefined, address: shipping.addressJson ? JSON.parse(shipping.addressJson) : undefined, parcels: plan.parcels, payer: settings.config.payer });
  const preferred = quotes.find((quote) => quote.serviceId === shipping.serviceId) ?? [...quotes].sort((a, b) => a.priceEur - b.priceEur)[0];
  if (!preferred) throw new Error("Куриерът няма налична услуга за избраното място.");
  await db.update(orderShipping).set({ serviceId: preferred.serviceId, quoteAmountEur: preferred.priceEur.toFixed(2), parcelsJson: JSON.stringify(plan.parcels), payer: settings.config.payer, status: "quoted" }).where(eq(orderShipping.id, shipping.id));
  return { priceEur: preferred.priceEur, serviceName: preferred.serviceName };
}
