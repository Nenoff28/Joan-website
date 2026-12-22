/**
 * Sections mode: „За продукта“ (description) + „Технически данни“ (featuresJson). Run: corepack pnpm catalog sections <cmd>
 *   audit                                            read-only classification of every published product (Bath reported separately) → sections/audit.json
 *   batch (--ids 1,2 | --classes RESTRUCTURE,PARTIAL --size 20 [--count N]) [--research <dir>] [--include-bath] [--allow-ready 1,2] [--from-backup]  (--allow-ready: only these listed READY products, for confirmed factual fixes; --from-backup: with --ids only, the product's own original text from catalogue_product_ai_backups becomes a traceable source)   → sections/sNNNN/{input,writer}.json
 *   validate <id>                                    programmatic gate → validation.json + review-packet.json (with contentHash per item)
 *   import <id> [--apply --backup dump.sql]          single writer; default = dry-run (rollback) → import.dryrun.json / import.json + backup.json
 *   rollback <id> [--apply]                          restores the exact backed-up values where they are still the ones we wrote
 *   report <id>                                      before/after report.md for people
 * Writes only description + featuresJson (+ aiDescription/aiFeatures). Everything else is checked unchanged after every UPDATE.
 * SECTIONS_DB (joan_local | joan_dryrun) and SECTIONS_WORK are for isolated tests only.
 */
