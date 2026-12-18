// REAL MySQL round-trip of the backup format. Run with TRANSFER_DB_TESTS=1 against a local DATABASE_URL.
// It only uses a TEMPORARY table: visible to this one connection, gone when it closes; no real table is read or written.
import "dotenv/config";
import { describe, expect, it } from "vitest";
import { dumpTable, transferConnection } from "./databaseTransfer";

const enabled = process.env.TRANSFER_DB_TESTS === "1" && /@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;

suite("database backup round-trip (REAL local MySQL, temporary table only)", () => {
  it("restores the exact TIMESTAMP instants and DATETIME/DATE values, in summer and winter", async () => {
    const db = await transferConnection(process.env.DATABASE_URL);
    try {
      const table = `tz_roundtrip_probe_${process.pid}`;
      await db.query(`CREATE TEMPORARY TABLE \`${table}\` (id INT PRIMARY KEY, ts TIMESTAMP NULL, dt DATETIME NULL, d DATE NULL)`);
      // Written in a Sofia-like session, as the app's own connection does when the server zone is SYSTEM.
      await db.query("SET time_zone = '+03:00'");
      await db.query(`INSERT INTO \`${table}\` VALUES (1, '2026-07-01 12:00:00', '2026-07-01 12:00:00', '2026-07-01'), (2, '2026-01-15 00:30:00', '2026-01-15 00:30:00', '2026-01-15'), (3, NULL, NULL, NULL)`);
      await db.query("SET time_zone = '+00:00'");
      const snapshot = `SELECT id, UNIX_TIMESTAMP(ts) AS instant, CAST(dt AS CHAR) AS dt, CAST(d AS CHAR) AS d FROM \`${table}\` ORDER BY id`;
      const [before] = await db.query(snapshot);

      const { statements, rowCount } = await dumpTable(db, table);
      expect(rowCount).toBe(3);
      await db.query(`DROP TEMPORARY TABLE \`${table}\``);
      // Restore in a session using a different zone to prove the dump does not depend on it (the dump header sets UTC).
      await db.query("SET time_zone = '+02:00'");
      await db.query("SET time_zone='+00:00'");
      for (const statement of statements) await db.query(statement.replace(/^CREATE TABLE/, "CREATE TEMPORARY TABLE").replace(/^DROP TABLE/, "DROP TEMPORARY TABLE"));
      const [after] = await db.query(snapshot);

      expect(after).toEqual(before);
      expect((before as Array<{ dt: string }>)[0].dt).toBe("2026-07-01 12:00:00");
    } finally {
      await db.end();
    }
  });
});
