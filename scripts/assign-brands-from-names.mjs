// Products with an empty `brand` show the JOAN logo even when their name names the real maker
// ("Ножица за арматура 30/750мм PREMIUM"). This proposes `brand` from a manufacturer name that
// appears as a whole word in the product name.
//
//   node scripts/assign-brands-from-names.mjs            dry run: writes the review CSVs, changes nothing
//   node scripts/assign-brands-from-names.mjs --apply    backs up the affected rows, then sets `brand`
//
// Reads DATABASE_URL from the environment or .env. Only rows whose brand is still empty are updated,
// so re-running is safe. Roll back: set brand = NULL for the ids in the backup CSV it writes first.
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { toCsv } from "./lib/csv.mjs";
import { brandFromName } from "./lib/brand-from-name.mjs";

const apply = process.argv.includes("--apply");
const url = process.env.DATABASE_URL ?? fs.readFileSync(".env", "utf8").match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!url) throw new Error("DATABASE_URL is not set");
const outDir = path.resolve(process.env.OUT_DIR ?? ".catalog-work/brand-assignment");
fs.mkdirSync(outDir, { recursive: true });
const write = (file, rows, columns) => fs.writeFileSync(path.join(outDir, file), toCsv(rows, columns));

const db = await mysql.createConnection({ uri: url, charset: "utf8mb4" });
try {
  const [manufacturers] = await db.query("select name, officialLogoUrl from catalogue_manufacturers");
  const logoOf = new Map(manufacturers.map((m) => [m.name, m.officialLogoUrl]));
  const [brandless] = await db.query("select id, sku, name, isActive from catalogue_products where (brand is null or brand = '') and isArchived = 0 order by id");

  const proposals = [];
  const unresolved = [];
  for (const p of brandless) {
    const { brand, reason } = brandFromName(p.name, manufacturers);
    if (brand) proposals.push({ ...p, brand, hasLogo: logoOf.get(brand) ? 1 : 0 });
    else if (reason !== "no brand in name") unresolved.push({ ...p, reason });
  }

  // Reverse case: a branded product whose name names a different manufacturer.
  const [branded] = await db.query("select id, sku, name, brand from catalogue_products where brand <> '' and isActive = 1 and isArchived = 0 order by id");
  const mismatches = branded.flatMap((p) => {
    const { brand } = brandFromName(p.name, manufacturers);
    return brand && brand.toLowerCase() !== p.brand.toLowerCase() ? [{ ...p, nameSays: brand }] : [];
  });

  write("proposed-brands.csv", proposals, ["id", "sku", "isActive", "name", "brand", "hasLogo"]);
  write("unresolved.csv", unresolved, ["id", "sku", "isActive", "name", "reason"]);
  write("brand-name-mismatches.csv", mismatches, ["id", "sku", "name", "brand", "nameSays"]);
  const counts = new Map();
  for (const p of proposals) counts.set(p.brand, (counts.get(p.brand) ?? 0) + 1);
  console.log(`brandless: ${brandless.length}, proposed: ${proposals.length}, unresolved: ${unresolved.length}, branded name mismatches: ${mismatches.length}`);
  console.log([...counts].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b}${logoOf.get(b) ? "" : " (no logo)"}: ${n}`).join(", "));

  if (!apply) console.log(`dry run, nothing changed. Review ${outDir}`);
  else if (!proposals.length) console.log("nothing to update");
  else {
    const backup = path.join(outDir, `backup-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`);
    write(path.basename(backup), proposals, ["id", "sku"]);
    await db.beginTransaction();
    let updated = 0;
    for (const p of proposals) {
      const [result] = await db.query("update catalogue_products set brand = ? where id = ? and (brand is null or brand = '')", [p.brand, p.id]);
      updated += result.affectedRows;
    }
    await db.commit();
    console.log(`updated ${updated} products; backup of ids: ${backup}`);
  }
} finally {
  await db.end();
}
