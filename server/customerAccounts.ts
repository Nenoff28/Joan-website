import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";
import { customerAddresses, customerCredentials, customerProfiles, orderRequestItems, orderRequests, orderStatusHistory } from "../drizzle/schema";
import { ENV } from "./_core/env";
import { getDb } from "./db";
import { getHistoricalOrdersForCustomer } from "./legacyOrders";

const CUSTOMER_SESSION_COOKIE = "__Host-joan_customer_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
export const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_SCRYPT_COST = 16_384;
const PASSWORD_SCRYPT_BLOCK_SIZE = 8;
const PASSWORD_SCRYPT_PARALLELIZATION = 1;
const PASSWORD_SCRYPT_KEY_LENGTH = 64;

type CustomerStatus = "pending_activation" | "active" | "disabled";

function requiredDb() {
  return getDb().then((db) => {
    if (!db) throw new Error("Database connection is unavailable");
    return db;
  });
}

function normalizedText(value: unknown, maxLength = 512) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function normalizedEmail(value: unknown) {
  return normalizedText(value, 320).toLocaleLowerCase("en-US");
}

/** Publicly shared normalizer: customer emails are compared case-insensitively. */
export function normalizeCustomerEmail(value: unknown) {
  return normalizedEmail(value);
}


/** Staff username: 3-40 chars of a-z 0-9 . _ - (first must be a letter or digit) after trim + lower-case; null when invalid (never contains "@"). */
export function normalizeStaffUsername(value: unknown): string | null {
  const username = normalizedText(value, 64).toLocaleLowerCase("en-US");
  return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(username) ? username : null;
}

/** Length rules live at the entry points (registration, admin forms); only an empty password is refused here. */
export function hashCustomerPassword(password: string) {
  if (!password) throw new Error("Паролата не може да е празна.");
  const salt = randomBytes(16).toString("base64url");
  const derived = scryptSync(password, salt, PASSWORD_SCRYPT_KEY_LENGTH, { N: PASSWORD_SCRYPT_COST, r: PASSWORD_SCRYPT_BLOCK_SIZE, p: PASSWORD_SCRYPT_PARALLELIZATION, maxmem: 64 * 1024 * 1024 }).toString("base64url");
  return `scrypt-v1$${PASSWORD_SCRYPT_COST}$${PASSWORD_SCRYPT_BLOCK_SIZE}$${PASSWORD_SCRYPT_PARALLELIZATION}$${salt}$${derived}`;
}

export function verifyCustomerPassword(password: string, storedHash: string) {
  const [version, cost, blockSize, parallelization, salt, expected] = storedHash.split("$");
  if (version !== "scrypt-v1" || !cost || !blockSize || !parallelization || !salt || !expected) return false;
  try {
    const derived = scryptSync(password, salt, PASSWORD_SCRYPT_KEY_LENGTH, { N: Number(cost), r: Number(blockSize), p: Number(parallelization), maxmem: 64 * 1024 * 1024 }).toString("base64url");
    const expectedBytes = Buffer.from(expected);
    const actualBytes = Buffer.from(derived);
    return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
  } catch {
    return false;
  }
}

function sessionSecret() {
  if (!ENV.customerSessionSecret) throw new Error("Customer session signing is unavailable.");
  return createHash("sha256").update(`joan-customer-session:${ENV.customerSessionSecret}`).digest();
}

/** Returns the derived signing key without exposing the configured secret itself. */
export function getCustomerSessionSigningKey() {
  return sessionSecret();
}

