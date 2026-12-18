export type IntegrationMode = "test" | "live";

/** Real courier credentials are only allowed where the operator explicitly marked the environment as production. */
export function resolveIntegrationMode(requested: IntegrationMode, env: Record<string, string | undefined>): IntegrationMode {
  if (requested === "live" && env.INTEGRATIONS_ENV !== "production") throw new Error("Реалният режим е забранен в тази среда.");
  return requested;
}
