/**
 * True for at least 256 bits of key material, as produced by `openssl rand -hex 32` (64 hex chars)
 * or 32 random bytes in base64/base64url (43+ chars). A short or repetitive secret would let anyone
 * holding one of their own session cookies brute-force the key offline and sign an admin session.
 */
export function isStrongSecret(value: string) {
  const bitsPerChar = /^[0-9a-f]+$/i.test(value) ? 4 : 6;
  return value.replace(/=+$/, "").length * bitsPerChar >= 256 && new Set(value).size >= 10;
}

export const ENV = {
  /** Empty when missing or weak: callers then refuse to sign rather than sign with a guessable key. */
  get customerSessionSecret() {
    const secret = process.env.JOAN_CUSTOMER_SESSION_SECRET || process.env.JWT_SECRET || "";
    return isStrongSecret(secret) ? secret : "";
  },
  databaseUrl: process.env.DATABASE_URL ?? "",
  isProduction: process.env.NODE_ENV === "production",
};
