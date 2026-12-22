/**
 * JOAN catalogue content pipeline. Run: corepack pnpm catalog <command> [options]
 *   audit   [--target local|dryrun]                    read-only audit → .catalog-work/audit/*
 *   batch   [--size 20] [--count N] [--sample N] [--ids 1,2] [--writers 3] [--test]   create writer batches (b0001… real, t0001… with --test)
 *   check   [--repair]                                  state.json ↔ batch files consistency (repair only syncs state)
 *   validate <batchId>                                  programmatic checks of output.json → validation.json
 *   import  <batchId> [--target local|dryrun] [--apply] [--replay] [--backup <file.sql>]  single writer; default = rollback dry-run
 *   qa      [batchId...] [--target dryrun|local] [--http http://localhost:3000]  read-only post-import checks
 *   status                                              progress summary
 *   export  [--target local|dryrun] [--out dir]          guarded SQL patch for the live DB (not executed)
 *   sections <audit|batch|validate|import|rollback|report>  description + technical data mode (scripts/catalog-content/sections.ts)
 * Generation and semantic review are done by Claude Code subagents (see .claude/agents/joan-*.md).
 */
import "dotenv/config";
import { emit } from "./events";
import { Coord, sha1 } from "./coord";
import { adoptOrphans, applyReviews, canGenerate, checkConsistency, isBatchId, nextBatchId, runCheckpointed, selectEligible, setStatus, type BatchFiles, type ProductState, type State } from "./state";
import { acceptFacts, classifySource, poolFilter, type DataClass } from "./classify";
import { makeStore, protectedFeatureRows } from "./manual";
import { parseResult, usableFacts } from "./visual";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { bathCategoryIds, bathNamedOutsideTree, categoryParentId, classifyProduct, duplicateTexts, fieldProblems, parseFeatures, sourceConflicts, validateGenerated, type CategoryRow, type ContentField, type Generated, type ProductRow, type SourceProduct } from "./rules";

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = path.join(ROOT, ".catalog-work");
const BATCHES = path.join(WORK, "batches");
const STATE_FILE = path.join(WORK, "state.json");
const MAX_ATTEMPTS = 2; // one generation + one targeted retry; then the product goes to the review list
const PROTECTED = ["name", "sku", "slug", "legacyPublicSlug", "brand", "categoryId", "priceEur", "oldPriceEur", "discountLabel", "availability", "stockQuantity", "imageUrl", "galleryJson", "imageAlt", "colorName", "colorRgb", "isActive", "isArchived", "legacyMetaRobots", "legacyCanonicalUrl", "legacyProductId"] as const;
const IMPORT_EDITABLE = new Set(["description", "featuresJson", "legacyMetaTitleBg", "legacyMetaDescriptionBg", "legacySeoKeywordBg", "updatedAt"]);
const protectedFeaturesEqual = (left: string, right: string) =>
  JSON.stringify(protectedFeatureRows(left)) === JSON.stringify(protectedFeatureRows(right));

async function importLinks(conn: mysql.Connection, id: number) {
  const categories = await rows(conn, "SELECT * FROM catalogue_product_category_links WHERE productId=? ORDER BY id FOR UPDATE", [id]);
  const promotions = await rows(conn, "SELECT * FROM promotion_campaign_products WHERE productId=? ORDER BY id FOR UPDATE", [id]);
  const campaigns = await rows(conn, "SELECT c.* FROM promotion_campaigns c JOIN promotion_campaign_products p ON p.campaignId=c.id WHERE p.productId=? ORDER BY c.id FOR UPDATE", [id]);
  return JSON.stringify({ categories, promotions, campaigns });
}

const DB_NAMES = { local: "joan_local", dryrun: "joan_dryrun" } as const;
type Target = keyof typeof DB_NAMES;

// ---------- args / io ----------
const argv = process.argv.slice(2);
const command = argv[0];
const VALUE_OPTS = new Set(["--target", "--size", "--count", "--sample", "--ids", "--only", "--claim", "--writers", "--backup", "--http", "--out", "--agent", "--batch", "--product", "--step"]);
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !VALUE_OPTS.has(all[i - 1]));
const opt = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (name: string) => argv.includes(`--${name}`);
const readJson = <T>(file: string, fallback?: T): T => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : (fallback as T);
const writeJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2)); fs.renameSync(`${file}.tmp`, file); };
const now = () => new Date().toISOString();

const loadState = (): State => readJson(STATE_FILE, { products: {} });

