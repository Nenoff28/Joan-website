import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, gte, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import { catalogueProducts, integrationOperations, integrationSettings, productLogistics } from "../drizzle/schema";
import { router } from "./_core/trpc";
import { assertPermission } from "./accessControl";
import { logAdminActivity } from "./catalogueService";
import { resolveIntegrationMode } from "./couriers/mode";
import { getOrderShippingAdminView, recalculateOrderShipping } from "./couriers/orderShippingAdmin";
import { INTEGRATION_PROVIDERS, ensureIntegrationRows, getSpeedyRuntime, speedyCredentialsConfigured } from "./couriers/registry";
import { parseIntegrationConfig, readProviderSettings } from "./couriers/settings";
import { describeRuntime } from "./couriers/shippingQuote";
import { getDb } from "./db";
import { permissionProcedure } from "./permissionProcedures";
import { cancelShipmentForOrder, createShipmentForOrder, getShipmentLabel, refreshTracking } from "./shipments";

const providerSchema = z.enum(["speedy", "econt", "zeron"]);
const read = permissionProcedure("integrations.read");
const write = permissionProcedure("integrations.write");
/** Waybills spend the courier contract's money, so they need the right to change orders and to see integrations. */
const shippingOrders = permissionProcedure("orders.write").use(({ ctx, next }) => {
  assertPermission(ctx.staff, "integrations.read");
  return next();
});
const shippingOrdersRead = permissionProcedure("orders.read");

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Базата данни не е налична." });
  return db;
}

const configSchema = z.object({
  allowedServiceIds: z.array(z.number().int().positive()).max(50),
  payer: z.enum(["recipient", "sender"]),
  shippingInTotal: z.boolean(),
  codEnabled: z.boolean(),
  codMaxEur: z.number().positive().max(1_000_000).nullable(),
  sender: z.object({ dropoffOfficeId: z.number().int().positive().optional() }).nullable(),
});
const optionalDecimal = (max: number) => z.number().min(0).max(max).nullable();

async function speedyRuntimeOrThrow() {
  const runtime = await getSpeedyRuntime();
  if (!runtime) throw new Error("Интеграцията със Speedy не е активна или няма данни за достъп.");
  return runtime;
}

