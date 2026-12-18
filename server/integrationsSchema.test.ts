import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../drizzle/schema";

const expected: Record<string, { table: string; columns: string[] }> = {
  integrationSettings: { table: "integration_settings", columns: ["provider", "enabled", "mode", "configJson", "lastSuccessAt", "lastErrorAt", "lastErrorMessage"] },
  integrationOperations: { table: "integration_operations", columns: ["provider", "operation", "isTest", "ok", "durationMs", "httpStatus", "errorCode", "errorMessage", "orderRequestId", "actorId"] },
  productLogistics: { table: "product_logistics", columns: ["productId", "weightKg", "lengthCm", "widthCm", "heightCm", "unit", "packQuantity", "palletQuantity", "fragile", "oversized", "restricted", "verifiedAt", "verifiedBy"] },
  orderShipping: { table: "order_shipping", columns: ["orderRequestId", "provider", "serviceId", "deliveryType", "officeCode", "addressJson", "quoteAmountEur", "quoteDeadline", "payer", "codAmountEur", "parcelsJson", "status", "isTest"] },
  shipments: { table: "shipments", columns: ["orderShippingId", "provider", "idempotencyKey", "state", "shipmentNumber", "parcelNumbersJson", "priceEur", "pickupDate", "deliveryDeadline", "isTest", "createdBy", "cancelledAt"] },
  shipmentEvents: { table: "shipment_events", columns: ["shipmentId", "code", "label", "place", "occurredAt"] },
};

describe("integration tables", () => {
  for (const [exportName, spec] of Object.entries(expected)) {
    it(`${exportName} maps ${spec.table} with the planned columns`, () => {
      const table = (schema as Record<string, any>)[exportName];
      expect(table, `${exportName} export`).toBeDefined();
      expect(getTableName(table)).toBe(spec.table);
      expect(Object.keys(getTableColumns(table))).toEqual(expect.arrayContaining(["id", "createdAt", "updatedAt", ...spec.columns]));
    });
  }
});