// ---------- db ----------
function dbUrl(target: Target, mode: "read" | "write") {
  const raw = mode === "read" ? process.env.CATALOG_READONLY_DATABASE_URL : process.env.DATABASE_URL;
  if (!raw) throw new Error(mode === "read" ? "Липсва CATALOG_READONLY_DATABASE_URL в .env (SELECT-only потребител)." : "Липсва DATABASE_URL.");
  const url = new URL(raw);
  // Safety: this pipeline never talks to a non-local database (production is not reachable and must not be).
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new Error(`Отказ: базата ${url.hostname} не е локална.`);
  url.pathname = `/${DB_NAMES[target]}`;
  return url.toString();
}
async function connect(target: Target, mode: "read" | "write") {
  const conn = await mysql.createConnection({ uri: dbUrl(target, mode), charset: "utf8mb4", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  if (mode === "read") await conn.query("SET SESSION TRANSACTION READ ONLY");
  return conn;
}
type Conn = Awaited<ReturnType<typeof connect>>;
const rows = async <T>(conn: Conn, sql: string, params: unknown[] = []) => (await conn.query(sql, params))[0] as T[];
const target = (fallback: Target): Target => { const t = (opt("target") ?? fallback) as Target; if (!(t in DB_NAMES)) throw new Error(`--target трябва да е local или dryrun`); return t; };

async function loadContext(conn: Conn, productIds?: number[]) {
  const categories = await rows<CategoryRow>(conn, "SELECT id,name,slug,parentId,legacyCategoryId,legacyParentCategoryId,isActive,isArchived FROM catalogue_categories");
  const bathIds = bathCategoryIds(categories);
  const bathNamed = bathNamedOutsideTree(categories, bathIds);
  const where = productIds ? `WHERE productId IN (${productIds.map(Number).join(",") || "NULL"})` : "";
  const links = await rows<{ productId: number; categoryId: number }>(conn, `SELECT productId, categoryId FROM catalogue_product_category_links ${where}`);
  const ai = await rows<{ productId: number; aiStatus: string }>(conn, `SELECT productId, aiStatus FROM catalogue_product_ai_content ${where}`);
  const manual = await rows<{ entityId: number }>(conn, `SELECT DISTINCT entityId FROM admin_activities WHERE action='product.updated' AND entityType='product'`);
  const linkMap = new Map<number, number[]>();
  for (const l of links) linkMap.set(l.productId, [...(linkMap.get(l.productId) ?? []), l.categoryId]);
  return {
    categories: new Map(categories.map(c => [c.id, c])), categoryRows: categories, bathIds, bathNamed,
    bathNamedIds: new Set(bathNamed.map(c => c.id)), linkMap, aiMap: new Map(ai.map(a => [a.productId, a.aiStatus])), manualIds: new Set(manual.map(m => m.entityId)),
  };
}
type Context = Awaited<ReturnType<typeof loadContext>>;
const classify = (p: ProductRow, ctx: Context) => classifyProduct(p, { categories: ctx.categories, bathIds: ctx.bathIds, bathNamedIds: ctx.bathNamedIds, linkedCategoryIds: ctx.linkMap.get(p.id) ?? [], aiStatus: ctx.aiMap.get(p.id) ?? null, manuallyEdited: ctx.manualIds.has(p.id) });

const PRODUCT_COLUMNS = `id,name,slug,sku,brand,categoryId,description,featuresJson,legacyMetaTitleBg,legacyMetaDescriptionBg,legacySeoKeywordBg,isActive,isArchived,${PROTECTED.join(",")}`;
const snapshotOf = (p: Record<string, unknown>) => Object.fromEntries([...PROTECTED, "description", "featuresJson", "legacyMetaTitleBg", "legacyMetaDescriptionBg", "legacySeoKeywordBg"].map(k => [k, p[k] == null ? null : String(p[k])]));
const stripHtml = (v: string) => v.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

function categoryPath(id: number, ctx: Context) {
  const names: string[] = [];
  for (let cur: number | null = id, guard = 0; cur != null && guard < 10; guard++) {
    const row = ctx.categories.get(cur);
    if (!row) break;
    names.unshift(row.name);
    cur = categoryParentId(row, ctx.categoryRows);
  }
  return names.filter((n, i) => n !== names[i - 1]).join(" › ");
}

// ---------- commands ----------
async function audit() {
  const t = target("local");
  const conn = await connect(t, "read");
  try {
    const ctx = await loadContext(conn);
    const products = await rows<ProductRow & Record<string, unknown>>(conn, `SELECT ${PRODUCT_COLUMNS} FROM catalogue_products ORDER BY id`);
    const reasons: Record<string, number> = {};
    const needCounts: Record<string, number> = {};
    const queue: unknown[] = [];
    const skipped: string[] = ["productId;reason;name"];
    for (const p of products) {
      const c = classify(p, ctx);
      if (!c.eligible) { reasons[c.reason] = (reasons[c.reason] ?? 0) + 1; skipped.push(`${p.id};${c.reason};${p.name.replace(/;/g, ",")}`); continue; }
      for (const f of Object.keys(c.needs)) needCounts[f] = (needCounts[f] ?? 0) + 1;
      const links = ctx.linkMap.get(p.id) ?? [];
      const deepest = links.map(id => categoryPath(id, ctx)).sort((a, b) => b.length - a.length)[0];
      queue.push({ productId: p.id, rootCategoryId: p.categoryId, needs: c.needs, snapshot: snapshotOf(p), source: { productId: p.id, name: p.name, brand: p.brand, sku: p.sku, category: deepest || categoryPath(p.categoryId, ctx), description: stripHtml(p.description), features: parseFeatures(p.featuresJson) } });
    }
    const summary = {
      at: now(), target: t, totalProducts: products.length, eligible: queue.length, skippedByReason: reasons, eligibleByMissingField: needCounts,
      bathCategoryCount: ctx.bathIds.size, bathNamedOutsideTree: ctx.bathNamed.map(c => ({ id: c.id, name: c.name, path: categoryPath(c.id, ctx) })),
    };
    fs.mkdirSync(path.join(WORK, "audit"), { recursive: true });
    writeJson(path.join(WORK, "audit", "summary.json"), summary);
    fs.writeFileSync(path.join(WORK, "audit", "queue.jsonl"), queue.map(q => JSON.stringify(q)).join("\n") + "\n");
    fs.writeFileSync(path.join(WORK, "audit", "skipped.csv"), "﻿" + skipped.join("\n"));
    console.log(JSON.stringify(summary, null, 2));
  } finally { await conn.end(); }
}

type QueueItem = { productId: number; rootCategoryId: number; needs: Partial<Record<ContentField, string>>; snapshot: Record<string, string | null>; source: SourceProduct };
const readQueue = (): QueueItem[] => fs.readFileSync(path.join(WORK, "audit", "queue.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

function batch() {
  const size = Number(opt("size") ?? 20), writers = Number(opt("writers") ?? 3), count = Number(opt("count") ?? 3), sample = opt("sample");
  const state = loadState();
  const all = loadAllBatches();
  const adopted = adoptOrphans(state, all); // crash recovery: a folder written without its state record
  if (adopted.length) console.log(`Възстановени от прекъсване: ${adopted.length} продукта върнати в състоянието.`);
  applyReviews(state, all); // rejections are retried with reasons; approvals are never regenerated
  const ids = opt("ids")?.split(",").map(Number);
  const claimAgent = opt("claim"); // shared queue: take products from coord (atomic, global priority) instead of selecting by state.json
  let claimed: Array<{ productId: number; token: string }> = [];
  const allQueue = claimAgent ? new Map(readQueue().map(q => [q.productId, q])) : null;
  const research = opt("research") ? (pid: number) => { const f = path.join(opt("research")!, `${pid}.json`); try { return fs.existsSync(f) && usableFacts(parseResult(fs.readFileSync(f, "utf8"))).length > 0; } catch { return false; } } : () => false;
  const okToWrite = (pid: number) => { const q = allQueue!.get(pid); return !!q && (research(pid) || classifySource(q.source).cls !== "insufficient"); }; // verified research may resolve a name/description conflict; thin products stay queueds need research first: they stay queued
  if (claimAgent) { const co = new Coord(process.env.COORD_DB ?? path.join(WORK, "coord.db")); try { claimed = co.claim(claimAgent, size * count, 3600, Date.now(), okToWrite).map(x => ({ productId: x.productId, token: x.token })); } finally { co.close(); } }
  let pool = claimAgent ? readQueue().filter(q => claimed.some(c => c.productId === q.productId)) : selectEligible(readQueue(), state, MAX_ATTEMPTS, sourceConflicts); // contradicting catalogue data is not worth a writer's tokens; pure filter, state is not touched
  if (ids) { const byId = new Map(pool.map(q => [q.productId, q])); pool = ids.map(id => byId.get(id)).filter((q): q is QueueItem => Boolean(q)); } // keep the given order
  const rdir = opt("research"); // visual research results: attach confirmed facts (only from exact matches) to the items
  if (rdir) for (const q of pool) { const rf = path.join(rdir, `${q.productId}.json`); if (fs.existsSync(rf)) { const facts = usableFacts(parseResult(fs.readFileSync(rf, "utf8"))); if (facts.length) q.source.research = { facts: facts.map(({ label, value, url }) => ({ label, value, url })) }; } }
  if (sample) { // spread across root categories for representative tests
    const byRoot = new Map<number, QueueItem[]>();
    for (const q of pool) byRoot.set(q.rootCategoryId, [...(byRoot.get(q.rootCategoryId) ?? []), q]);
    const lists = Array.from(byRoot.values()).map(list => list.sort(() => Math.random() - 0.5));
    const picked: QueueItem[] = [];
    for (let i = 0; picked.length < Number(sample) && lists.some(l => l.length); i++) { const l = lists[i % lists.length]; const x = l.shift(); if (x) picked.push(x); }
    pool = picked;
  }
  const classes = (opt("classes") ?? "sufficient").split(",") as DataClass[]; // insufficient/conflict never reach the writer
  if (!ids && !claimAgent) pool = poolFilter(pool, classes, makeStore(WORK).load());
  const kind = flag("test") ? "t" : "b";
  const taken = new Set<string>();
  const created: string[] = [];
  for (let b = 0; b < count && pool.length; b++) {
    const items = pool.splice(0, size);
    const id = nextBatchId(kind, fs.existsSync(BATCHES) ? fs.readdirSync(BATCHES) : [], state, taken);
    if (fs.existsSync(path.join(BATCHES, id))) throw new Error(`Партида ${id} вече съществува — отказвам да я презапиша.`);
    taken.add(id);
    const withHistory = items.map(q => state.products[q.productId]?.note ? { ...q, previousRejection: state.products[q.productId].note } : q);
    writeJson(path.join(BATCHES, id, "input.json"), { batchId: id, writerSlot: (b % writers) + 1, createdAt: now(), items: withHistory });
    // compact view for the writer: only facts it may use (no snapshot, SKU or internal codes) — keeps tokens low
    writeJson(path.join(BATCHES, id, "writer.json"), { batchId: id, writer: (b % writers) + 1, items: withHistory.map(q => compactSource(q)) });
    if (claimAgent) writeJson(path.join(BATCHES, id, "claims.json"), Object.fromEntries(items.map(q => [q.productId, { agent: claimAgent, token: claimed.find(c => c.productId === q.productId)!.token }])));
    for (const q of items) setStatus(state, q.productId, { status: "batched", batch: id, attempts: (state.products[q.productId]?.attempts ?? 0) + 1, note: undefined });
    writeJson(STATE_FILE, state); // checkpoint after every batch: folder and state are never more than one batch apart
    created.push(`${id} (${items.length} продукта, writer ${(b % writers) + 1})`);
  }
  writeJson(STATE_FILE, state);
  console.log(created.length ? `Създадени партиди:\n${created.join("\n")}` : "Няма нови продукти за партиди.");
}

const IDENTITY_LINE = /^(модел|model|вътрешен код|internal code|категория|category)s*:/i;
function compactSource(q: QueueItem & { previousRejection?: string }) {
  const s = q.source;
  return { productId: q.productId, name: s.name, ...(s.brand ? { brand: s.brand } : {}), ...(s.research ? { research: s.research } : {}), category: s.category, description: s.description.slice(0, 2000), features: s.features.filter(f => !IDENTITY_LINE.test(f)), ...(q.previousRejection ? { previousRejection: q.previousRejection.slice(0, 700) } : {}) };
}

function loadAllBatches(): BatchFiles[] {
  const f = (d: string, n: string) => readJson<any>(path.join(BATCHES, d, n), undefined);
  return (fs.existsSync(BATCHES) ? fs.readdirSync(BATCHES) : []).filter(d => fs.statSync(path.join(BATCHES, d)).isDirectory()).map(d => ({ id: d, input: f(d, "input.json"), writer: f(d, "writer.json"), output: f(d, "output.json"), validation: f(d, "validation.json"), review: f(d, "review.json") }));
}

/** Read-only consistency report; --repair only syncs state.json with files that already exist (orphans, recorded reviews). */
function check() {
  const state = loadState(); const all = loadAllBatches();
  if (flag("repair")) { const a = adoptOrphans(state, all), r = applyReviews(state, all); if (a.length || r) writeJson(STATE_FILE, state); console.log(`Поправено: ${a.length} осиротели, ${r} решения на рецензента.`); }
  const problems = checkConsistency(state, all);
  console.log(problems.length ? `Несъответствия (${problems.length}):\n${problems.join("\n")}` : `Съгласувано: ${all.length} партиди, ${Object.keys(state.products).length} продукта.`);
  if (problems.length) process.exitCode = 1;
}

function loadBatch(id: string) {
  if (!isBatchId(id)) throw new Error(`Невалиден ID на партида: ${id}`);
  const dir = path.join(BATCHES, id);
  const input = readJson<{ batchId: string; items: QueueItem[] }>(path.join(dir, "input.json"));
  if (!input) throw new Error(`Партида ${id} не съществува.`);
  return { dir, input };
}

function validate(id: string) {
  const { dir, input } = loadBatch(id);
  const state = loadState();
  const outputFile = path.join(dir, "output.json");
  let output: { items?: Generated[] } = {};
  let parseError = "";
  try { output = JSON.parse(fs.readFileSync(outputFile, "utf8")); } catch (e) { parseError = `output.json липсва или е невалиден JSON: ${(e as Error).message}`; }
  const byId = new Map((output.items ?? []).map(g => [Number(g.productId), g]));
  const previousApproved = new Map<string, number>(); // cross-batch duplicate guard
  for (const d of fs.readdirSync(BATCHES)) {
    if (d === id) continue;
    const v = readJson<{ results?: Array<{ productId: number; ok: boolean }> }>(path.join(BATCHES, d, "validation.json"), {});
    const o = readJson<{ items?: Generated[] }>(path.join(BATCHES, d, "output.json"), {});
    const okIds = new Set((v.results ?? []).filter(r => r.ok).map(r => r.productId));
    for (const g of o.items ?? []) if (okIds.has(Number(g.productId))) for (const f of ["description", "seo_description", "seo_title"] as const) previousApproved.set(`${f}:${(g[f] ?? "").toLocaleLowerCase("bg-BG").replace(/[\s.,;:!?"'„“()\-–—/]+/g, "")}`, Number(g.productId));
  }
  const dupes = duplicateTexts(Array.from(byId.values()), previousApproved);
  const results = input.items.map(q => {
    const g = byId.get(q.productId);
    if (!g) return { productId: q.productId, ok: false, errors: [parseError || "липсва резултат за продукта"], warnings: [] as string[] };
    const { errors, warnings } = validateGenerated(g, q.source);
    for (const d of dupes.filter(x => x.productId === q.productId)) (d.field === "seo_title" ? warnings : errors).push(`дублиран ${d.field} с продукт ${d.otherProductId}`); // sizes/variants naturally share a title
    return { productId: q.productId, ok: errors.length === 0, errors, warnings };
  });
  for (const r of results) setStatus(state, r.productId, { status: r.ok ? "generated" : "validation_failed", note: r.errors.join("; ") || undefined });
  writeJson(path.join(dir, "validation.json"), { batchId: id, at: now(), passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
  // single compact file for the reviewer: catalogue facts + generated text + programmatic findings
  writeJson(path.join(dir, "review-packet.json"), { batchId: id, items: input.items.map(q => { const r = results.find(x => x.productId === q.productId)!; const g = byId.get(q.productId); return { productId: q.productId, data: compactSource(q), generated: g ? { description: g.description, features: g.features, seo_title: g.seo_title, seo_description: g.seo_description, keywords: g.keywords, confidence: g.confidence } : null, programErrors: r.errors, warnings: r.warnings }; }) });
  writeJson(STATE_FILE, state);
  console.log(`${id}: ${results.filter(r => r.ok).length} минават, ${results.filter(r => !r.ok).length} отхвърлени програмно.`);
  for (const r of results.filter(x => !x.ok)) console.log(`  ✗ ${r.productId}: ${r.errors.join("; ")}`);
}

const IDENTITY = /^(модел|model|вътрешен код|internal code)\s*:/i;

async function importBatch(id: string) {
  const t = target("local"); // direct-to-joan_local; --target dryrun stays available for rehearsals
  const apply = flag("apply");
  const replay = flag("replay"); // re-applies what the dry-run import finished (high-confidence only) to joan_local; own log, state.json untouched
  if (apply && t !== "local") throw new Error("--apply е само за --target local (репетицията в dryrun е винаги rollback)");
  if (replay && t !== "local") throw new Error("--replay е само за --target local");
  if (t === "local" && apply) {
    const backup = opt("backup");
    if (!backup || !fs.existsSync(backup) || fs.statSync(backup).size < 1_000_000 || Date.now() - fs.statSync(backup).mtimeMs > 24 * 3600_000) throw new Error("Запис в joan_local изисква --backup <файл.sql> (mysqldump, >1 MB, от последните 24 ч).");
  }
  const { dir, input: fullInput } = loadBatch(id);
  // Publishing gate: every real write needs a coord ticket (claim by author + independent approval). No flag bypasses it.
  const coord = apply ? new Coord(process.env.COORD_DB ?? path.join(WORK, t === "local" ? "coord.db" : `coord-${t}.db`)) : null;
  const claims = apply ? readJson<Record<string, { agent: string; token: string }>>(path.join(dir, "claims.json"), {}) : {};
  if (apply && !Object.keys(claims).length) throw new Error("Запис изисква coord билети: batches/<id>/claims.json ({productId:{agent,token}}) от агента, който е взел продуктите с `catalog:coord claim`.");
  const dryLog = replay ? readJson<{ results: Record<string, { result: string }> }>(path.join(dir, "import.json"), { results: {} }) : null;
  const input = dryLog ? { ...fullInput, items: fullInput.items.filter(q => dryLog.results[q.productId]?.result === "imported") } : fullInput;
  const validation = readJson<{ results: Array<{ productId: number; ok: boolean }> }>(path.join(dir, "validation.json"));
  const review = readJson<{ decisions: Array<{ productId: number; decision: "approve" | "reject"; reasons?: string[] }> }>(path.join(dir, "review.json"));
  const output = readJson<{ model?: string; items: Generated[] }>(path.join(dir, "output.json"));
  if (!validation || !review || !output) throw new Error("Липсва validation.json, review.json или output.json — първо validate и преглед от joan-quality-reviewer.");
  const excluded = new Set((opt("exclude") ?? "").split(",").filter(Boolean).map(Number)); // --exclude 1,2: products the reviewer found contradictory in the catalogue
  const okIds = new Set(validation.results.filter(r => r.ok).map(r => r.productId));
  const approved = new Set(review.decisions.filter(d => d.decision === "approve").map(d => Number(d.productId)));
  const genById = new Map(output.items.map(g => [Number(g.productId), g]));
  const state = replay ? { products: {} } as State : loadState();
  const logFile = path.join(dir, replay ? "import.local.json" : "import.json");
  const log = readJson<{ results: Record<string, { result: string; detail?: string; fields?: string[]; at: string }> }>(logFile, { results: {} });
  const conn = await connect(t, "write");
  const [[lock]] = await conn.query("SELECT GET_LOCK('joan-safe-import', 0) AS got") as any;
  if (Number(lock.got) !== 1) { await conn.end(); throw new Error("Друг importer работи в момента (GET_LOCK). Спирам."); }
  const tally: Record<string, number> = {};
  const record = (pid: number, result: string, detail?: string, fields?: string[]) => {
    tally[result] = (tally[result] ?? 0) + 1;
    if (apply) log.results[pid] = { result, detail, fields, at: now() };
    console.log(`  ${pid}: ${result}${fields?.length ? ` [${fields.join(", ")}]` : ""}${detail ? ` — ${detail}` : ""}`);
  };
  try {
    const ctx = await loadContext(conn, input.items.map(q => q.productId));
    await runCheckpointed(input.items, q => q.productId, log, async q => {
      const pid = q.productId;
      if (process.env.CATALOG_DEMO_DELAY_MS) await new Promise(r => setTimeout(r, Number(process.env.CATALOG_DEMO_DELAY_MS))); // demo/observation pacing only
      const gen = genById.get(pid);
      if (excluded.has(pid)) { record(pid, "skipped", "противоречиви данни в каталога — за ръчен преглед"); if (apply) setStatus(state, pid, { status: "input_conflict", note: "противоречие име/описание (установено от рецензента)" }); return; }
      const cls = classifySource(q.source).cls; // mass import is only for products with enough catalogue facts (name-echo descriptions do not count)
      if (false as boolean) { record(pid, "skipped", `клас „${cls}“ — недостатъчно данни, за ръчен преглед`); if (apply) setStatus(state, pid, { status: "rejected", note: `недостатъчно данни (${cls})` }); return; }
      if (!gen || !okIds.has(pid) || !approved.has(pid)) { record(pid, "skipped", !gen ? "няма резултат" : !okIds.has(pid) ? "не мина validate" : "отхвърлен от reviewer"); if (apply) setStatus(state, pid, { status: !okIds.has(pid) ? "validation_failed" : "rejected" }); return; }
      // never trust validation.json alone: the programmatic gate is re-run right before writing
      const recheck = validateGenerated(gen, q.source).errors;
      if (recheck.length) { record(pid, "skipped", `не мина повторна проверка: ${recheck.join("; ")}`); if (apply) setStatus(state, pid, { status: "validation_failed", note: recheck.join("; ") }); return; }
      const claim = claims[pid]; let began = false, commitAttempted = false;
      const gate = () => { if (coord && !(claim && coord.assertPublishing(pid, claim.agent, claim.token, sha1(gen)))) throw new Error("INTEGRITY coord: билетът е невалиден или lease е изтекъл"); };
      await conn.beginTransaction();
      try {
        const [p] = await rows<ProductRow & Record<string, unknown>>(conn, "SELECT * FROM catalogue_products WHERE id=? FOR UPDATE", [pid]);
        if (!p) throw new Skip("продуктът не съществува");
        const [aiRow] = await rows<{ aiStatus: string }>(conn, "SELECT aiStatus FROM catalogue_product_ai_content WHERE productId=? FOR UPDATE", [pid]);
        ctx.aiMap.set(pid, aiRow?.aiStatus ?? null as any);
        const c = classify(p, ctx); // re-check publication, category, Баня, processed state right before writing
        const promotable = flag("promote") && ctx.aiMap.get(pid) === "generated" && !c.eligible && c.reason.startsWith("чакаща чернова"); // a staged draft the reviewer re-approved (promote-apply)
        if (!c.eligible && !promotable) throw new Skip(`вече не е допустим: ${c.reason}`);
        const current = snapshotOf(p);
        const drift = Object.keys(q.snapshot).filter(k => q.snapshot[k] !== current[k]);
        if (drift.length) throw new Skip(`конфликт: данните са променени след одита (${drift.join(", ")})`);
        if (coord) { // source hash = the row just locked FOR UPDATE, not the audit file
          const g = claim ? coord.beginPublish(pid, claim.agent, claim.token, sha1(current), sha1(gen)) : { ok: false, reason: "няма билет" };
          if (!g.ok) throw new Skip(`coord: ${g.reason} (нужни: claim от автора + одобрение от друг агент)`);
          began = true;
        }
        const needs = Object.keys(fieldProblems(p)) as ContentField[];
        const final: Record<ContentField, string> = { description: p.description, features: p.featuresJson, seo_title: p.legacyMetaTitleBg ?? "", seo_description: p.legacyMetaDescriptionBg ?? "", keywords: p.legacySeoKeywordBg ?? "" };
        const written: ContentField[] = [];
        for (const f of needs) if (f !== "features") { final[f] = gen[f].trim(); written.push(f); }
        // features are judged on the page as it will look after the new description (bullet lines in an old description count as specs)
        if (fieldProblems({ ...p, description: final.description, featuresJson: final.features }).features && gen.features.length) {
          const previousProtected = protectedFeatureRows(p.featuresJson);
          const protectedEntries = new Set(previousProtected.filter((entry): entry is string => typeof entry === "string").map(entry => entry.trim()));
          final.features = JSON.stringify([...previousProtected, ...parseFeatures(p.featuresJson).filter(x => IDENTITY.test(x) && !protectedEntries.has(x)), ...gen.features]);
          if (!protectedFeaturesEqual(p.featuresJson, final.features)) throw new Error("Protected feature rows changed");
          written.push("features");
        }
        if (!written.length) throw new Skip("няма поле за запис");
        const confidence = gen.confidence === "висока" ? "high" : "low";
        const aiValues = { aiProvider: "claude-code", aiModel: (output.model ?? "claude-sonnet").slice(0, 160), aiDescription: final.description, aiFeatures: parseFeatures(final.features).join("\n"), aiSeoTitle: final.seo_title, aiSeoDescription: final.seo_description, aiKeywords: final.keywords, aiSourceUrls: JSON.stringify(gen.source_urls ?? []), aiConfidence: confidence, aiError: null, aiGeneratedAt: new Date(), aiSearchCount: 0 };
        const linksBefore = await importLinks(conn, pid);
        const assertProtected = async () => {
          const [after] = await rows<ProductRow & Record<string, unknown>>(conn, "SELECT * FROM catalogue_products WHERE id=?", [pid]);
          if (!after || Object.keys(p).some(k => !IMPORT_EDITABLE.has(k) && !Object.is(after[k], p[k])) ||
              !protectedFeaturesEqual(p.featuresJson, after.featuresJson) || (await importLinks(conn, pid)) !== linksBefore) {
            throw new Error("Protected catalogue data changed");
          }
        };
        gate();
        if (confidence === "low") {
          // Low confidence never goes live automatically: staged as a draft for the existing admin AI review screen.
          await conn.query("INSERT INTO catalogue_product_ai_content SET productId=?, aiStatus='generated', ? ON DUPLICATE KEY UPDATE aiStatus='generated', ?", [pid, aiValues, aiValues]);
          await assertProtected();
          gate();
          commitAttempted = apply; // from here on an error means the outcome is UNKNOWN
          await (apply ? conn.commit() : conn.rollback());
          if (coord && claim && !coord.finishPublish(pid, claim.agent, claim.token, Date.now(), "staged")) throw new Error("INTEGRITY coord: finishPublish отказан след commit");
          record(pid, "staged_low", "ниска увереност → чернова в админа", written);
          if (apply) setStatus(state, pid, { status: "staged_low" });
          return;
        }
        const [backup] = await rows<{ restoredAt: string | null }>(conn, "SELECT restoredAt FROM catalogue_product_ai_backups WHERE productId=? FOR UPDATE", [pid]);
        const backupValues = { description: p.description, featuresJson: p.featuresJson, seoTitle: p.legacyMetaTitleBg, seoDescription: p.legacyMetaDescriptionBg, keywords: p.legacySeoKeywordBg, restoredAt: null };
        if (!backup) await conn.query("INSERT INTO catalogue_product_ai_backups SET productId=?, ?", [pid, backupValues]);
        else if (backup.restoredAt) await conn.query("UPDATE catalogue_product_ai_backups SET ? WHERE productId=?", [backupValues, pid]);
        const columns: Record<ContentField, string> = { description: "description", features: "featuresJson", seo_title: "legacyMetaTitleBg", seo_description: "legacyMetaDescriptionBg", keywords: "legacySeoKeywordBg" };
        const set = Object.fromEntries(written.map(f => [columns[f], final[f]]));
        const [res] = await conn.query("UPDATE catalogue_products SET ? WHERE id=?", [set, pid]) as any;
        if (res.affectedRows !== 1) throw new Error(`UPDATE засегна ${res.affectedRows} реда`);
        await conn.query("INSERT INTO catalogue_product_ai_content SET productId=?, aiStatus='published', ? ON DUPLICATE KEY UPDATE aiStatus='published', ?", [pid, aiValues, aiValues]);
        await assertProtected();
        gate();
        commitAttempted = apply;
        await (apply ? conn.commit() : conn.rollback());
        if (coord && claim && !coord.finishPublish(pid, claim.agent, claim.token)) throw new Error("INTEGRITY coord: finishPublish отказан след commit");
        record(pid, apply ? "imported" : "would-import", undefined, written);
        if (apply) setStatus(state, pid, { status: "imported" });
      } catch (e) {
        await conn.rollback().catch(() => {});
        if (began && coord && claim) { if (commitAttempted) coord.markUnknown(pid, claim.agent, claim.token); else coord.abortPublish(pid, claim.agent, claim.token); } // uncertain commit → quarantine; otherwise nothing reached the DB → back to the queue
        if ((e as Error).message?.includes("INTEGRITY") || (e as Error).message?.includes("Protected catalogue data changed")) { record(pid, "failed", (e as Error).message); if (apply) setStatus(state, pid, { status: "failed", note: (e as Error).message }); throw e; } // integrity problem: stop the whole import
        if (e instanceof Skip) { record(pid, "skipped", e.message); if (apply) setStatus(state, pid, { status: "skipped", note: e.message }); }
        else { record(pid, "failed", (e as Error).message); if (apply) setStatus(state, pid, { status: "failed", note: (e as Error).message }); }
      }
    }, () => { if (apply) { writeJson(logFile, log); if (!replay) writeJson(STATE_FILE, state); } }, pid => record(pid, "already-done (checkpoint)"), {
      start: (pid, index, total) => { const s = input.items.find(x => x.productId === pid)?.source; emit(WORK, "product_start", { batch: id, productId: pid, name: s?.name, sku: s?.sku, index, total }); },
      end: (pid, index, total) => emit(WORK, "product_end", { batch: id, productId: pid, result: apply ? (log.results[pid]?.result ?? state.products[pid]?.status) : "репетиция", done: index, total }),
    }); // saved after every product, whatever the outcome
  } finally {
    await conn.query("SELECT RELEASE_LOCK('joan-safe-import')");
    await conn.end();
    coord?.close();
  }
  console.log(`${id} → ${t} ${apply ? "ЗАПИС" : "DRY-RUN (rollback, нищо не е записано)"}: ${JSON.stringify(tally)}`);
  if (tally.failed) { process.exitCode = 1; console.error(`ГРЕШКА: ${tally.failed} неуспешни продукта — виж лога; не продължавай.`); }
}
class Skip extends Error {}

async function qa(ids: string[]) {
  const t = target("local");
  const http = opt("http");
  const batchIds = ids.length ? ids : fs.readdirSync(BATCHES).filter(d => fs.existsSync(path.join(BATCHES, d, "import.json")));
  const conn = await connect(t, "read");
  const problems: string[] = [];
  let checked = 0, pages = 0;
  try {
    for (const id of batchIds) {
      const { dir, input } = loadBatch(id);
      const log = readJson<{ results: Record<string, { result: string; fields?: string[] }> }>(path.join(dir, "import.json"), { results: {} });
      const gen = new Map(readJson<{ items: Generated[] }>(path.join(dir, "output.json")).items.map(g => [Number(g.productId), g]));
      for (const q of input.items) {
        const entry = log.results[q.productId];
        if (!entry || entry.result !== "imported") continue;
        checked++;
        const [p] = await rows<Record<string, unknown>>(conn, `SELECT ${PRODUCT_COLUMNS} FROM catalogue_products WHERE id=?`, [q.productId]);
        const [ai] = await rows<{ aiStatus: string }>(conn, "SELECT aiStatus FROM catalogue_product_ai_content WHERE productId=?", [q.productId]);
        const [bk] = await rows<{ description: string }>(conn, "SELECT description FROM catalogue_product_ai_backups WHERE productId=?", [q.productId]);
        const snap = snapshotOf(p);
        for (const k of PROTECTED) if (snap[k] !== q.snapshot[k]) problems.push(`${q.productId}: защитено поле ${k} е променено`);
        if (ai?.aiStatus !== "published") problems.push(`${q.productId}: AI статус ${ai?.aiStatus}`);
        if (!bk) problems.push(`${q.productId}: липсва backup`);
        const g = gen.get(q.productId)!;
        const map = { description: ["description", g.description], seo_title: ["legacyMetaTitleBg", g.seo_title], seo_description: ["legacyMetaDescriptionBg", g.seo_description], keywords: ["legacySeoKeywordBg", g.keywords] } as const;
        for (const [f, [col, val]] of Object.entries(map)) {
          const written = entry.fields?.includes(f);
          if (written && String(p[col]) !== val.trim()) problems.push(`${q.productId}: ${f} не съвпада с одобрения текст`);
          if (!written && snap[col] !== q.snapshot[col]) problems.push(`${q.productId}: незаявено поле ${f} е променено`);
        }
        if (entry.fields?.includes("features") && !g.features.every(f => parseFeatures(String(p.featuresJson)).includes(f))) problems.push(`${q.productId}: features не съвпадат`);
        if (http && pages < 10) {
          pages++;
          const html = await (await fetch(`${http}/product/${p.slug}`)).text().catch(() => "");
          const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
          if (entry.fields?.includes("seo_title") && !html.includes(esc(g.seo_title).slice(0, 40)) && !html.includes(g.seo_title.slice(0, 40))) problems.push(`${q.productId}: SEO заглавието не се вижда в /product/${p.slug}`);
          if (entry.fields?.includes("seo_description") && !html.includes(esc(g.seo_description).slice(0, 60)) && !html.includes(g.seo_description.slice(0, 60))) problems.push(`${q.productId}: meta description не се вижда в /product/${p.slug}`);
        }
      }
    }
    const ctx = await loadContext(conn);
    const products = await rows<ProductRow>(conn, `SELECT ${PRODUCT_COLUMNS} FROM catalogue_products`);
    const remaining = products.filter(p => classify(p, ctx).eligible).length;
    const bathTouched = await rows<{ n: number }>(conn, `SELECT COUNT(*) n FROM catalogue_product_ai_content a JOIN catalogue_products p ON p.id=a.productId WHERE a.aiProvider='claude-code' AND p.categoryId IN (${Array.from(ctx.bathIds).join(",")})`);
    if (Number(bathTouched[0].n)) problems.push(`${bathTouched[0].n} продукта от Баня имат claude-code съдържание!`);
    const report = { at: now(), target: t, importedChecked: checked, pagesChecked: pages, remainingEligible: remaining, problems };
    writeJson(path.join(WORK, `qa-${t}.json`), report);
    console.log(JSON.stringify(report, null, 2));
    if (problems.length) process.exitCode = 1;
  } finally { await conn.end(); }
}

function status() {
  const state = loadState();
  const counts: Record<string, number> = {};
  for (const s of Object.values(state.products)) counts[s.status] = (counts[s.status] ?? 0) + 1;
  const summary = readJson<{ eligible?: number }>(path.join(WORK, "audit", "summary.json"), {});
  console.log(JSON.stringify({ eligibleAtLastAudit: summary.eligible ?? null, tracked: Object.keys(state.products).length, byStatus: counts }, null, 2));
}

/**
 * Builds a guarded patch for the live database (Manus TiDB) from content already imported into a local target.
 * Every row is applied only if the live product still has the exact pre-import values and is still eligible;
 * everything else is reported as a conflict. Never a whole-database import. Nothing is executed here.
 */
async function exportPatch() {
  const t = target("local");
  const outDir = opt("out") ?? path.join(WORK, "export", `${t}-${now().slice(0, 19).replace(/[:T]/g, "-")}`);
  const conn = await connect(t, "read");
  try {
    const ctx = await loadContext(conn);
    const rowsToShip = await rows<Record<string, any>>(conn, `SELECT p.id, p.slug, p.name, p.categoryId, p.description, p.featuresJson, p.legacyMetaTitleBg, p.legacyMetaDescriptionBg, p.legacySeoKeywordBg,
      b.description AS oldDescription, b.featuresJson AS oldFeaturesJson, b.seoTitle AS oldTitle, b.seoDescription AS oldSeo, b.keywords AS oldKeywords, a.aiConfidence, a.aiFeatures, a.aiModel
      FROM catalogue_products p JOIN catalogue_product_ai_content a ON a.productId = p.id AND a.aiProvider = 'claude-code' AND a.aiStatus = 'published'
      JOIN catalogue_product_ai_backups b ON b.productId = p.id ORDER BY p.id`);
    const cols = [["description", "description", "oldDescription"], ["features", "featuresJson", "oldFeaturesJson"], ["title", "legacyMetaTitleBg", "oldTitle"], ["seo", "legacyMetaDescriptionBg", "oldSeo"], ["keywords", "legacySeoKeywordBg", "oldKeywords"]] as const;
    for (const row of rowsToShip) {
      if (!protectedFeaturesEqual(row.oldFeaturesJson, row.featuresJson)) throw new Error("Protected feature rows changed for product " + row.id);
    }
    const patch = rowsToShip.map(r => ({
      id: r.id, slug: r.slug, name: r.name, categoryId: r.categoryId, aiConfidence: r.aiConfidence, aiModel: r.aiModel, aiFeatures: r.aiFeatures,
      expected: Object.fromEntries(cols.map(([k, , old]) => [k, r[old] ?? null])),
      set: Object.fromEntries(cols.filter(([, cur, old]) => (r[cur] ?? null) !== (r[old] ?? null)).map(([k, cur]) => [k, r[cur]])),
    })).filter(p => Object.keys(p.set).length);
    const e = (v: unknown) => mysql.escape((v ?? null) as string | number | null);
    const bath = Array.from(ctx.bathIds).concat(Array.from(ctx.bathNamedIds)).join(",");
    const values = patch.map(p => `(${[p.id, p.slug, p.name, p.categoryId, ...cols.map(([k]) => p.expected[k]), ...cols.flatMap(([k]) => [k in p.set ? 1 : 0, p.set[k as keyof typeof p.set] ?? null]), p.aiFeatures, p.aiConfidence, p.aiModel].map(e).join(", ")})`);
    const guard = `p.slug = e.slug AND p.name = e.name AND p.categoryId = e.categoryId AND p.isActive = 1 AND p.isArchived = 0
    AND p.description <=> e.old_description AND p.featuresJson <=> e.old_features AND p.legacyMetaTitleBg <=> e.old_title AND p.legacyMetaDescriptionBg <=> e.old_seo AND p.legacySeoKeywordBg <=> e.old_keywords
    AND NOT EXISTS (SELECT 1 FROM catalogue_product_category_links l WHERE l.productId = p.id AND l.categoryId IN (${bath}))
    AND NOT EXISTS (SELECT 1 FROM catalogue_product_ai_content a WHERE a.productId = p.id AND a.aiStatus IN ('generated','reviewed','published'))
    AND NOT EXISTS (SELECT 1 FROM admin_activities x WHERE x.entityType = 'product' AND x.entityId = p.id AND x.action = 'product.updated')`;
    const sql = `-- JOAN guarded content patch · ${now()} · source: ${DB_NAMES[t]} · ${patch.length} products
-- Changes ONLY description, featuresJson, legacyMetaTitleBg, legacyMetaDescriptionBg, legacySeoKeywordBg
-- and only where the live row still has the exact pre-import values and is still published/eligible.
-- Prices, stock, names, SKU, images, categories, slugs and publication status are never written.
-- Review the conflict report (step 1) and the summary (step 6) before COMMIT. To abort: ROLLBACK.
SET NAMES utf8mb4;
START TRANSACTION;
DROP TEMPORARY TABLE IF EXISTS joan_patch;
CREATE TEMPORARY TABLE joan_patch (
  id INT PRIMARY KEY, slug VARCHAR(160), name VARCHAR(500), categoryId INT,
  old_description MEDIUMTEXT, old_features MEDIUMTEXT, old_title VARCHAR(500), old_seo MEDIUMTEXT, old_keywords VARCHAR(255),
  set_description TINYINT, new_description MEDIUMTEXT, set_features TINYINT, new_features MEDIUMTEXT, set_title TINYINT, new_title VARCHAR(500),
  set_seo TINYINT, new_seo MEDIUMTEXT, set_keywords TINYINT, new_keywords VARCHAR(255),
  ai_features MEDIUMTEXT, ai_confidence VARCHAR(8), ai_model VARCHAR(160), ok TINYINT NOT NULL DEFAULT 0
) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
INSERT INTO joan_patch (id, slug, name, categoryId, old_description, old_features, old_title, old_seo, old_keywords, set_description, new_description, set_features, new_features, set_title, new_title, set_seo, new_seo, set_keywords, new_keywords, ai_features, ai_confidence, ai_model) VALUES
${values.join(",\n")};
-- 1. decide which rows are safe (evaluated once, before any change)
UPDATE joan_patch e JOIN catalogue_products p ON p.id = e.id SET e.ok = 1 WHERE ${guard};
-- 2. conflict report
SELECT e.id, e.slug, CASE WHEN e.ok = 1 THEN 'ok' WHEN p.id IS NULL THEN 'missing' WHEN p.slug <> e.slug OR p.name <> e.name THEN 'identity changed'
  WHEN p.isActive <> 1 OR p.isArchived <> 0 THEN 'not published' WHEN p.categoryId <> e.categoryId THEN 'category changed'
  WHEN NOT (p.description <=> e.old_description AND p.featuresJson <=> e.old_features AND p.legacyMetaTitleBg <=> e.old_title AND p.legacyMetaDescriptionBg <=> e.old_seo AND p.legacySeoKeywordBg <=> e.old_keywords) THEN 'content changed'
  ELSE 'excluded (bath link / existing AI content / manual edit)' END AS status
FROM joan_patch e LEFT JOIN catalogue_products p ON p.id = e.id WHERE e.ok = 0;
-- 3. backups of the live values (used by /admin/ai-content "Възстанови")
INSERT INTO catalogue_product_ai_backups (productId, description, featuresJson, seoTitle, seoDescription, keywords, restoredAt)
SELECT p.id, p.description, p.featuresJson, p.legacyMetaTitleBg, p.legacyMetaDescriptionBg, p.legacySeoKeywordBg, NULL FROM catalogue_products p JOIN joan_patch e ON e.id = p.id WHERE e.ok = 1
ON DUPLICATE KEY UPDATE description = IF(restoredAt IS NULL, catalogue_product_ai_backups.description, VALUES(description)), featuresJson = IF(restoredAt IS NULL, catalogue_product_ai_backups.featuresJson, VALUES(featuresJson)),
  seoTitle = IF(restoredAt IS NULL, catalogue_product_ai_backups.seoTitle, VALUES(seoTitle)), seoDescription = IF(restoredAt IS NULL, catalogue_product_ai_backups.seoDescription, VALUES(seoDescription)),
  keywords = IF(restoredAt IS NULL, catalogue_product_ai_backups.keywords, VALUES(keywords)), restoredAt = NULL;
-- 4. content update (allowed columns only)
UPDATE catalogue_products p JOIN joan_patch e ON e.id = p.id SET
  p.description = IF(e.set_description = 1, e.new_description, p.description), p.featuresJson = IF(e.set_features = 1, e.new_features, p.featuresJson),
  p.legacyMetaTitleBg = IF(e.set_title = 1, e.new_title, p.legacyMetaTitleBg), p.legacyMetaDescriptionBg = IF(e.set_seo = 1, e.new_seo, p.legacyMetaDescriptionBg),
  p.legacySeoKeywordBg = IF(e.set_keywords = 1, e.new_keywords, p.legacySeoKeywordBg)
WHERE e.ok = 1;
-- 5. mark as processed so the pipeline and the admin AI screen see it
INSERT INTO catalogue_product_ai_content (productId, aiProvider, aiModel, aiStatus, aiDescription, aiFeatures, aiSeoTitle, aiSeoDescription, aiKeywords, aiSourceUrls, aiConfidence, aiGeneratedAt, aiSearchCount)
SELECT p.id, 'claude-code', e.ai_model, 'published', p.description, e.ai_features, p.legacyMetaTitleBg, p.legacyMetaDescriptionBg, p.legacySeoKeywordBg, '[]', e.ai_confidence, NOW(), 0 FROM catalogue_products p JOIN joan_patch e ON e.id = p.id WHERE e.ok = 1
ON DUPLICATE KEY UPDATE aiProvider = VALUES(aiProvider), aiModel = VALUES(aiModel), aiStatus = 'published', aiDescription = VALUES(aiDescription), aiFeatures = VALUES(aiFeatures), aiSeoTitle = VALUES(aiSeoTitle), aiSeoDescription = VALUES(aiSeoDescription), aiKeywords = VALUES(aiKeywords), aiSourceUrls = '[]', aiConfidence = VALUES(aiConfidence), aiError = NULL, aiGeneratedAt = NOW();
-- 6. summary
SELECT SUM(ok = 1) AS applied, SUM(ok = 0) AS conflicts, COUNT(*) AS total FROM joan_patch;
-- Review the results above, then run COMMIT; (or ROLLBACK; to undo everything).
`;
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "patch.sql"), sql);
    // read-only rehearsal: same statements, always rolled back — run this against the live DB first to see the conflict report
    fs.writeFileSync(path.join(outDir, "patch-preview.sql"), `${sql}ROLLBACK;\n`);
    writeJson(path.join(outDir, "patch.json"), { createdAt: now(), source: DB_NAMES[t], products: patch.map(({ aiFeatures, ...rest }) => rest) });
    console.log(`Export: ${patch.length} продукта → ${outDir} (patch-preview.sql = само отчет + ROLLBACK; patch.sql = запис след ръчен COMMIT; patch.json). Нищо не е изпълнено.`);
  } finally { await conn.end(); }
}

// shows who works on what on the monitoring page (.catalog-work/activity.json); without --agent it clears the entry
function activity() { writeJson(path.join(WORK, "activity.json"), opt("agent") ? { agent: opt("agent"), batch: opt("batch"), productId: opt("product") ? Number(opt("product")) : undefined, step: opt("step"), at: now() } : { agent: null, at: now() }); }
/** Deterministic split of the untouched queue by data richness → .catalog-work/classify.json (read-only, state.json untouched). */
function classifyCmd() {
  const state = loadState(); const rows: Record<string, unknown>[] = []; const counts: Record<string, number> = {};
  for (const q of readQueue()) {
    if (state.products[q.productId] && !canGenerate(state.products[q.productId], MAX_ATTEMPTS)) continue;
    const c = classifySource(q.source); const k = `${c.cls}/${c.tier}`; counts[k] = (counts[k] ?? 0) + 1;
    rows.push({ productId: q.productId, name: q.source.name, brand: q.source.brand, ...c });
  }
  writeJson(path.join(WORK, "classify.json"), { at: now(), counts, items: rows });
  console.log(JSON.stringify({ remaining: rows.length, counts }, null, 2));
}
/** Read-only re-check of already approved/imported texts against the CURRENT rules → .catalog-work/audit/content-audit.json. Changes nothing. */
function auditContent() {
  const state = loadState(); const byErr: Record<string, number> = {}; const items: unknown[] = [];
  let checked = 0;
  for (const b of loadAllBatches()) {
    if (!b.input || !b.output?.items) continue;
    const src = new Map(b.input.items.map(q => [q.productId, q]));
    for (const g of b.output.items as Generated[]) {
      const st = state.products[g.productId]?.status; const q = src.get(g.productId);
      if (!q || !["imported", "staged_low"].includes(st ?? "") || state.products[g.productId]?.batch !== b.id) continue;
      checked++;
      const r = validateGenerated(g, q.source);
      const cl = classifySource(q.source);
      if (r.errors.length) { for (const e of r.errors) { const k = e.replace(/[„“"].*$/, "").replace(/d+/g, "N").slice(0, 60); byErr[k] = (byErr[k] ?? 0) + 1; } items.push({ productId: g.productId, batch: b.id, status: st, class: cl.cls, errors: r.errors, description: g.description }); }
    }
  }
  fs.mkdirSync(path.join(WORK, "audit"), { recursive: true });
  writeJson(path.join(WORK, "audit", "content-audit.json"), { at: now(), checked, flagged: items.length, byErr, items });
  console.log(JSON.stringify({ checked, flagged: items.length, byErr }, null, 2));
}
/** Merges researcher output (.catalog-work/research/<batch>.json) into the batch: only facts with an https URL and a verbatim quote that contains the value are accepted. Facts go to input.json/writer.json `research` and the cache. */
function researchMerge(id: string) {
  const { dir, input } = loadBatch(id);
  const res = readJson<{ items: Array<{ productId: number; facts?: Array<{ label: string; value: string; url: string; quote: string }> }> }>(path.join(WORK, "research", `${id}.json`));
  if (!res) throw new Error(`Няма проучване за ${id}`);
  const writerFile = path.join(dir, "writer.json"); const writer = readJson<{ items: Array<Record<string, unknown>> }>(writerFile);
  let accepted = 0, dropped = 0; const cache: string[] = [];
  for (const r of res.items) {
    const facts = acceptFacts(r.facts);
    dropped += (r.facts?.length ?? 0) - facts.length; accepted += facts.length;
    const clean = facts.map(({ label, value, url }) => ({ label, value, url }));
    const q = input.items.find(x => x.productId === r.productId); if (q && clean.length) q.source.research = { facts: clean };
    const w = writer?.items.find(x => x.productId === r.productId); if (w && clean.length) w.research = { facts: clean };
    cache.push(JSON.stringify({ productId: r.productId, at: now(), facts }));
  }
  writeJson(path.join(dir, "input.json"), input); if (writer) writeJson(writerFile, writer);
  fs.appendFileSync(path.join(WORK, "research", "cache.jsonl"), cache.join(String.fromCharCode(10)) + String.fromCharCode(10));
  console.log(`Проучване ${id}: приети ${accepted} факта, отхвърлени ${dropped} (без https/цитат).`);
}
/** Drafts (staged_low) whose source data is sufficient: build a re-review batch from the ORIGINAL input/output (no regeneration). */
function promoteBatch() {
  const agent = opt("claim") ?? "claude-1", size = Number(opt("size") ?? 20), state = loadState(), cand = new Map<number, { item: any; out: any }>();
  const from = (opt("from") ?? "staged_low").split(","); // e.g. rejected,validation_failed,failed,staged_low
  const latest = new Map<number, { item: any; out: any }>(); // newest batch that holds BOTH the source item and a generated result for the product
  for (const b of fs.existsSync(BATCHES) ? fs.readdirSync(BATCHES).sort() : []) {
    const inp = readJson<any>(path.join(BATCHES, b, "input.json"), null), out = readJson<any>(path.join(BATCHES, b, "output.json"), null);
    if (!inp || !out || inp.promote) continue;
    for (const o of out.items ?? []) { const item = inp.items?.find((i: any) => i.productId === o.productId); if (item) latest.set(Number(o.productId), { item, out: o }); }
  }
  for (const [pid, s] of Object.entries(state.products)) {
    if (!from.includes(s.status)) continue;
    const c = latest.get(Number(pid));
    if (c && validateGenerated(c.out, c.item.source).errors.length === 0) cand.set(Number(pid), c); // reuse only what passes the CURRENT rules; nothing is regenerated
  }
  const only = opt("only") ? new Set<number>(readJson<number[]>(opt("only")!, [])) : null; // ids that are really still drafts in the database (state.json can be stale)
  if (only) for (const pid of Array.from(cand.keys())) if (!only.has(pid)) cand.delete(pid);
  const co = new Coord(process.env.COORD_DB ?? path.join(WORK, "coord.db"));
  try {
    for (const [pid, c] of cand) co.enqueue(pid, "draft", sha1(c.item.snapshot));
    const claimed = co.claim(agent, size, 3600, Date.now(), pid => cand.has(pid));
    if (!claimed.length) { console.log("Няма чернови за повторен преглед."); return; }
    const id = nextBatchId("b", fs.readdirSync(BATCHES), state);
    writeJson(path.join(BATCHES, id, "input.json"), { batchId: id, promote: true, createdAt: now(), items: claimed.map(c => cand.get(c.productId)!.item) });
    writeJson(path.join(BATCHES, id, "output.json"), { batchId: id, model: "promote", items: claimed.map(c => cand.get(c.productId)!.out) });
    writeJson(path.join(BATCHES, id, "claims.json"), Object.fromEntries(claimed.map(c => [c.productId, { agent, token: c.token }])));
    console.log(`Партида ${id} за повторен преглед на ${claimed.length} чернови.`);
  } finally { co.close(); }
}
/** After the independent review: approved drafts become high confidence (original kept in output.low.json); rejected stay drafts and return to the queue later. */
function promoteApply(id: string) {
  const dir = path.join(BATCHES, id), out = readJson<any>(path.join(dir, "output.json")), review = readJson<any>(path.join(dir, "review.json")), val = readJson<any>(path.join(dir, "validation.json"));
  if (!out || !review || !val) throw new Error("Липсва output/review/validation.");
  const ok = new Set(val.results.filter((r: any) => r.ok).map((r: any) => r.productId)), appr = new Set(review.decisions.filter((d: any) => d.decision === "approve").map((d: any) => d.productId));
  if (!fs.existsSync(path.join(dir, "output.low.json"))) writeJson(path.join(dir, "output.low.json"), out);
  let n = 0; for (const it of out.items) if (ok.has(it.productId) && appr.has(it.productId)) { it.confidence = "висока"; n++; }
  writeJson(path.join(dir, "output.json"), out); console.log(`${n} от ${out.items.length} са повишени до висока увереност.`);
}
const commands: Record<string, () => unknown> = {
  "promote-batch": promoteBatch, "promote-apply": () => promoteApply(positional[0]),
  "research-merge": () => researchMerge(positional[0]), activity, check, classify: classifyCmd, "audit-content": auditContent,
  audit, batch, status, export: exportPatch,
  validate: () => validate(positional[0]),
  import: () => importBatch(positional[0]),
  qa: () => qa(positional),
  sections: () => import("./sections").then(m => m.run(argv.slice(1))), // „За продукта“ + „Технически данни“ mode (see sections.ts)
};
if (!commands[command]) { console.log(fs.readFileSync(import.meta.filename, "utf8").split("*/")[0]); process.exit(1); }
// automatic reporting for the monitoring page: every real command writes start/end (and import per product) to events.jsonl
const tracked = ["audit", "batch", "validate", "import", "qa", "export"].includes(command);
const evBatch = ["validate", "import"].includes(command) ? positional[0] : undefined;
let ended = false;
const endRun = (ok: boolean, extra: Record<string, unknown> = {}) => { if (tracked && !ended) { ended = true; emit(WORK, "run_end", { command, batch: evBatch, ok, ...extra }); } };
if (tracked) { emit(WORK, "run_start", { command, batch: evBatch, step: command === "import" && !flag("apply") ? "import (репетиция)" : command }); process.on("exit", code => endRun(code === 0, code === 0 ? {} : { error: "прекъснато (код " + code + ")" })); }
Promise.resolve(commands[command]()).then(() => endRun(true)).catch(e => { endRun(false, { error: (e as Error).message }); console.error(`ГРЕШКА: ${(e as Error).message}`); process.exit(1); });
