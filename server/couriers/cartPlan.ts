import { and, eq, inArray } from "drizzle-orm";
import { catalogueProducts, productLogistics } from "../../drizzle/schema";
import { planParcels, type PlanLine } from "./parcelPlanner";

type Reader = { select: (...args: any[]) => any };

/** Joins cart lines with their transport data; products without a row get `logistics: null` and end up in operator review. */
export async function loadPlanLines(db: Reader, items: { productId: number; quantity: number }[]): Promise<PlanLine[]> {
  if (!items.length) return [];
  const rows: (typeof productLogistics.$inferSelect)[] = await db.select().from(productLogistics).where(inArray(productLogistics.productId, items.map((item) => item.productId)));
  const byProduct = new Map(rows.map((row) => [row.productId, row]));
  return items.map((item) => ({ productId: item.productId, quantity: item.quantity, logistics: byProduct.get(item.productId) ?? null }));
}

/** Quote tokens are signed with the same server secret as customer sessions; an empty secret would make them forgeable. */
export function shippingQuoteSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.JOAN_CUSTOMER_SESSION_SECRET || env.JWT_SECRET || "";
  if (secret.length < 16) throw new Error("Липсва сървърен ключ за подписване на офертите за доставка.");
  return secret;
}

/** Resolves slugs from the browser to product ids and plans the parcels from stored transport data. The browser never supplies weights. */
export async function planForCart(db: Reader, items: { productSlug: string; quantity: number }[]) {
  const slugs = Array.from(new Set(items.map((item) => item.productSlug)));
  const rows: { id: number; slug: string }[] = await db.select({ id: catalogueProducts.id, slug: catalogueProducts.slug }).from(catalogueProducts).where(and(inArray(catalogueProducts.slug, slugs), eq(catalogueProducts.isActive, true), eq(catalogueProducts.isArchived, false)));
  const bySlug = new Map(rows.map((row) => [row.slug, row.id]));
  const merged = new Map<number, number>();
  for (const item of items) {
    const id = bySlug.get(item.productSlug);
    if (!id) throw new Error("Един от продуктите в количката не е наличен.");
    merged.set(id, (merged.get(id) ?? 0) + item.quantity);
  }
  return planParcels(await loadPlanLines(db, Array.from(merged, ([productId, quantity]) => ({ productId, quantity }))));
}
