// Prices travel as "2.71€" (parsed elsewhere for totals and structured data); only the shown text uses the Bulgarian "2,71 €".
export function displayPrice(price: string | null | undefined) {
  if (!price) return price ?? undefined;
  const match = price.match(/^(\d+)\.(\d{2})\s*€$/);
  return match ? `${match[1]},${match[2]} €` : price;
}

/** "12.50€" → 1250. Whole cents keep totals exact (0.10 + 0.20 is 0.30, not 0.30000000000000004); null = no price. */
export function priceCents(price: string | null | undefined): number | null {
  const match = price?.trim().match(/^(\d+)(?:[.,](\d{1,2}))?\s*€?$/);
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "0").padEnd(2, "0")) : null;
}

/** Display total of cart lines in euro; lines without a price count as 0, as the cart always did. The server computes the real order total. */
export function sumPrices(lines: ReadonlyArray<{ price?: string | null; quantity: number }>) {
  return lines.reduce((cents, line) => cents + (priceCents(line.price) ?? 0) * line.quantity, 0) / 100;
}
