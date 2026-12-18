import { getDb } from "./db";

/** The database, or an error when DATABASE_URL is missing. Kept apart from db.ts so tests that mock "./db" still get it. */
export async function requireDb() {
  const db = await getDb();
  if (!db) throw new Error("Database connection is unavailable");
  return db;
}

export function isDuplicateDatabaseError(error: unknown, depth = 0): boolean {
  const e = typeof error === "object" && error !== null ? (error as { code?: unknown; errno?: unknown }) : {};
  // Never match on the message: drizzle's message embeds user input.
  if (e.code === "ER_DUP_ENTRY" || e.errno === 1062) return true;
  // drizzle wraps the driver error: the mysql2 error lives in `cause`.
  const cause = typeof error === "object" && error !== null ? (error as { cause?: unknown }).cause : undefined;
  return depth < 3 && cause != null && isDuplicateDatabaseError(cause, depth + 1);
}
