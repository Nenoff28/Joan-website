import { orderShipping } from "../../drizzle/schema";
import { hashAddress, hashParcels, ShippingQuoteError, verifyQuote } from "./quoteToken";
import type { IntegrationConfig } from "./settings";
import type { ParcelPlan } from "./parcelPlanner";
import type { CourierId, DeliveryType, ShippingAddress } from "./types";

export type OrderShippingInput = {
  quoteToken?: string;
  provider?: CourierId;
  deliveryType: DeliveryType | "pickup" | "quote_pending";
  officeCode?: string;
  address?: ShippingAddress;
  /** The visitor could not get a confirmed price (courier outage); the operator quotes by hand. */
  unconfirmed?: boolean;
};
export type OrderShippingValues = Omit<typeof orderShipping.$inferInsert, "id" | "orderRequestId" | "createdAt" | "updatedAt" | "quoteAmountEur" | "quoteDeadline" | "codAmountEur"> & { quoteAmountEur: number | null; quoteDeadline: Date | null; codAmountEur: number | null };

const MISMATCH = "Офертата не съответства на избраната доставка.";

/** Decides what the order stores about delivery. The price comes only from the signed quote; anything the browser says about price is never read. */
export function resolveOrderShipping(args: { shipping: OrderShippingInput | undefined; plan: ParcelPlan; config: IntegrationConfig; secret: string; now?: number; isTest: boolean }): OrderShippingValues | null {
  const { shipping, plan, config, isTest } = args;
  if (!shipping) return null;
  const common = { payer: config.payer, isTest, codAmountEur: null, quoteDeadline: null };
  const parcelsJson = JSON.stringify(plan.status === "ok" ? plan.parcels : { missingProductIds: plan.missingProductIds, reasons: plan.reasons });
  const addressJson = shipping.address ? JSON.stringify(shipping.address) : null;

  if (shipping.deliveryType === "pickup") {
    return { ...common, provider: null, serviceId: null, deliveryType: "pickup", officeCode: null, addressJson: null, quoteAmountEur: null, parcelsJson, status: "confirmed", payer: null };
  }
  if (shipping.deliveryType === "quote_pending" || plan.status === "needs_review" || shipping.unconfirmed) {
    return { ...common, provider: shipping.provider ?? null, serviceId: null, deliveryType: shipping.deliveryType === "quote_pending" ? "quote_pending" : shipping.deliveryType, officeCode: shipping.officeCode ?? null, addressJson, quoteAmountEur: null, parcelsJson, status: "needs_review" };
  }

  if (!shipping.quoteToken) throw new ShippingQuoteError("Липсва потвърдена оферта за доставка.");
  const quote = verifyQuote(shipping.quoteToken, args.secret, args.now);
  const sameChoice = quote.provider === shipping.provider && quote.deliveryType === shipping.deliveryType && (shipping.deliveryType === "address"
    ? Boolean(shipping.address) && quote.addressHash === hashAddress(shipping.address!)
    : Boolean(shipping.officeCode) && quote.officeCode === shipping.officeCode);
  if (!sameChoice) throw new ShippingQuoteError(MISMATCH);
  if (quote.parcelsHash !== hashParcels(plan.parcels)) throw new ShippingQuoteError("Количката е променена. Преизчислете доставката.");
  return { ...common, provider: quote.provider, serviceId: quote.serviceId, deliveryType: quote.deliveryType, officeCode: shipping.officeCode ?? null, addressJson, quoteAmountEur: quote.amountEur, quoteDeadline: new Date(quote.exp), parcelsJson, status: "quoted" };
}
