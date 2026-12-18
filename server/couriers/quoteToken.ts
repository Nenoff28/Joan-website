import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { CourierId, DeliveryType, Parcel } from "./types";

export type QuotePayload = {
  provider: CourierId;
  serviceId: number;
  deliveryType: DeliveryType;
  officeCode?: string;
  /** Hash of the delivery address, set for address deliveries. */
  addressHash?: string;
  parcelsHash: string;
  amountEur: number;
  /** Unix ms. */
  exp: number;
};

export const QUOTE_TTL_MS = 15 * 60_000;

/** The customer's delivery quote no longer fits the order (expired, other choice, cart changed): checkout must fetch a fresh one. */
export class ShippingQuoteError extends Error {}
const INVALID = "Офертата за доставка е невалидна или изтекла.";

export function hashParcels(parcels: Parcel[]): string {
  return createHash("sha256").update(JSON.stringify(parcels.map((p) => [p.weightKg, p.lengthCm ?? null, p.widthCm ?? null, p.heightCm ?? null]))).digest("hex").slice(0, 32);
}

export function hashAddress(address: { siteId?: number; city: string; postcode: string; street?: string; streetNo?: string; details?: string }): string {
  return createHash("sha256").update(JSON.stringify([address.siteId ?? null, address.city, address.postcode, address.street ?? "", address.streetNo ?? "", address.details ?? ""])).digest("hex").slice(0, 32);
}

const mac = (body: string, secret: string) => createHmac("sha256", `shipping-quote:${secret}`).update(body).digest("base64url");

/** `payload.signature`: the price a customer sees is the price the server confirmed, and nothing the browser sends can change it. */
export function signQuote(payload: QuotePayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(body, secret)}`;
}

export function verifyQuote(token: string, secret: string, nowMs: number = Date.now()): QuotePayload {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new ShippingQuoteError(INVALID);
  const expected = Buffer.from(mac(parts[0], secret));
  const actual = Buffer.from(parts[1]);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new ShippingQuoteError(INVALID);
  let payload: QuotePayload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { throw new ShippingQuoteError(INVALID); }
  if (typeof payload?.exp !== "number" || payload.exp < nowMs || typeof payload.amountEur !== "number") throw new ShippingQuoteError(INVALID);
  return payload;
}
