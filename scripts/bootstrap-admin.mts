/**
 * Bootstrap the first JOAN administrator without Manus OAuth.
 *
 * The admin panel only lets an existing administrator assign staff roles, so the very first
 * administrator cannot be created from the UI. This script performs the same steps as
 * `assignCustomerRole` (server/accessControl.ts) for one e-mail address:
 *   1. find or create the customer profile (+ credentials row),
 *   2. give it the system "admin" access role and link a `users` row (`joan-customer:<id>`),
 *   3. optionally set a staff username, and set the password from an environment variable
 *      (never passed on the command line, never printed).
 *
 * Usage (DATABASE_URL from .env):
 *   $env:JOAN_ADMIN_PASSWORD = '...'   # PowerShell; at least 8 characters
 *   node node_modules/tsx/dist/cli.mjs scripts/bootstrap-admin.mts --email owner@example.com --username admin --password-env JOAN_ADMIN_PASSWORD [--first-name Име --last-name Фамилия --origin https://joan.bg]
 */
import "dotenv/config";
import { and, eq, ne } from "drizzle-orm";
import { accessRoles, adminActivities, customerCredentials, customerProfiles, users } from "../drizzle/schema";
import { getDb } from "../server/db";
import { hashCustomerPassword, normalizeStaffUsername, PASSWORD_MIN_LENGTH } from "../server/customerAccounts";

function arg(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1]?.trim() : undefined;
}

const email = arg("email")?.toLowerCase();
const firstName = arg("first-name") || "Администратор";
const lastName = arg("last-name") || "Жоан";
const origin = (arg("origin") || process.env.CANONICAL_ORIGIN || "http://localhost:3000").replace(/\/+$/, "");
const passwordEnv = arg("password-env");
const usernameArg = arg("username");

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !passwordEnv) {
  console.error("Usage: --email <address> --password-env <VAR> [--username <name> --first-name X --last-name Y --origin URL]");
  process.exit(1);
}
const username = usernameArg === undefined ? undefined : normalizeStaffUsername(usernameArg);
if (usernameArg !== undefined && !username) {
  console.error("Invalid --username: use 3-40 characters from a-z, 0-9, dot, underscore or hyphen (no @); it must start with a letter or digit.");
  process.exit(1);
}
const password = process.env[passwordEnv];
if (!password || password.length < PASSWORD_MIN_LENGTH) {
  console.error(`Environment variable ${passwordEnv} must hold a password of at least ${PASSWORD_MIN_LENGTH} characters.`);
  process.exit(1);
}

const db = await getDb();
if (!db) throw new Error("DATABASE_URL is not configured.");

const result = await db.transaction(async (tx) => {
  const [adminRole] = await tx.select().from(accessRoles).where(eq(accessRoles.slug, "admin")).limit(1);
  if (!adminRole) throw new Error('System role "admin" is missing (access_roles).');

  let [profile] = await tx.select().from(customerProfiles).where(eq(customerProfiles.email, email)).limit(1);
  if (!profile) {
    const inserted = await tx.insert(customerProfiles).values({ email, firstName, lastName, accountStatus: "pending_activation" });
    [profile] = await tx.select().from(customerProfiles).where(eq(customerProfiles.id, Number(inserted[0].insertId))).limit(1);
  }
  if (profile.accountStatus === "disabled") throw new Error("This profile is disabled; re-enable it deliberately before granting admin rights.");

  const [credential] = await tx.select().from(customerCredentials).where(eq(customerCredentials.customerId, profile.id)).limit(1);
  if (!credential) await tx.insert(customerCredentials).values({ customerId: profile.id });

  if (username) {
    const [taken] = await tx.select({ id: customerProfiles.id }).from(customerProfiles).where(and(eq(customerProfiles.username, username), ne(customerProfiles.id, profile.id))).limit(1);
    if (taken) throw new Error(`Username "${username}" is already used by another profile.`);
  }

  let staffUserId = profile.staffUserId;
  if (!staffUserId) {
    const inserted = await tx.insert(users).values({ openId: `joan-customer:${profile.id}`, name: `${profile.firstName} ${profile.lastName}`.trim(), email: profile.email, loginMethod: "joan-customer", role: "user" });
    staffUserId = Number(inserted[0].insertId);
  }
  await tx.update(customerProfiles).set({ accessRoleId: adminRole.id, staffUserId, ...(username ? { username } : {}) }).where(eq(customerProfiles.id, profile.id));

  await tx.update(customerProfiles).set({ accountStatus: "active", activatedAt: new Date(), emailVerifiedAt: new Date() }).where(eq(customerProfiles.id, profile.id));
  await tx.update(customerCredentials).set({ passwordHash: await hashCustomerPassword(password), passwordSetAt: new Date(), failedLoginCount: 0, lockedUntil: null }).where(eq(customerCredentials.customerId, profile.id));

  await tx.insert(adminActivities).values({ adminUserId: staffUserId, action: "customer.role_bootstrapped", entityType: "customer_profile", entityId: profile.id, metadataJson: JSON.stringify({ roleId: adminRole.id, roleName: adminRole.name, previousRoleId: profile.accessRoleId, via: "scripts/bootstrap-admin.mts" }) });
  return { profileId: profile.id };
});

console.log(`Administrator ready: profile #${result.profileId} (${email}${username ? `, username ${username}` : ""}). Log in at ${origin}/account, then open ${origin}/admin.`);
process.exit(0);
