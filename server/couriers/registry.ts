import { eq } from "drizzle-orm";
import { integrationSettings } from "../../drizzle/schema";
import { getDb } from "../db";
import { dbOperationLogger } from "./operationsLog";
import type { ShippingProvider } from "./provider";
import { describeRuntime, type RuntimeState } from "./shippingQuote";
import { readProviderSettings, type ProviderSettings } from "./settings";
import { createSpeedyClient } from "./speedy/client";
import { createSpeedyProvider } from "./speedy/provider";
import type { CourierOffice } from "./types";

/** Integrations shown in the admin. Only Speedy is implemented; the others stay disabled placeholders until their stage. */
export const INTEGRATION_PROVIDERS = [
  { id: "speedy", name: "Speedy", implemented: true },
  { id: "econt", name: "Еконт", implemented: false },
  { id: "zeron", name: "Zeron ERP", implemented: false },
] as const;
export type IntegrationProviderId = (typeof INTEGRATION_PROVIDERS)[number]["id"];

/** Rows exist so the admin can show every integration; they start disabled. Never overwrites an existing row. */
export async function ensureIntegrationRows() {
  const db = await getDb();
  if (!db) return;
  for (const provider of INTEGRATION_PROVIDERS) {
    await db.insert(integrationSettings).values({ provider: provider.id, enabled: false, mode: "test", configJson: "{}" }).onDuplicateKeyUpdate({ set: { provider: provider.id } });
  }
}

export function speedyCredentialsConfigured(env: Record<string, string | undefined> = process.env) {
  return Boolean(env.SPEEDY_API_USERNAME && env.SPEEDY_API_PASSWORD);
}

export type SpeedyRuntime = { settings: ProviderSettings; provider: ShippingProvider; state: RuntimeState };

function buildSpeedyProvider(settings: ProviderSettings, env: Record<string, string | undefined>): ShippingProvider {
  const client = createSpeedyClient({ baseUrl: env.SPEEDY_API_BASE_URL || "https://api.speedy.bg/v1", username: env.SPEEDY_API_USERNAME ?? "", password: env.SPEEDY_API_PASSWORD ?? "", mode: settings.mode }, { log: dbOperationLogger });
  return createSpeedyProvider(client, { allowedServiceIds: settings.config.allowedServiceIds, payer: settings.config.payer === "sender" ? "SENDER" : "RECIPIENT", sender: settings.config.sender });
}

/** Returns the usable Speedy provider, or null when it is switched off, has no credentials, or is in a mode this environment forbids. `ignoreEnabled` serves the admin connection test. */
export async function getSpeedyRuntime(options: { ignoreEnabled?: boolean; env?: Record<string, string | undefined> } = {}): Promise<SpeedyRuntime | null> {
  const env = options.env ?? process.env;
  const settings = await readProviderSettings("speedy");
  const state = describeRuntime({ enabled: options.ignoreEnabled ? true : settings.enabled, mode: settings.mode }, env);
  if (state !== "ready") return null;
  return { settings, provider: buildSpeedyProvider(settings, env), state };
}

const OFFICES_TTL_MS = 24 * 3600_000;
const FAILED_OFFICES_TTL_MS = 5 * 60_000;
let officeCache: { expiresAt: number; key: string; offices: CourierOffice[] } | null = null;

/** National office and locker list for the checkout map. A courier outage must not break checkout: it returns an empty list and retries after a short pause. */
export async function getSpeedyOffices(now: number = Date.now()): Promise<CourierOffice[]> {
  const runtime = await getSpeedyRuntime();
  if (!runtime) return [];
  const key = `${runtime.settings.mode}:${runtime.settings.config.allowedServiceIds.join(",")}`;
  if (officeCache && officeCache.key === key && officeCache.expiresAt > now) return officeCache.offices;
  try {
    const offices = await runtime.provider.listOffices();
    officeCache = { key, expiresAt: now + OFFICES_TTL_MS, offices };
    return offices;
  } catch (error) {
    console.warn("[shipping] speedy offices unavailable:", error instanceof Error ? error.message : "unknown error");
    officeCache = { key, expiresAt: now + FAILED_OFFICES_TTL_MS, offices: [] };
    return [];
  }
}

export function resetOfficeCacheForTests() {
  officeCache = null;
}
