import { z } from "zod";
import { publicProcedure, router } from "./_core/trpc";
import { planForCart, shippingQuoteSecret } from "./couriers/cartPlan";
import { getSpeedyOffices, getSpeedyRuntime } from "./couriers/registry";
import { shippingService } from "./couriers/shippingService";
import { clientAddress } from "./_core/clientAddress";
import { buildShippingQuote, createQuoteLimiter, type QuoteCache, type QuoteResult } from "./couriers/shippingQuote";
import type { CourierOffice } from "./couriers/types";
import { getDb } from "./db";

const limitQuote = createQuoteLimiter(30);
const quoteCache: QuoteCache = new Map();
const itemsSchema = z.array(z.object({ productSlug: z.string().trim().min(3).max(160), quantity: z.number().int().min(1).max(100_000) })).min(1).max(99);
const addressSchema = z.object({
  siteId: z.number().int().positive(),
  city: z.string().trim().min(1).max(160),
  postcode: z.string().trim().min(1).max(20),
  street: z.string().trim().min(1).max(160),
  streetNo: z.string().trim().min(1).max(32),
  details: z.string().trim().max(300).optional(),
});
const SPEEDY_OFF = "Доставката със Speedy не е налична в момента.";

export const shippingRouter = router({
  /** Offices and lockers for the checkout map: Speedy through the new provider, Econt through the existing estimate adapter until its own stage. */
  offices: publicProcedure.query(async (): Promise<CourierOffice[]> => {
    const [speedy, others] = await Promise.all([getSpeedyOffices(), shippingService().offices()]);
    return [...others, ...speedy];
  }),

  /** Econt's indicative price for a fixed parcel. Speedy never uses this: its price comes only from `quote`. */
  estimate: publicProcedure
    .input(z.object({ courier: z.literal("econt"), officeCode: z.string().trim().min(1).max(32) }))
    .query(({ input, ctx }) => shippingService().quote(input.courier, input.officeCode, clientAddress(ctx.req))),

  /** Lets the checkout hide Speedy options when the integration is off. */
  available: publicProcedure.query(async () => ({ speedy: Boolean(await getSpeedyRuntime()) })),

  sites: publicProcedure.input(z.object({ query: z.string().trim().min(2).max(60) })).query(async ({ input, ctx }) => {
    limitQuote(clientAddress(ctx.req));
    const runtime = await getSpeedyRuntime();
    if (!runtime) return [];
    try { return await runtime.provider.searchSites(input.query); } catch { return []; }
  }),

  /** Server-side price for the current cart and choice. The result carries signed tokens; the browser can never set a price. */
  quote: publicProcedure
    .input(z.object({ items: itemsSchema, deliveryType: z.enum(["office", "locker", "address"]), officeCode: z.string().trim().min(1).max(32).optional(), address: addressSchema.optional() }))
    .query(async ({ input, ctx }): Promise<QuoteResult> => {
      limitQuote(clientAddress(ctx.req));
      const runtime = await getSpeedyRuntime();
      if (!runtime) return { status: "unavailable", message: SPEEDY_OFF };
      if (input.deliveryType !== "address" && !input.officeCode) return { status: "unavailable", message: "Изберете офис или автомат." };
      const db = await getDb();
      if (!db) return { status: "unavailable", message: SPEEDY_OFF };
      const plan = await planForCart(db, input.items);
      return buildShippingQuote({
        plan,
        provider: runtime.provider,
        config: runtime.settings.config,
        secret: shippingQuoteSecret(),
        request: { deliveryType: input.deliveryType, officeCode: input.officeCode, address: input.address },
        cache: quoteCache,
      });
    }),
});
