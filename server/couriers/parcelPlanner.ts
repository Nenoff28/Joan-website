import type { Parcel } from "./types";

export type LogisticsRow = { weightKg: string | number | null; restricted: boolean; oversized: boolean };
export type PlanLine = { productId: number; quantity: number; logistics: LogisticsRow | null };
export type ParcelPlan =
  | { status: "ok"; parcels: Parcel[]; totalWeightKg: number }
  | { status: "needs_review"; missingProductIds: number[]; reasons: ("no_weight" | "restricted" | "oversized")[] };

/** Turns cart lines into parcels. Never guesses: unknown, restricted or oversized goods go to an operator for an individual quote.
 * shortcut: one parcel per order; splitting rules (max weight per parcel, pallets) are agreed with the courier before they are coded. */
export function planParcels(lines: PlanLine[]): ParcelPlan {
  const missingProductIds: number[] = [];
  const reasons = new Set<"no_weight" | "restricted" | "oversized">();
  let grams = 0;
  for (const line of lines) {
    const weight = line.logistics?.weightKg == null ? NaN : Number(line.logistics.weightKg);
    if (!(weight > 0)) {
      missingProductIds.push(line.productId);
      reasons.add("no_weight");
      continue;
    }
    if (line.logistics?.restricted) reasons.add("restricted");
    if (line.logistics?.oversized) reasons.add("oversized");
    grams += Math.round(weight * 1000) * line.quantity;
  }
  if (!lines.length || reasons.size) return { status: "needs_review", missingProductIds, reasons: Array.from(reasons) };
  const totalWeightKg = grams / 1000;
  return { status: "ok", parcels: [{ weightKg: totalWeightKg }], totalWeightKg };
}
