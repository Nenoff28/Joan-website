import { inArray } from "drizzle-orm";
import { productLogistics } from "../../drizzle/schema";
import type { PlanLine } from "./parcelPlanner";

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
