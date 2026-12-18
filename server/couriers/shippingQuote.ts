import { createHash } from "node:crypto";
import type { ParcelPlan } from "./parcelPlanner";
import type { ShippingProvider } from "./provider";
import { QUOTE_TTL_MS, hashAddress, hashParcels, signQuote } from "./quoteToken";
import type { IntegrationConfig } from "./settings";
import { SpeedyApiError } from "./speedy/client";
import { setBounded } from "../_core/boundedCache";
import type { DeliveryType, ShippingAddress, ShippingQuote } from "./types";

export type QuoteRequest = { deliveryType: DeliveryType; officeCode?: string; address?: ShippingAddress };
export type SignedQuote = { serviceId: number; serviceName: string; priceEur: number; deliveryDeadline: string | null; token: string };
export type QuoteResult =
  | { status: "ok"; quotes: SignedQuote[]; payer: "recipient" | "sender"; shippingInTotal: boolean }
  | { status: "needs_review"; message: string }
  | { status: "invalid_address"; message: string }
  | { status: "unavailable"; message: string };
export type QuoteCache = Map<string, { expiresAt: number; quotes: ShippingQuote[] }>;

export type RuntimeState = "ready" | "disabled" | "no_credentials" | "live_forbidden";

/** One place that decides whether a courier may be used right now. */
export function describeRuntime(settings: { enabled: boolean; mode: "test" | "live" }, env: Record<string, string | undefined>): RuntimeState {
  if (!settings.enabled) return "disabled";
  if (!env.SPEEDY_API_USERNAME || !env.SPEEDY_API_PASSWORD) return "no_credentials";
  if (settings.mode === "live" && env.INTEGRATIONS_ENV !== "production") return "live_forbidden";
  return "ready";
}

const UNAVAILABLE = "Доставката със Speedy временно не може да бъде изчислена.";

/** Asks the courier for prices and signs every one of them: the browser later sends back only a token, never a price. */
export async function buildShippingQuote(args: { plan: ParcelPlan; provider: Pick<ShippingProvider, "quote" | "validateAddress">; config: IntegrationConfig; secret: string; request: QuoteRequest; now?: number; cache?: QuoteCache }): Promise<QuoteResult> {
  const now = args.now ?? Date.now();
  if (args.plan.status === "needs_review") return { status: "needs_review", message: "Доставката се уточнява от оператор." };
  const { request, plan } = args;
  const parcelsHash = hashParcels(plan.parcels);
  const addressHash = request.deliveryType === "address" && request.address ? hashAddress(request.address) : undefined;
  const cacheKey = createHash("sha256").update(JSON.stringify([request.deliveryType, request.officeCode ?? null, addressHash ?? null, parcelsHash, args.config.payer, args.config.allowedServiceIds])).digest("hex");

  let quotes = args.cache?.get(cacheKey)?.expiresAt && args.cache.get(cacheKey)!.expiresAt > now ? args.cache.get(cacheKey)!.quotes : null;
  if (!quotes) {
    try {
      if (request.deliveryType === "address") {
        if (!request.address) return { status: "invalid_address", message: "Въведете адрес за доставка." };
        const validation = await args.provider.validateAddress(request.address);
        if (!validation.ok) return { status: "invalid_address", message: validation.message ?? "Адресът не е разпознат от куриера." };
      }
      quotes = await args.provider.quote({ ...request, parcels: plan.parcels, payer: args.config.payer });
    } catch (error) {
      // A definite refusal (for example a locker that cannot take this parcel) reads differently from an outage, but neither may leak the courier's raw text.
      if (error instanceof SpeedyApiError && !error.retryable) return { status: "unavailable", message: "Куриерът не може да достави тази пратка до избраното място." };
      return { status: "unavailable", message: UNAVAILABLE };
    }
    if (args.cache) setBounded(args.cache, cacheKey, { expiresAt: now + QUOTE_TTL_MS, quotes }, 2000, now);
  }
  if (!quotes.length) return { status: "unavailable", message: "Куриерът няма налична услуга за избраното място." };

  const signed = [...quotes].sort((a, b) => a.priceEur - b.priceEur).map((quote): SignedQuote => ({
    serviceId: quote.serviceId,
    serviceName: quote.serviceName,
    priceEur: quote.priceEur,
    deliveryDeadline: quote.deliveryDeadline,
    token: signQuote({ provider: quote.provider, serviceId: quote.serviceId, deliveryType: request.deliveryType, officeCode: request.officeCode, addressHash, parcelsHash, amountEur: quote.priceEur, exp: now + QUOTE_TTL_MS }, args.secret),
  }));
  return { status: "ok", quotes: signed, payer: args.config.payer, shippingInTotal: args.config.shippingInTotal };
}

/** Per-visitor limit for the public price endpoints; protects the courier's calculator, not a security boundary. */
export function createQuoteLimiter(perMinute: number, now: () => number = Date.now) {
  const seen = new Map<string, { expiresAt: number; count: number }>();
  return (visitor: string) => {
    const entry = seen.get(visitor);
    if (!entry || now() >= entry.expiresAt) {
      setBounded(seen, visitor, { expiresAt: now() + 60_000, count: 1 }, 10_000, now());
      return;
    }
    if (entry.count >= perMinute) throw new Error("Твърде много заявки за цена. Опитайте след минута.");
    entry.count += 1;
  };
}
