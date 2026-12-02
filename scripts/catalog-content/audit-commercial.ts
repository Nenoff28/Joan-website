import "dotenv/config";
import fs from "node:fs";
import mysql, { type RowDataPacket } from "mysql2/promise";
import { protectedFeatureRows } from "./manual";

const [baselineFile] = process.argv.slice(2);
if (!baselineFile) throw new Error("Pass the 67-product commercial baseline JSON as the first argument.");
const baseline = JSON.parse(fs.readFileSync(baselineFile, "utf8")) as {
  products: Array<{ id: number; baselineCommercial: Record<string, unknown>; relatedBaseline: Record<string, { count: number }> }>;
};
const ids = new Set(baseline.products.map(row => row.id));
if (ids.size !== 67 || baseline.products.length !== 67) throw new Error("Expected 67 unique baseline products.");

const raw = process.env.CATALOG_READONLY_DATABASE_URL;
if (!raw) throw new Error("Missing CATALOG_READONLY_DATABASE_URL.");
const url = new URL(raw);
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || url.pathname !== "/joan_local") {
  throw new Error("This audit requires the local joan_local read-only connection.");
}
const connection = await mysql.createConnection({ uri: url.toString(), dateStrings: true });
try {
  await connection.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
  await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
  const [rows] = await connection.query<RowDataPacket[]>(`
    SELECT p.*, b.featuresJson AS savedFeatures, b.restoredAt AS backupRestoredAt
    FROM catalogue_products p LEFT JOIN catalogue_product_ai_backups b ON b.productId=p.id
    WHERE b.productId IS NOT NULL OR p.id IN (?)
    ORDER BY p.id`, [[...ids]]);
  const byId = new Map(rows.map(row => [row.id as number, row]));
  const relatedTables = ["ai_generation_jobs", "catalogue_product_category_links", "catalogue_product_english",
    "promotion_campaign_products", "order_requests", "order_request_items"] as const;
  const relationCounts = new Map<string, Map<number, number>>();
  for (const table of relatedTables) {
    const [counts] = await connection.query<RowDataPacket[]>(
      `SELECT productId, COUNT(*) AS total FROM ${table} WHERE productId IN (?) GROUP BY productId`, [[...ids]],
    );
    relationCounts.set(table, new Map(counts.map(row => [row.productId as number, Number(row.total)])));
  }
  const comparable = (value: unknown) => value == null ? null : String(value);
  const products = baseline.products.map(old => {
    const row = byId.get(old.id);
    return {
      id: old.id,
      exists: !!row,
      hasBackup: row?.savedFeatures != null,
      changedCommercialFields: row ? Object.entries(old.baselineCommercial)
        .filter(([key, value]) => comparable(row[key]) !== comparable(value)).map(([key]) => key) : [],
      relatedCountDifferences: relatedTables.flatMap(table => {
        const before = old.relatedBaseline[table]?.count;
        const after = relationCounts.get(table)?.get(old.id) ?? 0;
        return before === after ? [] : [{ table, before, after }];
      }),
    };
  });
  const protectedDifferences = rows.flatMap(row => {
    if (row.savedFeatures == null) return [];
    try {
      const original = protectedFeatureRows(row.savedFeatures).map(value => JSON.stringify(value));
      const current = protectedFeatureRows(row.featuresJson).map(value => JSON.stringify(value));
      const missing = original.filter(value => {
        const index = current.indexOf(value);
        if (index === -1) return true;
        current.splice(index, 1);
        return false;
      }).length;
      return missing ? [{ id: row.id, missing, within67: ids.has(row.id), backupRestoredAt: row.backupRestoredAt }] : [];
    } catch {
      return [{ id: row.id, requiresReview: true, within67: ids.has(row.id) }];
    }
  });
  console.log(JSON.stringify({ database: "joan_local", compared: products.length, scanned: rows.length, products, protectedDifferences }, null, 2));
} finally {
  await connection.rollback();
  await connection.end();
}
