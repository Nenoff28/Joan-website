import { eq } from "drizzle-orm";
import { integrationOperations, integrationSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import type { OperationLogger } from "./speedy/client";

/** Journal writer for provider calls. A logging failure must never fail the operation it describes. */
export const dbOperationLogger: OperationLogger = async (entry) => {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(integrationOperations).values({
      provider: entry.provider,
      operation: entry.operation.slice(0, 64),
      isTest: entry.isTest,
      ok: entry.ok,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      httpStatus: entry.httpStatus ?? null,
      errorCode: entry.errorCode?.slice(0, 64) ?? null,
      errorMessage: entry.errorMessage?.slice(0, 500) ?? null,
      orderRequestId: entry.orderRequestId ?? null,
      actorId: entry.actorId ?? null,
    });
    await db.update(integrationSettings)
      .set(entry.ok ? { lastSuccessAt: new Date() } : { lastErrorAt: new Date(), lastErrorMessage: (entry.errorMessage ?? "Грешка").slice(0, 500) })
      .where(eq(integrationSettings.provider, entry.provider));
  } catch (error) {
    console.warn("[integrations] journal write failed:", error instanceof Error ? error.message : "unknown error");
  }
};
