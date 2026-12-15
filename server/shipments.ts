import { and, asc, desc, eq, sql } from "drizzle-orm";
import { orderRequests, orderShipping, shipmentEvents, shipments } from "../drizzle/schema";
import { logAdminActivity } from "./catalogueService";
import type { CreateShipmentInput, ShippingProvider } from "./couriers/provider";
import { readProviderSettings } from "./couriers/settings";
import { SpeedyApiError } from "./couriers/speedy/client";
import type { Parcel, ShipmentRef } from "./couriers/types";
import { getDb } from "./db";

type Actor = { id: number; name: string };
export type ShipmentView = {
  id: number;
  provider: string;
  reference: string;
  state: (typeof shipments.$inferSelect)["state"];
  shipmentNumber: string | null;
  parcelNumbers: string[];
  priceEur: number | null;
  pickupDate: string | null;
  deliveryDeadline: Date | null;
  isTest: boolean;
  events: { code: string; label: string; place: string | null; occurredAt: Date }[];
};

/** A claim younger than this is treated as another operator still working; older means that request died before recording a result. */
const STALE_CLAIM_MINUTES = 2;
const ALREADY_CREATING = "Товарителницата вече се създава.";

async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database connection is unavailable");
  return db;
}

function isDuplicate(error: unknown) {
  const err = error as { code?: unknown; errno?: unknown; cause?: { code?: unknown; errno?: unknown } };
  return [err?.code, err?.cause?.code].includes("ER_DUP_ENTRY") || [err?.errno, err?.cause?.errno].includes(1062);
}

function toView(row: typeof shipments.$inferSelect, isTestFallback: boolean, events: ShipmentView["events"] = []): ShipmentView {
  return {
    id: row.id,
    provider: row.provider,
    reference: row.idempotencyKey,
    state: row.state,
    shipmentNumber: row.shipmentNumber,
    parcelNumbers: row.parcelNumbersJson ? JSON.parse(row.parcelNumbersJson) : [],
    priceEur: row.priceEur === null ? null : Number(row.priceEur),
    pickupDate: row.pickupDate,
    deliveryDeadline: row.deliveryDeadline,
    isTest: row.isTest ?? isTestFallback,
    events,
  };
}

async function loadContext(orderRequestId: number) {
  const db = await requireDb();
  const [row] = await db.select({ order: orderRequests, shipping: orderShipping }).from(orderRequests).leftJoin(orderShipping, eq(orderShipping.orderRequestId, orderRequests.id)).where(eq(orderRequests.id, orderRequestId)).limit(1);
  if (!row) throw new Error("Поръчката не е намерена.");
  return { db, order: row.order, shipping: row.shipping };
}

async function latestShipment(db: Awaited<ReturnType<typeof requireDb>>, orderShippingId: number) {
  const rows = await db.select().from(shipments).where(eq(shipments.orderShippingId, orderShippingId)).orderBy(desc(shipments.id));
  return { rows, current: rows.find((row) => row.state === "created") ?? rows[0] };
}

async function eventsFor(db: Awaited<ReturnType<typeof requireDb>>, shipmentId: number) {
  const rows = await db.select().from(shipmentEvents).where(eq(shipmentEvents.shipmentId, shipmentId)).orderBy(desc(shipmentEvents.occurredAt), asc(shipmentEvents.id));
  return rows.map((row) => ({ code: row.code, label: row.label, place: row.place, occurredAt: row.occurredAt }));
}

export async function getShipmentView(orderRequestId: number): Promise<ShipmentView | null> {
  const { db, shipping } = await loadContext(orderRequestId);
  if (!shipping) return null;
  const { current } = await latestShipment(db, shipping.id);
  return current ? toView(current, shipping.isTest, await eventsFor(db, current.id)) : null;
}