export const integrationsRouter = router({
  overview: read.query(async () => {
    await ensureIntegrationRows();
    const db = await requireDb();
    const since = new Date(Date.now() - 24 * 3600_000);
    const stats = await db.select({ provider: integrationOperations.provider, ok: integrationOperations.ok, total: count() }).from(integrationOperations).where(gte(integrationOperations.createdAt, since)).groupBy(integrationOperations.provider, integrationOperations.ok);
    return Promise.all(INTEGRATION_PROVIDERS.map(async (meta) => {
      const settings = await readProviderSettings(meta.id);
      const credentials = meta.id === "speedy" && speedyCredentialsConfigured();
      return {
        provider: meta.id,
        name: meta.name,
        implemented: meta.implemented,
        enabled: settings.enabled,
        mode: settings.mode,
        credentialsConfigured: credentials,
        state: meta.implemented ? describeRuntime({ enabled: settings.enabled, mode: settings.mode }, process.env) : "not_started",
        lastSuccessAt: settings.lastSuccessAt,
        lastErrorAt: settings.lastErrorAt,
        lastErrorMessage: settings.lastErrorMessage,
        okLast24h: stats.find((s) => s.provider === meta.id && s.ok)?.total ?? 0,
        failedLast24h: stats.find((s) => s.provider === meta.id && !s.ok)?.total ?? 0,
        environment: process.env.INTEGRATIONS_ENV === "production" ? "production" : "local-test",
      };
    }));
  }),

  getSettings: read.input(z.object({ provider: providerSchema })).query(async ({ input }) => {
    await ensureIntegrationRows();
    const settings = await readProviderSettings(input.provider);
    return { provider: input.provider, enabled: settings.enabled, mode: settings.mode, config: settings.config, credentialsConfigured: input.provider === "speedy" && speedyCredentialsConfigured(), liveAllowed: process.env.INTEGRATIONS_ENV === "production" };
  }),

  saveSettings: write.input(z.object({ provider: providerSchema, enabled: z.boolean(), mode: z.enum(["test", "live"]), config: configSchema })).mutation(async ({ input, ctx }) => {
    if (!INTEGRATION_PROVIDERS.find((p) => p.id === input.provider)?.implemented && input.enabled) throw new Error("Тази интеграция още не е реализирана.");
    resolveIntegrationMode(input.mode, process.env);
    if (input.enabled && input.provider === "speedy" && !speedyCredentialsConfigured()) throw new Error("Липсват данни за достъп до Speedy в сървърната конфигурация.");
    await ensureIntegrationRows();
    const db = await requireDb();
    const config = parseIntegrationConfig(JSON.stringify(input.config));
    await db.update(integrationSettings).set({ enabled: input.enabled, mode: input.mode, configJson: JSON.stringify(config) }).where(eq(integrationSettings.provider, input.provider));
    await logAdminActivity(ctx.staff.id!, "integration.settings_saved", "integration", null, { provider: input.provider, enabled: input.enabled, mode: input.mode, payer: config.payer, shippingInTotal: config.shippingInTotal, codEnabled: config.codEnabled });
    return { ok: true };
  }),

  /** Calls the courier with the configured credentials; never returns the credentials or the raw upstream body. */
  testConnection: write.input(z.object({ provider: z.literal("speedy") })).mutation(async ({ ctx }) => {
    const started = Date.now();
    const runtime = await getSpeedyRuntime({ ignoreEnabled: true });
    if (!runtime) return { ok: false, durationMs: 0, message: speedyCredentialsConfigured() ? "Режимът не е разрешен в тази среда." : "Липсват данни за достъп в сървърната конфигурация." };
    try {
      const sites = await runtime.provider.searchSites("София");
      await logAdminActivity(ctx.staff.id!, "integration.connection_tested", "integration", null, { provider: "speedy", ok: true });
      return { ok: true, durationMs: Date.now() - started, message: sites.length ? "Връзката работи." : "Връзката работи, но не върна населени места." };
    } catch (error) {
      await logAdminActivity(ctx.staff.id!, "integration.connection_tested", "integration", null, { provider: "speedy", ok: false });
      return { ok: false, durationMs: Date.now() - started, message: error instanceof Error ? error.message : "Неуспешна връзка." };
    }
  }),

  operations: read.input(z.object({ provider: providerSchema.optional(), onlyFailed: z.boolean().optional(), limit: z.number().int().min(1).max(200).default(50) })).query(async ({ input }) => {
    const db = await requireDb();
    const filters = [input.provider ? eq(integrationOperations.provider, input.provider) : undefined, input.onlyFailed ? eq(integrationOperations.ok, false) : undefined].filter(Boolean) as ReturnType<typeof eq>[];
    return db.select().from(integrationOperations).where(filters.length ? and(...filters) : undefined).orderBy(desc(integrationOperations.id)).limit(input.limit);
  }),

  logistics: router({
    list: read.input(z.object({ query: z.string().trim().max(100).optional(), onlyMissing: z.boolean().optional(), limit: z.number().int().min(1).max(100).default(30), offset: z.number().int().min(0).default(0) })).query(async ({ input }) => {
      const db = await requireDb();
      const term = input.query ? `%${input.query.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
      const filters = [term ? or(like(catalogueProducts.name, term), like(catalogueProducts.sku, term)) : undefined, input.onlyMissing ? sql`${productLogistics.weightKg} IS NULL` : undefined, eq(catalogueProducts.isArchived, false)].filter(Boolean) as ReturnType<typeof eq>[];
      const rows = await db.select({ productId: catalogueProducts.id, name: catalogueProducts.name, sku: catalogueProducts.sku, logistics: productLogistics }).from(catalogueProducts).leftJoin(productLogistics, eq(productLogistics.productId, catalogueProducts.id)).where(and(...filters)).orderBy(catalogueProducts.name).limit(input.limit + 1).offset(input.offset);
      const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
      return {
        hasMore: rows.length > input.limit,
        items: rows.slice(0, input.limit).map((row) => ({
          productId: row.productId, name: row.name, sku: row.sku,
          weightKg: num(row.logistics?.weightKg), lengthCm: num(row.logistics?.lengthCm), widthCm: num(row.logistics?.widthCm), heightCm: num(row.logistics?.heightCm),
          unit: row.logistics?.unit ?? null, packQuantity: num(row.logistics?.packQuantity), palletQuantity: num(row.logistics?.palletQuantity),
          fragile: row.logistics?.fragile ?? false, oversized: row.logistics?.oversized ?? false, restricted: row.logistics?.restricted ?? false,
          verifiedAt: row.logistics?.verifiedAt ?? null,
        })),
      };
    }),
    save: write.input(z.object({
      productId: z.number().int().positive(),
      weightKg: optionalDecimal(100_000), lengthCm: optionalDecimal(100_000), widthCm: optionalDecimal(100_000), heightCm: optionalDecimal(100_000),
      unit: z.string().trim().max(16).nullable(), packQuantity: optionalDecimal(1_000_000), palletQuantity: optionalDecimal(1_000_000),
      fragile: z.boolean(), oversized: z.boolean(), restricted: z.boolean(),
    })).mutation(async ({ input, ctx }) => {
      const db = await requireDb();
      const [product] = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).where(eq(catalogueProducts.id, input.productId)).limit(1);
      if (!product) throw new Error("Продуктът не е намерен.");
      const dec = (v: number | null, scale: number) => (v === null ? null : v.toFixed(scale));
      const values = { weightKg: dec(input.weightKg, 3), lengthCm: dec(input.lengthCm, 1), widthCm: dec(input.widthCm, 1), heightCm: dec(input.heightCm, 1), unit: input.unit || null, packQuantity: dec(input.packQuantity, 3), palletQuantity: dec(input.palletQuantity, 3), fragile: input.fragile, oversized: input.oversized, restricted: input.restricted, verifiedAt: input.weightKg === null ? null : new Date(), verifiedBy: input.weightKg === null ? null : ctx.staff.id! };
      await db.insert(productLogistics).values({ productId: input.productId, ...values }).onDuplicateKeyUpdate({ set: values });
      await logAdminActivity(ctx.staff.id!, "product_logistics.saved", "product", input.productId, { weightKg: input.weightKg });
      return { ok: true };
    }),
  }),

  order: router({
    get: shippingOrdersRead.input(z.object({ orderRequestId: z.number().int().positive() })).query(({ input }) => getOrderShippingAdminView(input.orderRequestId)),
    recalculate: shippingOrders.input(z.object({ orderRequestId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
      const result = await recalculateOrderShipping(input.orderRequestId);
      await logAdminActivity(ctx.staff.id!, "shipping.recalculated", "order_request", input.orderRequestId, { priceEur: result.priceEur });
      return result;
    }),
    createShipment: shippingOrders.input(z.object({ orderRequestId: z.number().int().positive(), codAmountEur: z.number().positive().max(1_000_000).optional() })).mutation(async ({ input, ctx }) => {
      const runtime = await speedyRuntimeOrThrow();
      return createShipmentForOrder({ orderRequestId: input.orderRequestId, actor: { id: ctx.staff.id!, name: ctx.staff.name }, provider: runtime.provider, codAmountEur: input.codAmountEur });
    }),
    /** PDF as base64: the label is small (about 90 KB) and this keeps authorization in one place. */
    label: shippingOrdersRead.input(z.object({ orderRequestId: z.number().int().positive() })).mutation(async ({ input }) => {
      const runtime = await speedyRuntimeOrThrow();
      const pdf = await getShipmentLabel({ orderRequestId: input.orderRequestId, provider: runtime.provider });
      return { filename: `etiket-${input.orderRequestId}.pdf`, base64: pdf.toString("base64") };
    }),
    track: shippingOrdersRead.input(z.object({ orderRequestId: z.number().int().positive() })).mutation(async ({ input }) => {
      const runtime = await speedyRuntimeOrThrow();
      return refreshTracking({ orderRequestId: input.orderRequestId, provider: runtime.provider });
    }),
    cancelShipment: shippingOrders.input(z.object({ orderRequestId: z.number().int().positive(), comment: z.string().trim().min(3).max(500) })).mutation(async ({ input, ctx }) => {
      const runtime = await speedyRuntimeOrThrow();
      return cancelShipmentForOrder({ orderRequestId: input.orderRequestId, actor: { id: ctx.staff.id!, name: ctx.staff.name }, provider: runtime.provider, comment: input.comment });
    }),
  }),
});
