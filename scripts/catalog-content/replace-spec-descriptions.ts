/**
 * Replaces PUBLISHED descriptions that are only a list of technical data with the reviewed writer text of the same product.
 *   tsx scripts/catalog-content/replace-spec-descriptions.ts [--apply] [--limit N]   (dry-run by default)
 * Safe by construction: only joan_local; only `description` (+ its copy aiDescription); only when the live description still equals the
 * original saved in catalogue_product_ai_backups (so nothing edited by hand is overwritten); the writer text must pass validateGenerated
 * against the original source and must itself not be a spec list. The original stays in catalogue_product_ai_backups (restorable).
 */
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { isSpecList, parseFeatures, specDumpReason, validateGenerated, type Generated, type SourceProduct } from "./rules";

const ROOT = process.cwd(), WORK = path.join(ROOT, ".catalog-work");
const apply = process.argv.includes("--apply");
if (apply && process.env.JOAN_HUMAN_MASS_UPDATE !== "1") { console.error("Масов запис без coord билети е забранен за агенти. Само човек: JOAN_HUMAN_MASS_UPDATE=1."); process.exit(2); }
const SEO = process.argv.includes("--field") && process.argv[process.argv.indexOf("--field") + 1] === "seo_description";
const COL = SEO ? "legacyMetaDescriptionBg" : "description", AICOL = SEO ? "aiSeoDescription" : "aiDescription", BKCOL = SEO ? "seoDescription" : "description", GENF = SEO ? "seo_description" : "description";
// --ids <file.json>: explicit list of product ids (e.g. reviewed "no sentence" candidates) instead of the spec-list detectors
const idsArg = process.argv.indexOf("--ids") >= 0 ? process.argv[process.argv.indexOf("--ids") + 1] : null;
const IDS = idsArg ? new Set<number>(JSON.parse(fs.readFileSync(idsArg, "utf8")).map(Number)) : null;
const limit =Number(process.argv[process.argv.indexOf("--limit") + 1]) || Infinity;
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, "utf8"));
const url = fs.readFileSync(path.join(ROOT, ".env"), "utf8").match(/^DATABASE_URL=(.*)$/m)![1].trim();
if (!/\/joan_local(\?|$)/.test(url)) throw new Error("само joan_local");
const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

type Item = { productId: number; source: SourceProduct };
const state = readJson<{ products: Record<string, { status: string; batch?: string }> }>(path.join(WORK, "state.json")).products;
// latest reviewed-and-imported writer text per product
const gens = new Map<number, { gen: Generated; source: SourceProduct; batch: string }>();
for (const b of fs.readdirSync(path.join(WORK, "batches")).sort()) {
  const d = path.join(WORK, "batches", b), fi = path.join(d, "input.json"), fo = path.join(d, "output.json"), fr = path.join(d, "review.json");
  if (![fi, fo, fr].every(fs.existsSync)) continue;
  let input: { items: Item[] }, output: { items: Generated[] }, review: { decisions: Array<{ productId: number; decision: string }> };
  try { input = readJson(fi); output = readJson(fo); review = readJson(fr); } catch { continue; }
  const approved = new Set((review.decisions ?? []).filter(x => x.decision === "approve").map(x => Number(x.productId)));
  const src = new Map(input.items.map(i => [Number(i.productId), i.source]));
  for (const g of output.items ?? []) {
    const id = Number(g.productId);
    if (approved.has(id) && src.has(id) && state[id]?.batch === b) gens.set(id, { gen: g, source: src.get(id)!, batch: b });
  }
}

const conn = await mysql.createConnection(url);
const [rows] = await conn.query(
  `SELECT p.id, p.name, p.${COL} AS description, p.featuresJson, a.aiStatus, b.${BKCOL} AS originalDescription, b.restoredAt
   FROM catalogue_products p
   JOIN catalogue_product_ai_content a ON a.productId = p.id AND a.aiProvider = 'claude-code'
   LEFT JOIN catalogue_product_ai_backups b ON b.productId = p.id
   WHERE a.aiStatus = 'published'`) as any;

const skip: Record<string, number> = {}, todo: Array<{ id: number; name: string; before: string; after: string; batch: string }> = [];
const why = (k: string) => { skip[k] = (skip[k] ?? 0) + 1; };
for (const r of rows) {
  const current = strip(String(r.description ?? ""));
  // auto-generated "<name> - <id> - <category> - <specs…>" meta text counts as a spec list too
  const templated = SEO && /\s-\s\d+\s-\s.+\s-\s/.test(current);
  if (IDS) { if (!IDS.has(r.id)) continue; } else if (!templated && !specDumpReason(current, parseFeatures(r.featuresJson ?? "[]")) && (SEO || !isSpecList(String(r.description ?? "")))) continue; // not a spec list: leave it
  const g = gens.get(r.id);
  if (!g) { why("няма одобрен текст от писача"); continue; }
  if (r.restoredAt) { why("възстановен от backup ръчно"); continue; }
  if (r.originalDescription == null || String(r.originalDescription) !== String(r.description)) { why("описанието е променяно след импорта (ръчна редакция?)"); continue; }
  const text = String((g.gen as any)[GENF] ?? "").trim();
  if (text.length < (SEO ? 50 : 25) || (SEO && text.length > 200) || specDumpReason(text, g.gen.features ?? [])) { why("текстът на писача също е списък/кратък"); continue; }
  const v = validateGenerated(g.gen, g.source);
  if (v.errors.length) { why("текстът на писача не минава валидацията"); continue; }
  todo.push({ id: r.id, name: r.name, before: current.slice(0, 90), after: text, batch: g.batch });
}
console.log(JSON.stringify({ режим: apply ? "ЗАПИС" : "пробен пуск", кандидати_с_описание_списък: todo.length + Object.values(skip).reduce((a, b) => a + b, 0), за_замяна: todo.length, пропуснати: skip }, null, 1));
fs.writeFileSync(path.join(WORK, "audit", `spec-${SEO ? "seo" : "description"}-replace-plan.json`), JSON.stringify(todo, null, 1));

if (apply) {
  let done = 0, failed = 0;
  for (const t of todo.slice(0, limit)) {
    try {
      await conn.beginTransaction();
      const [cur] = await conn.query(`SELECT ${COL} AS v FROM catalogue_products WHERE id=? FOR UPDATE`, [t.id]) as any;
      const [bk] = await conn.query(`SELECT ${BKCOL} AS v FROM catalogue_product_ai_backups WHERE productId=? FOR UPDATE`, [t.id]) as any;
      if (!cur[0] || !bk[0] || cur[0].v !== bk[0].v) throw new Error("полето се е променило междувременно");
      const [u1] = await conn.query(`UPDATE catalogue_products SET ${COL}=? WHERE id=?`, [t.after, t.id]) as any;
      const [u2] = await conn.query(`UPDATE catalogue_product_ai_content SET ${AICOL}=? WHERE productId=? AND aiStatus='published'`, [t.after, t.id]) as any;
      if (u1.affectedRows !== 1 || u2.affectedRows !== 1) throw new Error("неочакван брой редове");
      await conn.commit(); done++;
    } catch (e) { await conn.rollback(); failed++; console.log(`${t.id}: пропуснат — ${(e as Error).message}`); }
  }
  console.log(JSON.stringify({ записани: done, неуспешни: failed }));
}
await conn.end();