function parseDeadline(value: string | null): Date | null {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

async function recordCreated(db: Awaited<ReturnType<typeof requireDb>>, id: number, ref: ShipmentRef) {
  await db.update(shipments).set({
    state: "created",
    shipmentNumber: ref.shipmentNumber,
    parcelNumbersJson: JSON.stringify(ref.parcelNumbers),
    priceEur: ref.priceEur === null ? null : ref.priceEur.toFixed(2),
    pickupDate: ref.pickupDate,
    deliveryDeadline: parseDeadline(ref.deliveryDeadline),
  }).where(eq(shipments.id, id));
}

/** Creates the waybill for a confirmed order. Safe to call repeatedly: the unique reference guarantees one waybill per attempt, and an unclear result is resolved by looking the waybill up at the courier, never by creating a second one. */
export async function createShipmentForOrder(args: { orderRequestId: number; actor: Actor; provider: ShippingProvider; codAmountEur?: number }): Promise<ShipmentView> {
  const { db, order, shipping } = await loadContext(args.orderRequestId);
  if (order.status !== "confirmed") throw new Error("Товарителница може да се създаде само за потвърдена поръчка.");
  if (!shipping || !shipping.provider || shipping.deliveryType === "pickup" || shipping.deliveryType === "quote_pending") throw new Error("Тази поръчка няма доставка с куриер.");
  if (shipping.status === "needs_review" || !shipping.serviceId) throw new Error("Доставката още няма потвърдена цена. Първо уточнете индивидуална оферта.");
  const parcels: Parcel[] = JSON.parse(shipping.parcelsJson);
  if (!Array.isArray(parcels) || !parcels.length) throw new Error("Липсват данни за колетите.");

  const settings = await readProviderSettings(shipping.provider as "speedy" | "econt");
  const cod = args.codAmountEur;
  if (cod !== undefined) {
    if (!(cod > 0)) throw new Error("Невалидна сума за наложен платеж.");
    if (!settings.config.codEnabled) throw new Error("Наложеният платеж не е разрешен за този куриер.");
    if (settings.config.codMaxEur !== null && cod > settings.config.codMaxEur) throw new Error(`Наложеният платеж надвишава зададения лимит от ${settings.config.codMaxEur} €.`);
  }

  const { rows, current } = await latestShipment(db, shipping.id);
  if (current?.state === "created") return toView(current, shipping.isTest, await eventsFor(db, current.id));

  // A previous attempt whose result we do not know: ask the courier first.
  let row = rows.find((r) => r.state === "creating" || r.state === "unknown" || r.state === "failed");
  if (row?.state === "creating" && Date.now() - row.updatedAt.getTime() < STALE_CLAIM_MINUTES * 60_000) throw new Error(ALREADY_CREATING);
  if (row && row.state !== "failed") {
    const found = await args.provider.findShipmentByRef(row.idempotencyKey);
    if (found) {
      await recordCreated(db, row.id, found);
      await logAdminActivity(args.actor.id, "shipment.adopted", "order_request", order.id, { provider: shipping.provider, shipmentNumber: found.shipmentNumber });
      return (await getShipmentView(order.id))!;
    }
  }

  const reference = row?.idempotencyKey ?? (rows.length ? `${order.requestNumber}-${rows.length + 1}` : order.requestNumber);
  if (row) {
    // Compare-and-swap so two operators resuming the same attempt cannot both go on.
    const [result] = await db.update(shipments).set({ state: "creating" }).where(and(eq(shipments.id, row.id), eq(shipments.state, row.state), ...(row.state === "creating" ? [sql`${shipments.updatedAt} < (NOW() - INTERVAL ${sql.raw(String(STALE_CLAIM_MINUTES))} MINUTE)`] : [])));
    if (!(result as { affectedRows?: number }).affectedRows) throw new Error(ALREADY_CREATING);
  } else {
    try {
      const [inserted] = await db.insert(shipments).values({ orderShippingId: shipping.id, provider: shipping.provider, idempotencyKey: reference, state: "creating", isTest: shipping.isTest, createdBy: args.actor.id });
      row = { id: (inserted as { insertId: number }).insertId } as typeof shipments.$inferSelect;
    } catch (error) {
      if (isDuplicate(error)) throw new Error(ALREADY_CREATING);
      throw error;
    }
  }

  const input: CreateShipmentInput = {
    deliveryType: shipping.deliveryType,
    officeCode: shipping.officeCode ?? undefined,
    address: shipping.addressJson ? JSON.parse(shipping.addressJson) : undefined,
    parcels,
    payer: shipping.payer ?? settings.config.payer,
    codAmountEur: cod,
    serviceId: shipping.serviceId,
    reference,
    recipient: { name: order.fullName, phone: order.phone, email: order.email },
  };
  try {
    const ref = await args.provider.createShipment(input);
    await recordCreated(db, row.id, ref);
    await logAdminActivity(args.actor.id, "shipment.created", "order_request", order.id, { provider: shipping.provider, shipmentNumber: ref.shipmentNumber, isTest: shipping.isTest });
    return (await getShipmentView(order.id))!;
  } catch (error) {
    // shortcut: only SpeedyApiError separates "rejected" from "unclear"; Econt needs the same split when it arrives.
    if (error instanceof SpeedyApiError && !error.retryable) {
      await db.update(shipments).set({ state: "failed" }).where(eq(shipments.id, row.id));
      throw new Error(error.message);
    }
    await db.update(shipments).set({ state: "unknown" }).where(eq(shipments.id, row.id));
    throw new Error("Резултатът от Speedy е неясен. Товарителницата може да е създадена: проверете и опитайте отново, без да създавате дубликат.");
  }
}

async function activeShipment(orderRequestId: number) {
  const { db, shipping } = await loadContext(orderRequestId);
  const { current } = shipping ? await latestShipment(db, shipping.id) : { current: undefined };
  if (!shipping || !current || current.state !== "created" || !current.shipmentNumber) throw new Error("Няма активна товарителница.");
  return { db, shipping, shipment: current, parcelNumbers: JSON.parse(current.parcelNumbersJson ?? "[]") as string[] };
}

export async function getShipmentLabel(args: { orderRequestId: number; provider: ShippingProvider }): Promise<Buffer> {
  const { parcelNumbers, shipment } = await activeShipment(args.orderRequestId);
  return args.provider.printLabel(parcelNumbers.length ? parcelNumbers : [shipment.shipmentNumber!]);
}

export async function refreshTracking(args: { orderRequestId: number; provider: ShippingProvider }): Promise<ShipmentView> {
  const { db, shipment, parcelNumbers } = await activeShipment(args.orderRequestId);
  for (const parcel of parcelNumbers.slice(0, 10)) {
    const events = await args.provider.track(parcel);
    for (const event of events) {
      const occurredAt = new Date(event.occurredAt);
      if (Number.isNaN(occurredAt.getTime())) continue;
      await db.insert(shipmentEvents).values({ shipmentId: shipment.id, code: event.code.slice(0, 32), label: event.label.slice(0, 255), place: event.place?.slice(0, 160) ?? null, occurredAt }).onDuplicateKeyUpdate({ set: { code: event.code.slice(0, 32) } });
    }
  }
  return (await getShipmentView(args.orderRequestId))!;
}

export async function cancelShipmentForOrder(args: { orderRequestId: number; actor: Actor; provider: ShippingProvider; comment: string }): Promise<ShipmentView> {
  const { db, shipment, shipping } = await activeShipment(args.orderRequestId);
  await args.provider.cancelShipment(shipment.shipmentNumber!, args.comment);
  await db.update(shipments).set({ state: "cancelled", cancelledAt: new Date() }).where(eq(shipments.id, shipment.id));
  await logAdminActivity(args.actor.id, "shipment.cancelled", "order_request", args.orderRequestId, { provider: shipping.provider, shipmentNumber: shipment.shipmentNumber });
  return (await getShipmentView(args.orderRequestId))!;
}
