// Helpers for the *.db.test.ts files that run against joan_integrations_test. Not a test itself.
import mysql from "mysql2/promise";

/**
 * Shared state that cannot be split per file: a MySQL named lock makes the files that use it take turns, also across
 * separate vitest processes. "integration-settings": the one Speedy row in integration_settings. "catalogue-visibility":
 * which products are published (one file changes it, another compares catalogue-wide counts).
 */
export async function holdDbTestLock(name: "integration-settings" | "catalogue-visibility", timeoutSeconds = 300) {
  const lock = `joan-db-tests:${name}`;
  const connection = await mysql.createConnection(process.env.DATABASE_URL!);
  const [rows] = await connection.query("SELECT GET_LOCK(?, ?) AS got", [lock, timeoutSeconds]);
  if ((rows as Array<{ got: number | null }>)[0]?.got !== 1) {
    await connection.end();
    throw new Error(`Another DB test kept ${lock} too long.`);
  }
  return async () => {
    await connection.query("SELECT RELEASE_LOCK(?)", [lock]);
    await connection.end();
  };
}
export const holdIntegrationSettingsLock = () => holdDbTestLock("integration-settings");

/** Each DB test file takes products from its own slice of the catalogue, so one file never edits another's logistics data. */
export const productSlice = { orderShipping: 0, shipments: 60, orderShippingAdmin: 80, orderIdempotency: 100 } as const;
