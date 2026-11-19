/**
 * JOAN catalogue content pipeline. Run: corepack pnpm catalog <command> [options]
 *   audit   [--target local|dryrun]                    read-only audit → .catalog-work/audit/*
 *   batch   [--size 20] [--count N] [--sample N] [--ids 1,2] [--writers 3]   create writer batches from the queue
 *   validate <batchId>                                  programmatic checks of output.json → validation.json
 *   import  <batchId> [--target dryrun|local] [--apply] [--backup <file.sql>]  single writer; default = rollback dry-run
 *   qa      [batchId...] [--target dryrun|local] [--http http://localhost:3000]  read-only post-import checks
 *   status                                              progress summary
 * Generation and semantic review are done by Claude Code subagents (see .claude/agents/joan-*.md).
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { bathCategoryIds, bathNamedOutsideTree, categoryParentId, classifyProduct, duplicateTexts, fieldProblems, parseFeatures, validateGenerated, type CategoryRow, type ContentField, type Generated, type ProductRow, type SourceProduct } from "./rules";

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = path.join(ROOT, ".catalog-work");
const BATCHES = path.join(WORK, "batches");
const STATE_FILE = path.join(WORK, "state.json");
const MAX_ATTEMPTS = 3;
const PROTECTED = ["name", "sku", "slug", "legacyPublicSlug", "brand", "categoryId", "priceEur", "oldPriceEur", "discountLabel", "availability", "stockQuantity", "imageUrl", "galleryJson", "imageAlt", "colorName", "colorRgb", "isActive", "isArchived", "legacyMetaRobots", "legacyCanonicalUrl", "legacyProductId"] as const;
const DB_NAMES = { local: "joan_local", dryrun: "joan_dryrun" } as const;
type Target = keyof typeof DB_NAMES;

// ---------- args / io ----------
const argv = process.argv.slice(2);
const command = argv[0];
const VALUE_OPTS = new Set(["--target", "--size", "--count", "--sample", "--ids", "--writers", "--backup", "--http"]);
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !VALUE_OPTS.has(all[i - 1]));
const opt = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (name: string) => argv.includes(`--${name}`);
const readJson = <T>(file: string, fallback?: T): T => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : (fallback as T);
const writeJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2)); fs.renameSync(`${file}.tmp`, file); };
const now = () => new Date().toISOString();

type ProductState = { status: "batched" | "generated" | "validation_failed" | "approved" | "rejected" | "imported" | "staged_low" | "skipped" | "failed"; batch: string; attempts: number; note?: string; at: string };
type State = { products: Record<string, ProductState> };
const loadState = (): State => readJson(STATE_FILE, { products: {} });
const setStatus = (state: State, id: number, patch: Partial<ProductState>) => {
  const prev = state.products[id] ?? { status: "batched", batch: "", attempts: 0, at: now() };
  state.products[id] = { ...prev, ...patch, at: now() };
};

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
  // record reviewer rejections so they are retried (with reasons) and approvals are not re-generated
  for (const d of fs.existsSync(BATCHES) ? fs.readdirSync(BATCHES) : []) {
    const review = readJson<{ decisions?: Array<{ productId: number; decision: string; reasons?: string[] }> }>(path.join(BATCHES, d, "review.json"), {});
    for (const dec of review.decisions ?? []) {
      const s = state.products[dec.productId];
      if (s?.batch !== d || !["generated", "rejected", "validation_failed"].includes(s.status)) continue;
      if (dec.decision === "approve") { if (s.status === "generated") setStatus(state, dec.productId, { status: "approved" }); continue; }
      const reasons = (dec.reasons ?? []).filter(r => !s.note?.includes(r));
      if (reasons.length || s.status === "generated") setStatus(state, dec.productId, { status: s.status === "validation_failed" ? "validation_failed" : "rejected", note: [s.note, ...reasons].filter(Boolean).join("; ") });
    }
  }
  const ids = opt("ids")?.split(",").map(Number);
  let pool = readQueue().filter(q => {
    const s = state.products[q.productId];
    return !s || ((["rejected", "validation_failed", "failed"].includes(s.status) || (s.status === "skipped" && s.note?.startsWith("конфликт"))) && s.attempts < MAX_ATTEMPTS);
  });
  if (ids) pool = pool.filter(q => ids.includes(q.productId));
  if (sample) { // spread across root categories for representative tests
    const byRoot = new Map<number, QueueItem[]>();
    for (const q of pool) byRoot.set(q.rootCategoryId, [...(byRoot.get(q.rootCategoryId) ?? []), q]);
    const lists = Array.from(byRoot.values()).map(list => list.sort(() => Math.random() - 0.5));
    const picked: QueueItem[] = [];
    for (let i = 0; picked.length < Number(sample) && lists.some(l => l.length); i++) { const l = lists[i % lists.length]; const x = l.shift(); if (x) picked.push(x); }
    pool = picked;
  }
  const existing = fs.existsSync(BATCHES) ? fs.readdirSync(BATCHES).filter(d => /^b\d+$/.test(d)).length : 0;
  const created: string[] = [];
  for (let b = 0; b < count && pool.length; b++) {
    const items = pool.splice(0, size);
    const id = `b${String(existing + b + 1).padStart(4, "0")}`;
    const withHistory = items.map(q => state.products[q.productId]?.note ? { ...q, previousRejection: state.products[q.productId].note } : q);
    writeJson(path.join(BATCHES, id, "input.json"), { batchId: id, writerSlot: (b % writers) + 1, createdAt: now(), items: withHistory });
    for (const q of items) setStatus(state, q.productId, { status: "batched", batch: id, attempts: (state.products[q.productId]?.attempts ?? 0) + 1, note: undefined });
    created.push(`${id} (${items.length} продукта, writer ${(b % writers) + 1})`);
  }
  writeJson(STATE_FILE, state);
  console.log(created.length ? `Създадени партиди:\n${created.join("\n")}` : "Няма нови продукти за партиди.");
}

function loadBatch(id: string) {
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
    for (const d of dupes.filter(x => x.productId === q.productId)) errors.push(`дублиран ${d.field} с продукт ${d.otherProductId}`);
    return { productId: q.productId, ok: errors.length === 0, errors, warnings };
  });
  for (const r of results) setStatus(state, r.productId, { status: r.ok ? "generated" : "validation_failed", note: r.errors.join("; ") || undefined });
  writeJson(path.join(dir, "validation.json"), { batchId: id, at: now(), passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
  writeJson(STATE_FILE, state);
  console.log(`${id}: ${results.filter(r => r.ok).length} минават, ${results.filter(r => !r.ok).length} отхвърлени програмно.`);
  for (const r of results.filter(x => !x.ok)) console.log(`  ✗ ${r.productId}: ${r.errors.join("; ")}`);
}

const IDENTITY = /^(модел|model|вътрешен код|internal code)\s*:/i;

async function importBatch(id: string) {
  const t = target("dryrun");
  const apply = flag("apply");
  if (t === "local" && apply) {
    const backup = opt("backup");
    if (!backup || !fs.existsSync(backup) || fs.statSync(backup).size < 1_000_000 || Date.now() - fs.statSync(backup).mtimeMs > 24 * 3600_000) throw new Error("Запис в joan_local изисква --backup <файл.sql> (mysqldump, >1 MB, от последните 24 ч).");
  }
  const { dir, input } = loadBatch(id);
  const validation = readJson<{ results: Array<{ productId: number; ok: boolean }> }>(path.join(dir, "validation.json"));
  const review = readJson<{ decisions: Array<{ productId: number; decision: "approve" | "reject"; reasons?: string[] }> }>(path.join(dir, "review.json"));
  const output = readJson<{ model?: string; items: Generated[] }>(path.join(dir, "output.json"));
  if (!validation || !review || !output) throw new Error("Липсва validation.json, review.json или output.json — първо validate и преглед от joan-quality-reviewer.");
  const okIds = new Set(validation.results.filter(r => r.ok).map(r => r.productId));
  const approved = new Set(review.decisions.filter(d => d.decision === "approve").map(d => Number(d.productId)));
  const genById = new Map(output.items.map(g => [Number(g.productId), g]));
  const state = loadState();
  const logFile = path.join(dir, "import.json");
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
    for (const q of input.items) {
      const pid = q.productId;
      if (log.results[pid] && ["imported", "staged_low"].includes(log.results[pid].result)) { record(pid, "already-done (checkpoint)"); continue; }
      const gen = genById.get(pid);
      if (!gen || !okIds.has(pid) || !approved.has(pid)) { record(pid, "skipped", !gen ? "няма резултат" : !okIds.has(pid) ? "не мина validate" : "отхвърлен от reviewer"); if (apply) setStatus(state, pid, { status: !okIds.has(pid) ? "validation_failed" : "rejected" }); continue; }
      // never trust validation.json alone: the programmatic gate is re-run right before writing
      const recheck = validateGenerated(gen, q.source).errors;
      if (recheck.length) { record(pid, "skipped", `не мина повторна проверка: ${recheck.join("; ")}`); if (apply) setStatus(state, pid, { status: "validation_failed", note: recheck.join("; ") }); continue; }
      await conn.beginTransaction();
      try {
        const [p] = await rows<ProductRow & Record<string, unknown>>(conn, `SELECT ${PRODUCT_COLUMNS} FROM catalogue_products WHERE id=? FOR UPDATE`, [pid]);
        if (!p) throw new Skip("продуктът не съществува");
        const [aiRow] = await rows<{ aiStatus: string }>(conn, "SELECT aiStatus FROM catalogue_product_ai_content WHERE productId=? FOR UPDATE", [pid]);
        ctx.aiMap.set(pid, aiRow?.aiStatus ?? null as any);
        const c = classify(p, ctx); // re-check publication, category, Баня, processed state right before writing
        if (!c.eligible) throw new Skip(`вече не е допустим: ${c.reason}`);
        const current = snapshotOf(p);
        const drift = Object.keys(q.snapshot).filter(k => q.snapshot[k] !== current[k]);
        if (drift.length) throw new Skip(`конфликт: данните са променени след одита (${drift.join(", ")})`);
        const needs = Object.keys(fieldProblems(p)) as ContentField[];
        const final: Record<ContentField, string> = { description: p.description, features: p.featuresJson, seo_title: p.legacyMetaTitleBg ?? "", seo_description: p.legacyMetaDescriptionBg ?? "", keywords: p.legacySeoKeywordBg ?? "" };
        const written: ContentField[] = [];
        for (const f of needs) if (f !== "features") { final[f] = gen[f].trim(); written.push(f); }
        // features are judged on the page as it will look after the new description (bullet lines in an old description count as specs)
        if (fieldProblems({ ...p, description: final.description, featuresJson: final.features }).features && gen.features.length) {
          final.features = JSON.stringify([...parseFeatures(p.featuresJson).filter(x => IDENTITY.test(x)), ...gen.features]); // keep legacy model/code lines
          written.push("features");
        }
        if (!written.length) throw new Skip("няма поле за запис");
        const confidence = gen.confidence === "висока" ? "high" : "low";
        const aiValues = { aiProvider: "claude-code", aiModel: (output.model ?? "claude-sonnet").slice(0, 160), aiDescription: final.description, aiFeatures: parseFeatures(final.features).join("\n"), aiSeoTitle: final.seo_title, aiSeoDescription: final.seo_description, aiKeywords: final.keywords, aiSourceUrls: "[]", aiConfidence: confidence, aiError: null, aiGeneratedAt: new Date(), aiSearchCount: 0 };
        if (confidence === "low") {
          // Low confidence never goes live automatically: staged as a draft for the existing admin AI review screen.
          await conn.query("INSERT INTO catalogue_product_ai_content SET productId=?, aiStatus='generated', ? ON DUPLICATE KEY UPDATE aiStatus='generated', ?", [pid, aiValues, aiValues]);
          await (apply ? conn.commit() : conn.rollback());
          record(pid, "staged_low", "ниска увереност → чернова в админа", written);
          if (apply) setStatus(state, pid, { status: "staged_low" });
          continue;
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
        const [after] = await rows<Record<string, unknown>>(conn, `SELECT ${PRODUCT_COLUMNS} FROM catalogue_products WHERE id=?`, [pid]);
        const changedProtected = PROTECTED.filter(k => String(after[k] ?? "") !== String(p[k] ?? ""));
        if (changedProtected.length) throw new Error(`защитени полета се промениха: ${changedProtected.join(", ")}`);
        await (apply ? conn.commit() : conn.rollback());
        record(pid, apply ? "imported" : "would-import", undefined, written);
        if (apply) setStatus(state, pid, { status: "imported" });
      } catch (e) {
        await conn.rollback();
        if (e instanceof Skip) { record(pid, "skipped", e.message); if (apply) setStatus(state, pid, { status: "skipped", note: e.message }); }
        else { record(pid, "failed", (e as Error).message); if (apply) setStatus(state, pid, { status: "failed", note: (e as Error).message }); }
      }
      if (apply) { writeJson(logFile, log); writeJson(STATE_FILE, state); } // checkpoint after every product
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('joan-safe-import')");
    await conn.end();
  }
  console.log(`${id} → ${t} ${apply ? "ЗАПИС" : "DRY-RUN (rollback, нищо не е записано)"}: ${JSON.stringify(tally)}`);
}
class Skip extends Error {}

async function qa(ids: string[]) {
  const t = target("dryrun");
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

const commands: Record<string, () => unknown> = {
  audit, batch, status,
  validate: () => validate(positional[0]),
  import: () => importBatch(positional[0]),
  qa: () => qa(positional),
};
if (!commands[command]) { console.log(fs.readFileSync(import.meta.filename, "utf8").split("*/")[0]); process.exit(1); }
Promise.resolve(commands[command]()).catch(e => { console.error(`ГРЕШКА: ${(e as Error).message}`); process.exit(1); });