function readCookie(cookieHeader: string | undefined, key: string) {
  return cookieHeader?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${key}=`))?.slice(key.length + 1);
}

async function signCustomerSession(customerId: number, sessionVersion: number) {
  return new SignJWT({ scope: "customer", sessionVersion })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(String(customerId))
    .setIssuer("joan-bg")
    .setAudience("joan-customer")
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(sessionSecret());
}

function sessionCookieOptions() {
  return { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: SESSION_TTL_SECONDS * 1000 };
}

export async function setCustomerSession(response: { cookie: (name: string, value: string, options: Record<string, unknown>) => void }, customerId: number, sessionVersion: number) {
  response.cookie(CUSTOMER_SESSION_COOKIE, await signCustomerSession(customerId, sessionVersion), sessionCookieOptions());
}

export function clearCustomerSession(response: { clearCookie: (name: string, options: Record<string, unknown>) => void }) {
  response.clearCookie(CUSTOMER_SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: -1 });
}

export type CustomerIdentity = {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  accountStatus: CustomerStatus;
  accessRoleId: number | null;
  staffUserId: number | null;
};

type VerifiedCustomerRequest = { identity: CustomerIdentity; payload: Record<string, unknown> };

/**
 * Verifies the customer session and returns only the role-bearing identity.
 * Addresses, orders and password material are deliberately excluded.
 */
export async function getCustomerIdentityFromRequest(cookieHeader: string | undefined): Promise<CustomerIdentity | null> {
  const verified = await verifyCustomerRequest(cookieHeader);
  return verified?.identity ?? null;
}

async function verifyCustomerRequest(cookieHeader: string | undefined): Promise<VerifiedCustomerRequest | null> {
  const encoded = readCookie(cookieHeader, CUSTOMER_SESSION_COOKIE);
  if (!encoded) return null;
  try {
    const { payload } = await jwtVerify(encoded, sessionSecret(), { algorithms: ["HS256"], issuer: "joan-bg", audience: "joan-customer" });
    if (payload.scope !== "customer" || !payload.sub || typeof payload.sessionVersion !== "number") return null;
    const db = await requiredDb();
    const customerId = Number(payload.sub);
    if (!Number.isInteger(customerId) || customerId < 1) return null;
    const [row] = await db.select({ profile: customerProfiles, credential: customerCredentials }).from(customerProfiles).innerJoin(customerCredentials, eq(customerCredentials.customerId, customerProfiles.id)).where(eq(customerProfiles.id, customerId)).limit(1);
    if (!row || row.profile.accountStatus !== "active" || row.credential.sessionVersion !== payload.sessionVersion) return null;
    const profile = row.profile;
    return {
      identity: {
        id: profile.id,
        email: profile.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        accountStatus: profile.accountStatus,
        accessRoleId: profile.accessRoleId ?? null,
        staffUserId: profile.staffUserId ?? null,
      },
      payload: payload as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

export async function getCustomerFromRequest(cookieHeader: string | undefined) {
  const verified = await verifyCustomerRequest(cookieHeader);
  if (!verified) return null;
  const customerId = verified.identity.id;
  try {
    const db = await requiredDb();
    const addresses = await db.select().from(customerAddresses).where(eq(customerAddresses.customerId, customerId));
    const historicalOrders = await getHistoricalOrdersForCustomer(customerId);
    const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.id, customerId)).limit(1);
    if (!profile || profile.accountStatus !== "active") return null;
    return { id: profile.id, firstName: profile.firstName, lastName: profile.lastName, email: profile.email, phone: profile.phone, accountStatus: profile.accountStatus, accessRoleId: profile.accessRoleId, staffUserId: profile.staffUserId, payload: verified.payload, addresses: addresses.map((address) => ({ id: address.id, firstName: address.firstName, lastName: address.lastName, company: address.company, addressLine1: address.addressLine1, addressLine2: address.addressLine2, city: address.city, postcode: address.postcode, zone: address.zone, country: address.country, isDefault: address.isDefault })), historicalOrders };
  } catch {
    return null;
  }
}

export type CustomerRegistrationInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  password: string;
  acceptedTerms: boolean;
};

const registrationAttempts = new Map<string, { startedAt: number; count: number }>();
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_LIMIT = 8;

/** Best-effort per-process throttle; deployment-wide rate limiting belongs at the edge. */
export function consumeCustomerAuthRateLimit(key: string, limit = AUTH_RATE_LIMIT, windowMs = AUTH_RATE_WINDOW_MS) {
  const now = Date.now();
  for (const [storedKey, entry] of Array.from(registrationAttempts.entries())) {
    if (now - entry.startedAt >= windowMs) registrationAttempts.delete(storedKey);
  }
  if (registrationAttempts.size >= 4096 && !registrationAttempts.has(key)) {
    const oldest = Array.from(registrationAttempts.entries()).sort((left, right) => left[1].startedAt - right[1].startedAt)[0]?.[0];
    if (oldest) registrationAttempts.delete(oldest);
  }
  const previous = registrationAttempts.get(key);
  if (!previous || now - previous.startedAt >= windowMs) {
    registrationAttempts.set(key, { startedAt: now, count: 1 });
    return true;
  }
  if (previous.count >= limit) return false;
  previous.count += 1;
  return true;
}

export function assertCustomerAuthRateLimit(key: string) {
  if (!consumeCustomerAuthRateLimit(key)) throw new Error("Твърде много опити. Изчакайте малко и опитайте отново.");
}

/** Separate namespace lets the router apply login throttling without sharing registration counters. */
export function assertCustomerLoginRateLimit(key: string) {
  assertCustomerAuthRateLimit(`login:${key}`);
}

export function validateCustomerRegistrationInput(input: CustomerRegistrationInput) {
  const firstName = normalizedText(input.firstName, 160);
  const lastName = normalizedText(input.lastName, 160);
  const email = normalizedEmail(input.email);
  const phone = normalizedText(input.phone, 64) || null;
  if (!firstName || !lastName || !email || !email.includes("@")) throw new Error("Въведете име, фамилия и валиден имейл адрес.");
  if (input.password.length < PASSWORD_MIN_LENGTH) throw new Error(`Паролата трябва да е поне ${PASSWORD_MIN_LENGTH} символа.`);
  if (!input.acceptedTerms) throw new Error("Трябва да приемете условията за използване.");
  return { firstName, lastName, email, phone };
}

export function isDuplicateDatabaseError(error: unknown, depth = 0): boolean {
  const e = typeof error === "object" && error !== null ? (error as { code?: unknown; errno?: unknown }) : {};
  // Never match on the message: drizzle's message embeds user input.
  if (e.code === "ER_DUP_ENTRY" || e.errno === 1062) return true;
  // drizzle wraps the driver error: the mysql2 error lives in `cause`.
  const cause = typeof error === "object" && error !== null ? (error as { cause?: unknown }).cause : undefined;
  return depth < 3 && cause != null && isDuplicateDatabaseError(cause, depth + 1);
}

/** Creates a first-party customer profile; role fields are intentionally not accepted from clients. */
export async function registerCustomerAccount(input: CustomerRegistrationInput, response: { cookie: (name: string, value: string, options: Record<string, unknown>) => void }) {
  const values = validateCustomerRegistrationInput(input);
  // Fail before any database write if the production session signer is missing.
  // This prevents orphaned profiles when a deployment has incomplete secrets.
  getCustomerSessionSigningKey();
  const db = await requiredDb();
  try {
    const [existing] = await db.select({ id: customerProfiles.id }).from(customerProfiles).where(eq(customerProfiles.email, values.email)).limit(1);
    if (existing) throw new Error("Този имейл вече има клиентски профил. Влезте с паролата си или използвайте възстановяване на достъпа.");
    const passwordHash = hashCustomerPassword(input.password);
    let customerId = 0;
    await db.transaction(async (tx) => {
      const result = await tx.insert(customerProfiles).values({
        legacyCustomerId: null,
        email: values.email,
        firstName: values.firstName,
        lastName: values.lastName,
        phone: values.phone,
        newsletterSubscribed: false,
        legacyWasApproved: false,
        legacyWasActive: false,
        accountStatus: "active",
        accessRoleId: null,
        staffUserId: null,
        emailVerifiedAt: null,
        activatedAt: new Date(),
        lastSignedInAt: new Date(),
      });
      customerId = Number(result[0].insertId);
      await tx.insert(customerCredentials).values({ customerId, passwordHash, passwordSetAt: new Date(), sessionVersion: 1, failedLoginCount: 0, lockedUntil: null });
    });
    await setCustomerSession(response, customerId, 1);
    return { success: true as const };
  } catch (error) {
    if (isDuplicateDatabaseError(error)) throw new Error("Този имейл вече има клиентски профил. Влезте с паролата си или използвайте възстановяване на достъпа.");
    throw error;
  }
}

/** `identifier` is an email (contains "@") or a staff username. */
export async function loginCustomer(identifier: string, password: string, response: { cookie: (name: string, value: string, options: Record<string, unknown>) => void }) {
  const db = await requiredDb();
  const normalized = normalizedEmail(identifier);
  const username = normalized.includes("@") ? null : normalizeStaffUsername(normalized);
  if (!normalized.includes("@") && !username) throw new Error("Невалиден имейл или парола.");
  const [row] = await db.select({ profile: customerProfiles, credential: customerCredentials }).from(customerProfiles).innerJoin(customerCredentials, eq(customerCredentials.customerId, customerProfiles.id)).where(username ? eq(customerProfiles.username, username) : eq(customerProfiles.email, normalized)).limit(1);
  if (!row || row.profile.accountStatus !== "active" || !row.credential.passwordHash) throw new Error("Невалиден имейл или парола.");
  if (row.credential.lockedUntil && row.credential.lockedUntil > new Date()) throw new Error("Входът е временно заключен. Опитайте отново по-късно.");
  if (!verifyCustomerPassword(password, row.credential.passwordHash)) {
    const failedLoginCount = row.credential.failedLoginCount + 1;
    const lockedUntil = failedLoginCount >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
    await db.update(customerCredentials).set({ failedLoginCount: failedLoginCount >= 5 ? 0 : failedLoginCount, lockedUntil }).where(eq(customerCredentials.id, row.credential.id));
    throw new Error("Невалиден имейл или парола.");
  }
  await db.update(customerCredentials).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(customerCredentials.id, row.credential.id));
  await db.update(customerProfiles).set({ lastSignedInAt: new Date() }).where(eq(customerProfiles.id, row.profile.id));
  await setCustomerSession(response, row.profile.id, row.credential.sessionVersion);
  return { success: true };
}

/** Order requests placed with the account's email. Shown only once the email is verified (Google or emailed activation link):
 * password registration does not verify ownership, so matching by email alone would expose someone else's orders. */
export async function getCustomerOrderRequests(customerId: number) {
  const db = await requiredDb();
  const [profile] = await db.select({ email: customerProfiles.email, verified: customerProfiles.emailVerifiedAt }).from(customerProfiles).where(eq(customerProfiles.id, customerId)).limit(1);
  if (!profile) return { verified: false, requests: [] };
  if (!profile.verified) return { verified: false, requests: [] };
  const requests = await db.select().from(orderRequests).where(and(eq(orderRequests.email, profile.email), eq(orderRequests.isDeleted, false))).orderBy(desc(orderRequests.createdAt)).limit(50);
  if (!requests.length) return { verified: true, requests: [] };
  const ids = requests.map((request) => request.id);
  const [items, history] = await Promise.all([
    db.select().from(orderRequestItems).where(inArray(orderRequestItems.orderRequestId, ids)),
    db.select({ orderRequestId: orderStatusHistory.orderRequestId, status: orderStatusHistory.status, createdAt: orderStatusHistory.createdAt }).from(orderStatusHistory).where(inArray(orderStatusHistory.orderRequestId, ids)).orderBy(asc(orderStatusHistory.createdAt)),
  ]);
  return {
    verified: true,
    requests: requests.map((request) => {
      const own = items.filter((item) => item.orderRequestId === request.id);
      const lines = own.length ? own.map((item) => ({ name: item.productName, sku: item.productSku, quantity: item.quantity, total: item.totalEur })) : [{ name: request.productName, sku: request.productSku, quantity: request.quantity, total: request.totalEur }];
      return { requestNumber: request.requestNumber, status: request.status, createdAt: request.createdAt, city: request.city, address: request.address, lines, events: history.filter((event) => event.orderRequestId === request.id).map((event) => ({ status: event.status, createdAt: event.createdAt })) };
    }),
  };
}

export async function updateCustomerContact(customerId: number, input: { firstName: string; lastName: string; phone: string | null }) {
  const db = await requiredDb();
  await db.update(customerProfiles).set({ firstName: input.firstName, lastName: input.lastName, phone: input.phone }).where(eq(customerProfiles.id, customerId));
  return { success: true } as const;
}
