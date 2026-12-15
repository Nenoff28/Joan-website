import { describe, expect, it } from "vitest";
import { OPERATOR_PERMISSIONS, canVisitAdminSection, normalizePermissions } from "../shared/permissions";
import { resolveIntegrationMode } from "./couriers/mode";

describe("integrations permissions", () => {
  it("integrations.write implies integrations.read", () => {
    expect(normalizePermissions(["integrations.write"])).toContain("integrations.read");
  });

  it("only integrations.read opens the integrations section", () => {
    expect(canVisitAdminSection(["integrations.read"], "/admin/integrations")).toBe(true);
    expect(canVisitAdminSection(["orders.read"], "/admin/integrations")).toBe(false);
  });

  it("operators do not get integration settings by default", () => {
    expect(OPERATOR_PERMISSIONS).not.toContain("integrations.read" as never);
    expect(OPERATOR_PERMISSIONS).not.toContain("integrations.write" as never);
  });
});

describe("resolveIntegrationMode", () => {
  it("refuses live mode outside production", () => {
    expect(() => resolveIntegrationMode("live", { INTEGRATIONS_ENV: "local-test" })).toThrow("Реалният режим е забранен в тази среда.");
    expect(() => resolveIntegrationMode("live", {})).toThrow("Реалният режим е забранен в тази среда.");
  });

  it("allows live mode only when INTEGRATIONS_ENV is production", () => {
    expect(resolveIntegrationMode("live", { INTEGRATIONS_ENV: "production" })).toBe("live");
  });

  it("always allows test mode", () => {
    expect(resolveIntegrationMode("test", { INTEGRATIONS_ENV: "local-test" })).toBe("test");
    expect(resolveIntegrationMode("test", { INTEGRATIONS_ENV: "production" })).toBe("test");
  });
});
