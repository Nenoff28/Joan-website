// Size variant groups for catalogue_products.variantGroup / variantLabel.
//   dry run (default, read-only): corepack pnpm exec tsx scripts/size-variant-groups.mts
//   apply an approved proposal:   ... --apply --file .catalog-work/size-variants/proposal-<stamp>.csv
//   undo an apply:                ... --rollback --file .catalog-work/size-variants/rollback-<stamp>.csv
// A non-local DATABASE_URL is refused unless --production-approved is passed.
import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import mysql from "mysql2/promise";
import { proposeSizeVariantGroups, type SizeCandidateRow } from "../shared/sizeVariants";
import { parseCsv, toCsv } from "./lib/csv.mjs";

const args = process.argv.slice(2);
const mode = args.includes("--apply") ? "apply" : args.includes("--rollback") ? "rollback" : "dry-run";
const file = args[args.indexOf("--file") + 1];
const outputDir = path.resolve(".catalog-work/size-variants");
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const host = new URL(process.env.DATABASE_URL).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host) && !args.includes("--production-approved")) {
  throw new Error(`Refusing to touch non-local database host "${host}" without --production-approved.`);
}
if (mode !== "dry-run" && (!file || file.startsWith("--"))) throw new Error(`--${mode} needs --file <csv>`);

type Assignment = { id: number; slug: string; variantGroup: string; variantLabel: string };

function readAssignments(rows: Record<string, string>[], groupColumn: string, labelColumn: string): Assignment[] {
  return rows.map((row, index) => {
    const id = Number(row.id);
    const variantGroup = (row[groupColumn] ?? "").trim();
    const variantLabel = (row[labelColumn] ?? "").trim();
    const slug = (row.slug ?? "").trim();
    if (!Number.isInteger(id) || id <= 0 || !slug || !/^[a-z0-9-]{1,160}$/.test(variantGroup) || !variantLabel || variantLabel.length > 48) {
      throw new Error(`Invalid row ${index + 2} in ${file}: ${JSON.stringify(row)}`);
    }
    return { id, slug, variantGroup, variantLabel };
  });
}

const connection = await mysql.createConnection(process.env.DATABASE_URL);
try {
  await fs.mkdir(outputDir, { recursive: true });
  if (mode === "dry-run") {
    const [rows] = await connection.query(
      `SELECT p.id, p.slug, p.sku, p.brand, p.name, c.name AS rootCategoryName, p.priceEur, p.availability
       FROM catalogue_products p INNER JOIN catalogue_categories c ON c.id = p.categoryId
       WHERE p.isActive = 1 AND p.isArchived = 0 AND p.variantGroup IS NULL AND p.variantLabel IS NULL
       ORDER BY p.name`,
    );
    const { groups, conflicts } = proposeSizeVariantGroups(rows as SizeCandidateRow[]);
    const columns = ["id", "slug", "sku", "rootCategoryName", "brand", "name", "proposedGroup", "proposedLabel", "priceEur", "availability"];
    const proposalPath = path.join(outputDir, `proposal-${stamp}.csv`);
    const conflictsPath = path.join(outputDir, `conflicts-${stamp}.csv`);
    await fs.writeFile(proposalPath, toCsv(groups, columns));
    await fs.writeFile(conflictsPath, toCsv(conflicts, columns));
    console.log(JSON.stringify({ mode, candidates: (rows as unknown[]).length, groups: new Set(groups.map((row) => row.proposedGroup)).size, products: groups.length, conflictProducts: conflicts.length, proposalPath, conflictsPath }, null, 2));
  } else {
    const csvRows = parseCsv(await fs.readFile(file, "utf8")) as Record<string, string>[];
    const assignments = mode === "apply" ? readAssignments(csvRows, "proposedGroup", "proposedLabel") : readAssignments(csvRows, "variantGroup", "variantLabel");
    const changed: Assignment[] = [];
    await connection.beginTransaction();
    try {
      for (const item of assignments) {
        // Ids can differ between databases (local snapshot vs production): the slug must identify the same product.
        const [matches] = await connection.execute("SELECT slug FROM catalogue_products WHERE id = ?", [item.id]);
        const actualSlug = (matches as Array<{ slug: string }>)[0]?.slug;
        if (actualSlug !== item.slug) throw new Error(`Slug mismatch for id ${item.id}: CSV "${item.slug}", database "${actualSlug ?? "(missing)"}". Nothing was written.`);
        const [result] = mode === "apply"
          ? await connection.execute("UPDATE catalogue_products SET variantGroup = ?, variantLabel = ? WHERE id = ? AND slug = ? AND variantGroup IS NULL AND variantLabel IS NULL", [item.variantGroup, item.variantLabel, item.id, item.slug])
          // Only revert rows that still carry exactly what the apply wrote.
          : await connection.execute("UPDATE catalogue_products SET variantGroup = NULL, variantLabel = NULL WHERE id = ? AND slug = ? AND variantGroup = ? AND variantLabel = ?", [item.id, item.slug, item.variantGroup, item.variantLabel]);
        if ((result as mysql.ResultSetHeader).affectedRows === 1) changed.push(item);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }
    const rollbackPath = mode === "apply" ? path.join(outputDir, `rollback-${stamp}.csv`) : null;
    if (rollbackPath) await fs.writeFile(rollbackPath, toCsv(changed, ["id", "slug", "variantGroup", "variantLabel"]));
    console.log(JSON.stringify({ mode, file, requested: assignments.length, changed: changed.length, skipped: assignments.length - changed.length, rollbackPath }, null, 2));
  }
} finally {
  await connection.end();
}
