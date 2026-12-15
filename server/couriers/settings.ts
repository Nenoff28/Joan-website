import { eq } from "drizzle-orm";
import { integrationSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import type { IntegrationMode } from "./mode";
import type { CourierId } from "./types";

/** Business rules the owner configures in the admin. Nothing here is a confirmed courier limit: unset means "no restriction from us". */
export type IntegrationConfig = {
  /** Empty = every parcel service Speedy offers for the route. */
  allowedServiceIds: number[];
  payer: "recipient" | "sender";
  /** True = the confirmed shipping price is added to the order total; false = paid to the courier. */
  shippingInTotal: boolean;
  codEnabled: boolean;
  codMaxEur: number | null;
  sender: { dropoffOfficeId?: number } | null;
};

export function parseIntegrationConfig(json: string | null | undefined): IntegrationConfig {
  let raw: any = {};
  try { raw = json ? JSON.parse(json) : {}; } catch { raw = {}; }
  const positiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
  const dropoff = raw?.sender?.dropoffOfficeId;
  return {
    allowedServiceIds: Array.isArray(raw?.allowedServiceIds) ? raw.allowedServiceIds.filter(positiveInt) : [],
    payer: raw?.payer === "sender" ? "sender" : "recipient",
    shippingInTotal: raw?.shippingInTotal === true,
    codEnabled: raw?.codEnabled === true,
    codMaxEur: typeof raw?.codMaxEur === "number" && raw.codMaxEur > 0 ? raw.codMaxEur : null,
    sender: positiveInt(dropoff) ? { dropoffOfficeId: dropoff } : null,
  };
}

export type ProviderSettings = { provider: CourierId; enabled: boolean; mode: IntegrationMode; config: IntegrationConfig; lastSuccessAt: Date | null; lastErrorAt: Date | null; lastErrorMessage: string | null };

/** A provider without a settings row is disabled. */
export async function readProviderSettings(provider: CourierId): Promise<ProviderSettings> {
  const db = await getDb();
  const [row] = db ? await db.select().from(integrationSettings).where(eq(integrationSettings.provider, provider)).limit(1) : [];
  return {
    provider,
    enabled: row?.enabled ?? false,
    mode: row?.mode ?? "test",
    config: parseIntegrationConfig(row?.configJson),
    lastSuccessAt: row?.lastSuccessAt ?? null,
    lastErrorAt: row?.lastErrorAt ?? null,
    lastErrorMessage: row?.lastErrorMessage ?? null,
  };
}