import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { acceptFacts } from "./classify";
import { emit } from "./events";
import { parseResult, usableFacts, type VisualResult } from "./visual";
import { bathCategoryIds, bathNamedOutsideTree, brandKey, catalogueBrands, categoryParentId, classifySections, dimensionKeys, identifiers, identityConflict, pagePresentation, parseFeatures, sizeConflict, validateSections, type CategoryRow, type SectionsClass, type SectionsOutput, type SourceProduct } from "./rules";
import { isLegacyOption, protectedFeatureRows } from "../../shared/catalogueProtectedFeatures";

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = path.join(ROOT, ".catalog-work");
const DIR = process.env.SECTIONS_WORK || path.join(WORK, "sections");
const DB = process.env.SECTIONS_DB || "joan_local";
if (!["joan_local", "joan_dryrun"].includes(DB)) throw new Error(`SECTIONS_DB трябва да е joan_local или joan_dryrun`);
const EDITABLE = new Set(["description", "featuresJson", "updatedAt"]);
const IDENTITY = /^(модел|model|вътрешен код|internal code|категория|category)\s*:/i;
const now = () => new Date().toISOString();
const readJson = <T>(f: string, d?: T): T => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d === undefined) throw new Error(`Не мога да прочета ${f}`); return d; } };
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = `${f}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  for (let i = 0; ; i++) { // Windows: rename fails with EPERM/EBUSY while another process (dashboard) reads the file
    try { fs.renameSync(tmp, f); return; } catch (e: any) { if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  }
};
const sha1 = (v: unknown) => crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex");
/** What the reviewer approves: exactly this content. Any change after approval needs a new review. */
export const contentHash = (g: Pick<SectionsOutput, "description" | "features" | "dropped">) => sha1({ d: String(g.description ?? "").trim(), f: (g.features ?? []).map(x => String(x).trim()), x: g.dropped ?? [] });
const stripHtml = (v: string) => v.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
const isId = (s: string) => /^s\d{4,}$/.test(s);
const batches = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(isId).sort() : []);

type Row = Record<string, any> & { id: number; name: string; sku: string | null; brand: string | null; categoryId: number; description: string; featuresJson: string };

async function connect(mode: "read" | "write") {
  const raw = mode === "read" ? process.env.CATALOG_READONLY_DATABASE_URL : process.env.DATABASE_URL;
  if (!raw) throw new Error(mode === "read" ? "Липсва CATALOG_READONLY_DATABASE_URL" : "Липсва DATABASE_URL");
  const url = new URL(raw);
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new Error(`Отказ: базата ${url.hostname} не е локална.`);
  url.pathname = `/${DB}`;
  const conn = await mysql.createConnection({ uri: url.toString(), charset: "utf8mb4", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  if (mode === "read") await conn.query("SET SESSION TRANSACTION READ ONLY");
  return conn;
}
type Conn = Awaited<ReturnType<typeof connect>>;
const q = async <T = Row>(conn: Conn, sql: string, params: unknown[] = []) => (await conn.query(sql, params))[0] as T[];

async function loadCategories(conn: Conn) {
  const categories = await q<CategoryRow>(conn, "SELECT id,name,slug,parentId,legacyCategoryId,legacyParentCategoryId,isActive,isArchived FROM catalogue_categories");
  const bath = bathCategoryIds(categories);
  for (const c of bathNamedOutsideTree(categories, bath)) bath.add(c.id);
  const links = new Map<number, number[]>();
  for (const l of await q<{ productId: number; categoryId: number }>(conn, "SELECT productId, categoryId FROM catalogue_product_category_links")) links.set(l.productId, [...(links.get(l.productId) ?? []), l.categoryId]);
  const byId = new Map(categories.map(c => [c.id, c]));
  const pathOf = (id: number) => { const names: string[] = []; for (let cur: number | null = id, g = 0; cur != null && g < 10; g++) { const r = byId.get(cur); if (!r) break; names.unshift(r.name); cur = categoryParentId(r, categories); } return names.filter((n, i) => n !== names[i - 1]).join(" › "); };
  const published = (p: Row) => { const c = byId.get(p.categoryId); return !!p.isActive && !p.isArchived && !!c?.isActive && !c.isArchived; };
  const inBath = (p: Row, linkIds = links.get(p.id) ?? []) => [p.categoryId, ...linkIds].some(id => bath.has(id));
  const brands = (await q<{ n: string }>(conn, "SELECT DISTINCT brand n FROM catalogue_products WHERE brand IS NOT NULL AND brand<>'' UNION SELECT name FROM catalogue_manufacturers")).map(r => String(r.n));
  return { pathOf, published, inBath, links, brands };
}

/** Features the writer may change: everything except protected legacy option rows and identity rows (Модел/код/категория). */
const editableFeatures = (featuresJson: string) => parseFeatures(featuresJson).filter(f => !isLegacyOption(f) && !IDENTITY.test(f));
function keptRows(featuresJson: string): unknown[] {
  const raw: unknown[] = (() => { try { const v = JSON.parse(featuresJson || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } })();
  return raw.filter(r => typeof r !== "string" || isLegacyOption(r) || IDENTITY.test(r.trim())); // same rule as protectedFeatureRows + identity rows
}
export const mergedFeatures = (oldJson: string, features: string[]) => JSON.stringify([...keptRows(oldJson), ...features]);

type SectionSource = SourceProduct & { evidence?: VisualResult };
const sourceOf = (p: Row, category: string): SectionSource => ({ productId: p.id, name: p.name, brand: p.brand, sku: p.sku, category, description: stripHtml(p.description ?? ""), features: editableFeatures(p.featuresJson) });

/** Per product, the latest import outcome over all batches (apply mode only). */
function outcomes() {
  const out = new Map<number, { result: string; batch: string; rowHash?: string }>();
  for (const d of batches()) for (const [pid, r] of Object.entries(readJson<{ results: Record<string, any> }>(path.join(DIR, d, "import.json"), { results: {} }).results)) out.set(+pid, { ...r, batch: d });
  return out;
}

// ---------- commands ----------
async function audit() {
  const conn = await connect("read");
  try {
    const ctx = await loadCategories(conn);
    const rows = await q(conn, "SELECT p.id,p.name,p.sku,p.brand,p.categoryId,p.description,p.featuresJson,p.isActive,p.isArchived,a.aiStatus,a.aiProvider FROM catalogue_products p LEFT JOIN catalogue_product_ai_content a ON a.productId=p.id ORDER BY p.id");
    const part = () => ({ total: 0, counts: {} as Record<string, number>, byProvider: {} as Record<string, Record<string, number>>, withLegacyOptions: 0 });
    const main = part(), bath = part(), items: unknown[] = [];
    let published = 0;
    for (const p of rows) {
      if (!ctx.published(p)) continue;
      published++;
      const isBath = ctx.inBath(p), s = isBath ? bath : main;
      const c = classifySections(p, ctx);
      const prov = p.aiProvider ?? "без AI";
      s.total++; s.counts[c.cls] = (s.counts[c.cls] ?? 0) + 1; (s.byProvider[prov] ??= {})[c.cls] = (s.byProvider[prov][c.cls] ?? 0) + 1;
      if (c.legacyOptions) s.withLegacyOptions++;
      items.push({ productId: p.id, name: p.name, cls: c.cls, reasons: c.reasons, legacyOptions: c.legacyOptions, provider: prov, bath: isBath, category: ctx.pathOf(p.categoryId) });
    }
    const summary = { at: now(), db: DB, published, catalogue: main, bath };
    writeJson(path.join(DIR, "audit.json"), { ...summary, items });
    console.log(JSON.stringify(summary, null, 1));
  } finally { await conn.end(); }
}

function nextId() { return `s${String(Math.max(0, ...batches().map(d => Number(d.slice(1)))) + 1).padStart(4, "0")}`; }

/** Latest reviewer/program rejection per product across earlier batches: the retry writer must fix exactly that. */
function previousRejections() {
  const out = new Map<number, string>();
  for (const d of batches()) {
    for (const r of readJson<{ results: Array<{ productId: number; errors: string[] }> }>(path.join(DIR, d, "validation.json"), { results: [] }).results) if (r.errors.length) out.set(r.productId, r.errors.join("; ").slice(0, 700));
    for (const x of readJson<{ decisions: Array<{ productId: number; decision: string; reason?: string }> }>(path.join(DIR, d, "review.json"), { decisions: [] }).decisions) if (x.decision !== "approve") out.set(Number(x.productId), String(x.reason ?? "").slice(0, 700));
  }
  return out;
}

async function batch(args: string[]) {
  const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const includeBath = args.includes("--include-bath");
  const explicit = opt("ids")?.split(",").map(Number);
  const fromBackup = args.includes("--from-backup") && !!explicit;
  const allowReady = new Set((opt("allow-ready") ?? "").split(",").filter(Boolean).map(Number)); // narrow exception to READY protection: explicit IDs only
  // not again: imported; accepted-unchanged (unless the product changed since); open batches; 2 failed attempts (→ manual review). Rolled back → back in the queue.
  const last = outcomes(), open = new Set<number>(), attempts = new Map<number, number>();
  for (const d of batches()) {
    const applied = fs.existsSync(path.join(DIR, d, "import.json"));
    for (const it of readJson<{ items: Array<{ productId: number }> }>(path.join(DIR, d, "input.json"), { items: [] }).items) {
      if (!applied) open.add(it.productId);
      else if (last.get(it.productId)?.result !== "rolled-back") attempts.set(it.productId, (attempts.get(it.productId) ?? 0) + 1);
    }
  }
  let ids: number[];
  if (explicit) ids = explicit;
  else {
    const classes = (opt("classes") ?? "RESTRUCTURE").split(",");
    ids = readJson<{ items: Array<{ productId: number; cls: SectionsClass; bath: boolean }> }>(path.join(DIR, "audit.json")).items
      .filter(i => classes.includes(i.cls) && (includeBath || !i.bath) && !open.has(i.productId) && (attempts.get(i.productId) ?? 0) < 3 && !["imported", "pending"].includes(last.get(i.productId)?.result ?? "")).map(i => i.productId);
  }
  const size = Number(opt("size") ?? 20), count = Number(opt("count") ?? 1);
  const researchDir = opt("research");
  const researchFacts = (source: SectionSource, review: boolean) => {
    const f = researchDir && path.join(researchDir, `${source.productId}.json`);
    if (!f || !fs.existsSync(f)) return [];
    try {
      const result = parseResult(fs.readFileSync(f, "utf8"));
      if (result.productId !== source.productId) return [];
      const facts = acceptFacts(usableFacts(result));
      if (review && facts.length) source.evidence = result; // retain exact matches and quotes for the importer
      return facts;
    } catch { return []; }
  };
  const why = previousRejections();
  const conn = await connect("read");
  try {
    const ctx = await loadCategories(conn);
    for (let b = 0; b < count && ids.length; b++) {
      const chunk = ids.splice(0, size);
      const rows = await q(conn, `SELECT p.*, a.aiProvider AS _aiProvider FROM catalogue_products p LEFT JOIN catalogue_product_ai_content a ON a.productId=p.id WHERE p.id IN (${chunk.map(Number).join(",")})`);
      const items = [];
      for (const id of chunk) {
        const r = rows.find(x => Number(x.id) === id);
        if (!r) { console.log(`  ${id}: няма такъв продукт`); continue; }
        const { _aiProvider, ...p } = r;
        if (!ctx.published(p) || (ctx.inBath(p) && !includeBath)) { console.log(`  ${id}: не е публикуван или е в Баня — пропуснат`); continue; }
        const prev = last.get(id);
        if (!explicit && prev?.result === "accepted-unchanged" && prev.rowHash === sha1(p)) continue; // persistent: nothing changed since it was accepted
        const c = classifySections(p, ctx);
        if (c.cls === "READY" && !allowReady.has(id)) { console.log(`  ${id}: READY — пропуснат`); continue; }
        const source = sourceOf(p as Row, ctx.pathOf(p.categoryId));
        const facts = researchFacts(source, c.cls === "REVIEW").map(({ label, value, url }) => ({ label, value, url }));
        if (fromBackup) { // the store's own original text for THIS product id (kept by the importer before the first AI write)
          const [b] = await q<{ description: string | null }>(conn, "SELECT description FROM catalogue_product_ai_backups WHERE productId=?", [id]);
          const orig = String(b?.description ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (orig) facts.push({ label: "Оригинален текст на артикула", value: orig.slice(0, 2000), url: `joan_local:catalogue_product_ai_backups/productId=${id}` });
        }
        if (facts.length) source.research = { facts };
        items.push({ productId: id, cls: c.cls, reasons: c.reasons, provider: _aiProvider ?? "без AI", legacyOptions: c.legacyOptions, bath: ctx.inBath(p), snapshot: sha1(p), source, page: pagePresentation(p), ...(c.cls === "READY" ? { allowReady: true } : {}), ...(why.has(id) ? { previousRejection: why.get(id) } : {}) });
      }
      if (!items.length) continue;
      const id = nextId();
      writeJson(path.join(DIR, id, "input.json"), { batchId: id, createdAt: now(), db: DB, brands: ctx.brands, items });
      writeJson(path.join(DIR, id, "writer.json"), { batchId: id, mode: "sections", items: items.map(i => ({ productId: i.productId, cls: i.cls, problem: i.reasons.join("; "), name: i.source.name, ...(i.source.brand ? { brand: i.source.brand } : {}), category: i.source.category, description: i.source.description.slice(0, 3000), features: i.source.features, ...(i.source.research ? { research: i.source.research } : {}), ...(i.previousRejection ? { previousRejection: i.previousRejection } : {}) })) });
      console.log(`Създадена ${id}: ${items.length} продукта (${Object.entries(items.reduce<Record<string, number>>((a, i) => ({ ...a, [i.cls]: (a[i.cls] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ")})`);
    }
  } finally { await conn.end(); }
}

type Item = { productId: number; cls: SectionsClass; reasons: string[]; provider: string; bath?: boolean; allowReady?: boolean; snapshot: string; source: SectionSource; page: { prose: string; specs: Array<{ label: string; value: string }> } };
type Input = { batchId: string; brands?: string[]; items: Item[] };
function load(id: string) {
  if (!isId(id)) throw new Error(`Невалиден ID: ${id}`);
  const dir = path.join(DIR, id);
  return { dir, input: readJson<Input>(path.join(dir, "input.json")), output: readJson<{ items: SectionsOutput[] }>(path.join(dir, "output.json"), { items: [] }) };
}

function validate(id: string) {
  const { dir, input, output } = load(id);
  const ctx = { brands: input.brands ?? [] };
  const gen = new Map(output.items.map(g => [Number(g.productId), g]));
  const results = input.items.map(it => {
    const g = gen.get(it.productId);
    if (!g) return { productId: it.productId, ok: false, errors: ["няма резултат (писачът го е пропуснал)"], warnings: [] as string[] };
    const r = programCheck(g, it.source, it, ctx);
    return { productId: it.productId, ok: !r.errors.length, contentHash: contentHash(g), ...r };
  });
  writeJson(path.join(dir, "validation.json"), { batchId: id, at: now(), passed: results.filter(r => r.ok).length, results });
  writeJson(path.join(dir, "review-packet.json"), { batchId: id, mode: "sections", note: "Копирай contentHash на всеки продукт в решението си (review.json). Одобрение без съвпадащ хеш не се записва.", items: input.items.map(it => { const r = results.find(x => x.productId === it.productId)!; const g = gen.get(it.productId); return { productId: it.productId, contentHash: (r as any).contentHash ?? null, cls: it.cls, problem: it.reasons.join("; "), source: { name: it.source.name, brand: it.source.brand, description: it.source.description, features: it.source.features, research: it.source.research }, after: g ? { description: g.description, features: g.features, dropped: g.dropped ?? [], confidence: g.confidence } : null, programErrors: r.errors, warnings: r.warnings }; }) });
  console.log(`${id}: ${results.filter(r => r.ok).length} минават, ${results.filter(r => !r.ok).length} отхвърлени програмно.`);
  for (const r of results.filter(x => !x.ok)) console.log(`  ✗ ${r.productId}: ${r.errors.join("; ")}`);
}

const brandField = /^(марка|производител|brand|manufacturer)$/i;
const sizeField = /^(размери?|габаритни размери|dimensions?|size)$/i;
const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Require the page to attribute the value to the product field. Compatibility
// and package dimensions may contain exactly the same words and numbers.
function confirmsField(quote: string, field: RegExp, value: string) {
  const label = field.source.slice(1, -1);
  return new RegExp(`(?:^|[|;,\\n])\\s*${label}[\\s:–=-]+${literal(value.trim())}(?![\\p{L}\\d_/-])`, "iu").test(quote);
}

// A filename, a product id or a disputed code in old prose cannot establish identity.
// Each cited page must independently show a code from the SKU or protected name.
function reviewFacts(src: SectionSource) {
  const r = src.evidence;
  if (!r || r.productId !== src.productId || r.name !== src.name || !["high", "medium"].includes(r.confidence)) return [];
  const codes = [r.identity?.catalogNo, r.identity?.barcode, r.identity?.model].filter((code): code is string =>
    !!code && (code === src.sku || identifiers(src.name).some(i => i.kind === "CODE" && i.id === code.toUpperCase().replace("-", ""))))
    .map(code => new RegExp(`(?<![\\p{L}\\d_/-])${literal(code)}(?![\\p{L}\\d_/-])`, "iu"));
  return acceptFacts(usableFacts(r)).filter(f => {
    const match = r.matches.find(m => m.verdict === "exact" && m.url === f.url);
    return match && codes.some(code => [f.quote, ...match.evidence].some(text => code.test(text))) &&
      src.research?.facts.some(x => x.url === f.url && x.label === f.label && x.value === f.value);
  });
}

function reviewResolved(g: SectionsOutput, src: SectionSource) {
  const facts = reviewFacts(src);
  if (!facts.length || g.productId !== src.productId) return false;
  const brand = identityConflict(src.name, src.brand, src.description);
  const size = sizeConflict(src.name, pagePresentation({ ...src, featuresJson: JSON.stringify(src.features) }).prose);
  const features = Array.isArray(g.features) ? g.features.map(f => String(f).trim()) : [];
  const output = [g.description, ...features].join("\n");
  if (brand) {
    const own = catalogueBrands(src.name, src.brand);
    const brands = facts.filter(f => brandField.test(f.label.trim()));
    if (own.size !== 1 || !brands.length || brands.some(f => !own.has(brandKey(f.value)) || !confirmsField(f.quote, brandField, f.value))) return false;
    if (src.evidence?.identity.brand && !own.has(brandKey(src.evidence.identity.brand))) return false;
    if (identityConflict(src.name, src.brand, output) || features.some(f => brandField.test(f.split(":")[0].trim()) && !own.has(brandKey(f.split(":")[1] ?? "")))) return false;
  }
  if (size) {
    const expected = dimensionKeys(src.name);
    const sizes = facts.filter(f => sizeField.test(f.label.trim()));
    if (sizes.some(f => !confirmsField(f.quote, sizeField, f.value))) return false;
    const confirmed = sizes.flatMap(f => dimensionKeys(f.value));
    if (!expected.every(d => confirmed.includes(d)) || [...confirmed, ...dimensionKeys(output)].some(d => !expected.includes(d))) return false;
  }
  return !!(brand || size);
}

/** The one blocking gate (validate and import): no reviewer approval can override it. */
export function programCheck(g: SectionsOutput, src: SectionSource, current: { cls: SectionsClass; reasons: string[] }, ctx: { brands?: string[] }) {
  const r = validateSections(g, src, ctx);
  if (current.cls === "REVIEW" && !reviewResolved(g, src)) r.errors.push(`REVIEW — противоречието (${current.reasons.join("; ")}) не е разрешено с надежден източник; ръчна проверка, без запис`);
  return r;
}

class Skip extends Error {}
async function linksOf(conn: Conn, id: number) {
  const cats = await q<{ categoryId: number }>(conn, "SELECT * FROM catalogue_product_category_links WHERE productId=? ORDER BY id FOR UPDATE", [id]);
  const promos = await q(conn, "SELECT * FROM promotion_campaign_products WHERE productId=? ORDER BY id FOR UPDATE", [id]);
  return { json: JSON.stringify([cats, promos]), categoryIds: cats.map(c => Number(c.categoryId)) };
}
const aiRow = async (conn: Conn, pid: number) => (await q(conn, "SELECT aiDescription, aiFeatures FROM catalogue_product_ai_content WHERE productId=? FOR UPDATE", [pid]))[0] ?? null;
const aiFeaturesOf = (featuresJson: string) => parseFeatures(featuresJson).filter(f => !isLegacyOption(f)).join("\n");
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

async function importBatch(id: string, args: string[]) {
  const apply = args.includes("--apply");
  const includeBath = args.includes("--include-bath");
  const { dir, input, output } = load(id);
  if (apply && DB === "joan_local") {
    const i = args.indexOf("--backup"), file = i >= 0 ? args[i + 1] : "";
    if (!file || !fs.existsSync(file) || fs.statSync(file).size < 1_000_000 || Date.now() - fs.statSync(file).mtimeMs > 24 * 3600_000) throw new Error("Запис в joan_local изисква --backup <mysqldump.sql> (>1 MB, от последните 24 ч).");
  }
  const ctx = { brands: input.brands ?? [] };
  const review = readJson<{ decisions: Array<{ productId: number; decision: string; contentHash?: string }> }>(path.join(dir, "review.json"), { decisions: [] });
  const gen = new Map(output.items.map(g => [Number(g.productId), g]));
  const logFile = path.join(dir, apply ? "import.json" : "import.dryrun.json");
  const log = readJson<{ results: Record<string, any> }>(logFile, { results: {} });
  const backupFile = path.join(dir, "backup.json");
  const backup = readJson<{ items: Record<string, any> }>(backupFile, { items: {} });
  const conn = await connect("write");
  const [[lock]] = await conn.query("SELECT GET_LOCK('joan-safe-import', 0) AS got") as any;
  if (Number(lock.got) !== 1) { await conn.end(); throw new Error("Друг importer работи в момента (GET_LOCK)."); }
  emit(WORK, "run_start", { command: "sections import", batch: id, step: apply ? "запис" : "репетиция" });
  const tally: Record<string, number> = {};
  try {
    const cat = await loadCategories(conn);
    for (const it of input.items) {
      const pid = it.productId;
      const record = (result: string, extra: Record<string, unknown> = {}) => { tally[result] = (tally[result] ?? 0) + 1; log.results[pid] = { result, at: now(), ...extra }; console.log(`  ${pid}: ${result}${extra.detail ? ` — ${extra.detail}` : ""}`); };
      const prev = log.results[pid];
      if (apply && ["imported", "accepted-unchanged", "rolled-back"].includes(prev?.result)) { tally.already = (tally.already ?? 0) + 1; continue; }
      if (apply && prev?.result === "pending") { // crash between COMMIT and checkpoint: the database decides what happened
        const [cur] = await q(conn, "SELECT description, featuresJson FROM catalogue_products WHERE id=?", [pid]);
        const b = backup.items[pid];
        if (cur && b && cur.description === b.after.description && cur.featuresJson === b.after.featuresJson) { record("imported", { clsAfter: b.clsAfter, detail: "възстановено след прекъсване (COMMIT е минал)" }); writeJson(logFile, log); continue; }
        if (!(cur && b && cur.description === b.before.description && cur.featuresJson === b.before.featuresJson)) { record("failed", { detail: "неясно състояние след прекъсване — ръчна проверка" }); writeJson(logFile, log); continue; }
        // not committed: the row is as before — import normally
      }
      const g = gen.get(pid);
      await conn.beginTransaction();
      try {
        if (!g) throw new Skip("няма резултат");
        const decision = review.decisions.find(d => Number(d.productId) === pid);
        if (decision?.decision !== "approve") throw new Skip("не е одобрен от рецензента");
        if (decision.contentHash !== contentHash(g)) throw new Skip("съдържанието е променено след одобрението (или липсва хеш) — нужна е нова рецензия");
        const [p] = await q(conn, "SELECT * FROM catalogue_products WHERE id=? FOR UPDATE", [pid]);
        if (!p) throw new Skip("продуктът не съществува");
        // full program check on the CURRENT row + approved content, right before writing (never trust validation.json or the review)
        const current = { ...sourceOf(p, cat.pathOf(p.categoryId)), research: it.source.research, evidence: it.source.evidence };
        const clsNow = classifySections(p, ctx);
        const errors = programCheck(g, current, it.cls === "REVIEW" && clsNow.cls !== "REVIEW" ? { cls: "REVIEW", reasons: it.reasons } : clsNow, ctx).errors;
        if (errors.length) throw new Skip(`не минава проверката: ${errors.join("; ")}`);
        const links = await linksOf(conn, pid);
        // eligibility right before writing: published, not Bath (incl. extra categories), unchanged, not already READY
        if (!cat.published(p)) throw new Skip("вече не е публикуван");
        if (cat.inBath(p, links.categoryIds) && !includeBath) throw new Skip("в Баня (вкл. допълнителна категория)");
        if (sha1(p) !== it.snapshot) throw new Skip("данните са променени след създаването на партидата");
        if (classifySections(p, ctx).cls === "READY" && !it.allowReady) throw new Skip("вече е READY");
        const ai = await aiRow(conn, pid);
        const after = { description: String(g.description).trim(), featuresJson: mergedFeatures(p.featuresJson, g.features.map(f => String(f).trim())) };
        if (after.description === String(p.description).trim() && after.featuresJson === p.featuresJson) {
          if (["RESTRUCTURE", "REVIEW"].includes(it.cls)) throw new Skip("без промяна, а структурният проблем остава");
          await conn.rollback(); record("accepted-unchanged", { clsAfter: classifySections(p, ctx).cls, rowHash: sha1(p), detail: "одобрено без промяна — няма повече достоверни данни" }); continue;
        }
        if (JSON.stringify(protectedFeatureRows(p.featuresJson)) !== JSON.stringify(protectedFeatureRows(after.featuresJson))) throw new Error("INTEGRITY: защитените редове (варианти) биха се променили");
        const aiAfter = ai ? { aiDescription: after.description, aiFeatures: aiFeaturesOf(after.featuresJson) } : null;
        const [res] = await conn.query("UPDATE catalogue_products SET description=?, featuresJson=? WHERE id=?", [after.description, after.featuresJson, pid]) as any;
        if (res.affectedRows !== 1) throw new Error(`UPDATE засегна ${res.affectedRows} реда`);
        if (aiAfter) await conn.query("UPDATE catalogue_product_ai_content SET aiDescription=?, aiFeatures=? WHERE productId=?", [aiAfter.aiDescription, aiAfter.aiFeatures, pid]);
        await conn.query("INSERT IGNORE INTO catalogue_product_ai_backups SET productId=?, description=?, featuresJson=?, seoTitle=?, seoDescription=?, keywords=?", [pid, p.description, p.featuresJson, p.legacyMetaTitleBg, p.legacyMetaDescriptionBg, p.legacySeoKeywordBg]); // keeps the oldest original
        const [chk] = await q(conn, "SELECT * FROM catalogue_products WHERE id=?", [pid]);
        const changed = Object.keys(p).filter(k => !EDITABLE.has(k) && String(p[k]) !== String(chk[k]));
        if (changed.length || (await linksOf(conn, pid)).json !== links.json) throw new Error(`INTEGRITY: защитени данни са променени (${changed.join(", ") || "връзки"})`);
        const clsAfter = classifySections(chk, ctx).cls;
        if (clsAfter === "RESTRUCTURE" || clsAfter === "REVIEW") throw new Skip(`след промяната класът е ${clsAfter}`);
        if (apply) {
          // exact originals (incl. AI mirror) + intended values are on disk BEFORE the commit; "pending" lets a restart see what happened
          backup.items[pid] = { before: { description: p.description, featuresJson: p.featuresJson }, after, aiBefore: ai ? { aiDescription: ai.aiDescription, aiFeatures: ai.aiFeatures } : null, aiAfter, clsBefore: it.cls, clsAfter, at: now() };
          writeJson(backupFile, backup);
          log.results[pid] = { result: "pending", at: now() }; writeJson(logFile, log);
          await conn.commit();
          if (process.env.SECTIONS_CRASH_AFTER_COMMIT === String(pid)) process.exit(9); // test hook: simulated crash between COMMIT and checkpoint
          record("imported", { clsAfter });
        } else { await conn.rollback(); record("would-import", { clsAfter, before: { prose: it.page.prose, specs: it.page.specs }, after: pagePresentation(chk) }); }
      } catch (e) {
        await conn.rollback().catch(() => {});
        if (e instanceof Skip) record("skipped", { detail: e.message });
        else { record("failed", { detail: (e as Error).message }); if ((e as Error).message.startsWith("INTEGRITY")) throw e; }
      } finally { writeJson(logFile, log); }
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('joan-safe-import')");
    await conn.end();
    emit(WORK, "run_end", { command: "sections import", batch: id, ok: !tally.failed });
  }
  console.log(`${id} ${apply ? "ЗАПИС" : "DRY-RUN (rollback, нищо не е записано)"}: ${JSON.stringify(tally)}`);
  if (tally.failed) process.exitCode = 1;
}

/** Restores the exact backed-up values (product + AI mirror) where they are still ours; marks the product "rolled-back" so it may be queued again. */
async function rollback(id: string, args: string[]) {
  const apply = args.includes("--apply");
  const dir = path.join(DIR, id);
  const backupFile = path.join(dir, "backup.json"), logFile = path.join(dir, "import.json");
  const backup = readJson<{ items: Record<string, any> }>(backupFile);
  const log = readJson<{ results: Record<string, any> }>(logFile, { results: {} });
  const conn = await connect("write");
  const [[lock]] = await conn.query("SELECT GET_LOCK('joan-safe-import', 0) AS got") as any;
  if (Number(lock.got) !== 1) { await conn.end(); throw new Error("Друг importer работи в момента (GET_LOCK)."); }
  const tally: Record<string, number> = {};
  try {
    for (const [pid, b] of Object.entries(backup.items)) {
      // the database decides (crash-safe): already the originals → just sync the log; still ours → restore; anything else → leave it
      await conn.beginTransaction();
      const [p] = await q(conn, "SELECT description, featuresJson FROM catalogue_products WHERE id=? FOR UPDATE", [pid]);
      const ai = await aiRow(conn, +pid);
      const is = (v: any, aiV: any) => p && p.description === v.description && p.featuresJson === v.featuresJson && (!aiV || (ai && same(ai.aiDescription, aiV.aiDescription) && same(ai.aiFeatures, aiV.aiFeatures)));
      if (is(b.before, b.aiBefore)) {
        await conn.rollback();
        if (apply && log.results[pid]?.result !== "rolled-back") { log.results[pid] = { result: "rolled-back", at: now() }; writeJson(logFile, log); }
        tally.alreadyOriginal = (tally.alreadyOriginal ?? 0) + 1; continue;
      }
      if (!is(b.after, b.aiAfter)) { await conn.rollback(); tally.changedSince = (tally.changedSince ?? 0) + 1; console.log(`  ${pid}: променен след импорта — не го връщам`); continue; }
      await conn.query("UPDATE catalogue_products SET description=?, featuresJson=? WHERE id=?", [b.before.description, b.before.featuresJson, pid]);
      if (b.aiBefore) await conn.query("UPDATE catalogue_product_ai_content SET aiDescription=?, aiFeatures=? WHERE productId=?", [b.aiBefore.aiDescription, b.aiBefore.aiFeatures, pid]);
      if (!apply) { await conn.rollback(); tally["would-restore"] = (tally["would-restore"] ?? 0) + 1; continue; }
      await conn.commit();
      b.restoredAt = now(); writeJson(backupFile, backup);
      log.results[pid] = { result: "rolled-back", at: now() }; writeJson(logFile, log);
      tally.restored = (tally.restored ?? 0) + 1;
    }
  } finally { await conn.query("SELECT RELEASE_LOCK('joan-safe-import')"); await conn.end(); }
  console.log(`${id} rollback ${apply ? "ЗАПИС" : "DRY-RUN"}: ${JSON.stringify(tally)}`);
}

function report(id: string) {
  const { dir, input, output } = load(id);
  const log = readJson<{ results: Record<string, any> }>(path.join(dir, fs.existsSync(path.join(dir, "import.json")) ? "import.json" : "import.dryrun.json"), { results: {} });
  const val = readJson<{ results: Array<{ productId: number; errors: string[]; warnings?: string[] }> }>(path.join(dir, "validation.json"), { results: [] });
  const rev = readJson<{ decisions: Array<{ productId: number; decision: string; reason?: string }> }>(path.join(dir, "review.json"), { decisions: [] });
  const specs = (s: Array<{ label: string; value: string }>) => s.length ? s.map(x => `- ${x.label}: ${x.value}`).join("\n") : "- _(празно)_";
  const out = [`# Партида ${id} — преди и след`, ""];
  for (const it of input.items) {
    const r = log.results[it.productId], v = val.results.find(x => x.productId === it.productId), d = rev.decisions.find(x => x.productId === it.productId), g = output.items.find(x => Number(x.productId) === it.productId);
    out.push(`## ${it.productId} · ${it.source.name}`, `**Клас:** ${it.cls} (${it.reasons.join("; ")}) · **Източник:** ${it.provider} · **Резултат:** ${r?.result ?? "—"}${r?.clsAfter ? ` → ${r.clsAfter}` : ""}${r?.detail ? ` — ${r.detail}` : ""}`);
    if (v?.errors.length) out.push(`**Програмна проверка:** ${v.errors.join("; ")}`);
    if (g?.dropped?.length) out.push(`**Изпуснато с причина:** ${g.dropped.map(x => `${x.value} (${x.reason})`).join("; ")}`);
    if (d && d.decision !== "approve") out.push(`**Рецензент:** ${d.decision} — ${d.reason ?? ""}`);
    out.push("", "**Преди — За продукта**", "", it.page.prose || "_(празно)_", "", "**Преди — Технически данни**", "", specs(it.page.specs));
    if (r?.after) out.push("", "**След — За продукта**", "", r.after.prose || "_(празно)_", "", "**След — Технически данни**", "", specs(r.after.specs));
    out.push("", "---", "");
  }
  fs.writeFileSync(path.join(dir, "report.md"), out.join("\n"));
  console.log(path.join(dir, "report.md"));
}

export async function run(args: string[]) {
  const [cmd, a1] = args;
  const rest = args.slice(1);
  const cmds: Record<string, () => unknown> = { audit: () => audit(), batch: () => batch(rest), validate: () => validate(a1), import: () => importBatch(a1, rest), rollback: () => rollback(a1, rest), report: () => report(a1) };
  if (!cmds[cmd]) { console.log(fs.readFileSync(import.meta.filename, "utf8").split("*/")[0]); process.exitCode = 1; return; }
  await cmds[cmd]();
}

/** Live dashboard numbers, Bath included (bath shown as a subset): one class per product (no double counting). "Limited data" = processed and approved, with no further reliable data, and no structural problem left. */
export function sectionsStats(rows: Row[], categories: CategoryRow[], links: Map<number, number[]>, work = DIR, brands: string[] = []) {
  const byId = new Map(categories.map(c => [c.id, c]));
  const bath = bathCategoryIds(categories);
  for (const c of bathNamedOutsideTree(categories, bath)) bath.add(c.id);
  const counts: Record<SectionsClass, number> = { READY: 0, RESTRUCTURE: 0, PARTIAL: 0, EMPTY: 0, RESEARCH: 0, REVIEW: 0 };
  const cls = new Map<number, SectionsClass>(), inBath = new Set<number>();
  for (const p of rows) {
    const c = byId.get(p.categoryId);
    if (!p.isActive || p.isArchived || !c?.isActive || c.isArchived) continue;
    if ([p.categoryId, ...(links.get(p.id) ?? [])].some(id => bath.has(id))) inBath.add(p.id);
    const k = classifySections(p, { brands }).cls; counts[k]++; cls.set(p.id, k);
  }
  const last = new Map<number, string>(), tries = new Map<number, number>();
  for (const d of fs.existsSync(work) ? fs.readdirSync(work).filter(isId).sort() : []) {
    const res = readJson<{ results: Record<string, { result: string }> }>(path.join(work, d, "import.json"), { results: {} }).results;
    for (const [pid, r] of Object.entries(res)) {
      if (["imported", "accepted-unchanged", "rolled-back"].includes(r.result)) last.set(+pid, r.result);
      else tries.set(+pid, (tries.get(+pid) ?? 0) + 1);
    }
  }
  const done = [...last].filter(([pid, r]) => r !== "rolled-back" && cls.has(pid)).map(([pid]) => pid);
  const manualFile = readJson<{ items: Array<{ productId: number }> }>(path.join(work, "manual-decisions.json"), { items: [] }).items.map(i => i.productId);
  // limited data only where no structural problem is left (EMPTY/RESEARCH/PARTIAL after approval); RESTRUCTURE/REVIEW stay problems
  const limitedIds = new Set(done.filter(pid => ["EMPTY", "RESEARCH", "PARTIAL"].includes(cls.get(pid)!)));
  for (const pid of limitedIds) counts[cls.get(pid)!]--;
  // a known, unresolved problem (the manual list: wrong name, unconfirmed data) is never "ready", whatever its class
  const knownIssue = new Set(manualFile.filter(pid => cls.has(pid) && (cls.get(pid) === "READY" || limitedIds.has(pid))));
  for (const pid of knownIssue) { if (limitedIds.delete(pid)) continue; counts.READY--; }
  const complete = (pid: number) => !knownIssue.has(pid) && (cls.get(pid) === "READY" || limitedIds.has(pid));
  const manual = new Set([...cls.keys()].filter(pid => manualFile.includes(pid) || (!complete(pid) && (cls.get(pid) === "REVIEW" || (tries.get(pid) ?? 0) >= 3))));
  const total = cls.size, completeN = counts.READY + limitedIds.size;
  const bathIds = [...inBath].filter(pid => cls.has(pid));
  return { total, counts, limited: limitedIds.size, complete: completeN,
    imported: done.filter(pid => last.get(pid) === "imported").length, // really written, still published
    unchanged: done.filter(pid => last.get(pid) === "accepted-unchanged").length,
    remaining: total - completeN, manual: manual.size, review: counts.REVIEW, knownIssues: knownIssue.size,
    bath: { total: bathIds.length, complete: bathIds.filter(complete).length, remaining: bathIds.filter(pid => !complete(pid)).length },
    percent: total ? Math.round(completeN / total * 1000) / 10 : null };
}
