export const MAX_ITEM_QUANTITY = 9999;

/** Whole number in 1..MAX_ITEM_QUANTITY; anything unusable becomes 1. */
export function safeQuantity(value: number) {
  return Number.isFinite(value) ? Math.max(1, Math.min(Math.floor(value), MAX_ITEM_QUANTITY)) : 1;
}

/** Typed quantity text: digits only (max 4); quantity is null while the text is not a usable number yet. */
export function parseQuantityInput(raw: string) {
  const text = raw.replace(/\D/g, "").slice(0, 4);
  const n = Number(text);
  return { text, quantity: n >= 1 ? Math.min(n, MAX_ITEM_QUANTITY) : null };
}
