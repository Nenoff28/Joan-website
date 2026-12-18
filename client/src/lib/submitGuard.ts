/** The server signs a delivery quote for 15 minutes (server/couriers/quoteToken.ts QUOTE_TTL_MS); refresh it a little before that. */
export const QUOTE_FRESH_MS = 12 * 60_000;

export function quoteNeedsRefresh(quotedAt: number | undefined, now = Date.now()) {
  return quotedAt !== undefined && now - quotedAt > QUOTE_FRESH_MS;
}

/**
 * React Query flips `isPending` a macrotask after `mutate`, so a fast second click can slip past a disabled button.
 * A ref lock closes that gap: a submit that arrives while one is running is dropped.
 */
export async function runExclusive<T>(lock: { current: boolean }, task: () => Promise<T>): Promise<T | undefined> {
  if (lock.current) return undefined;
  lock.current = true;
  try {
    return await task();
  } finally {
    lock.current = false;
  }
}

export type OrderAttempt = { payload: string; key: string };

/** Same order content keeps the same idempotency key, so a retry after a lost response returns the first order. */
export function orderAttempt(previous: OrderAttempt | null, payload: string): OrderAttempt {
  if (previous?.payload === payload) return previous;
  // getRandomValues works on plain http too, unlike crypto.randomUUID.
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { payload, key };
}
