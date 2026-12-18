/**
 * Manual review for the dashboard: product index/filters (read-only over .catalog-work) and the ONLY write path of the dashboard.
 * Writes: (1) .catalog-work/manual/* (own files, never state.json / batches), (2) joan_local — one transaction per product,
 * same backup + AI-content bookkeeping as the importer (cli.ts importBatch). aiStatus='published' makes classifyProduct skip the product,
 * so agents never overwrite a manual approval. CATALOG_MANUAL_DRYRUN=1 rolls every DB write back (safe test mode).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { isLegacyOption, protectedFeatureRows, restoreEditorialFeatures } from "../../shared/catalogueProtectedFeatures";
export { protectedFeatureRows } from "../../shared/catalogueProtectedFeatures";
import { parseFeatures, validateGenerated, type Generated, type SourceProduct } from "./rules";

export type Form = { name: string; description: string; features: string; seo_title: string; seo_description: string; keywords: string };
export const FORM_KEYS: (keyof Form)[] = ["name", "description", "features", "seo_title", "seo_description", "keywords"];
type Entry = { approved?: { at: string; before: Form }; draft?: Form; rejected?: { at: string; note: string }; requeue?: { at: string }; updatedAt: string };

export const TABS = ["all", "imported", "draft", "rejected", "skipped", "manual", "unprocessed"] as const;
const COLUMNS = "id,name,slug,sku,brand,categoryId,description,featuresJson,imageUrl,imageAlt,legacyMetaTitleBg,legacyMetaDescriptionBg,legacySeoKeywordBg,isActive,isArchived,priceEur,oldPriceEur,availability,stockQuantity";
const EDITABLE_COLUMNS = new Set(["name", "description", "featuresJson", "legacyMetaTitleBg", "legacyMetaDescriptionBg", "legacySeoKeywordBg", "updatedAt"]);

const COMMERCIAL_LINKS = ["promotion_campaign_products", "catalogue_product_category_links"] as const;
const DRY = () => process.env.CATALOG_MANUAL_DRYRUN === "1";

export function makeStore(work: string) {
  const dir = path.join(work, "manual"), file = path.join(dir, "manual.json"), hist = path.join(dir, "history.jsonl");
  const load = (): Record<string, Entry> => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
  const save = (s: Record<string, Entry>) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 1)); fs.renameSync(`${file}.tmp`, file); };
  const log = (rec: Record<string, unknown>) => { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(hist, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n"); };
  const history = (pid: number) => { try { return fs.readFileSync(hist, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => r.productId === pid).slice(-10).reverse(); } catch { return []; } };
  const patch = (pid: number, f: (e: Entry) => Entry | null) => { const s = load(), n = f(s[pid] ?? { updatedAt: "" }); if (n) s[pid] = { ...n, updatedAt: new Date().toISOString() }; else delete s[pid]; save(s); };
  return { load, save, log, history, patch };
}
export type Store = ReturnType<typeof makeStore>;

// ---------- db ----------
const local = (raw: string | undefined, write: boolean) => {
  if (!raw) throw new Error(write ? "Липсва DATABASE_URL" : "Липсва CATALOG_READONLY_DATABASE_URL");
  const u = new URL(raw);
  if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) throw new Error(`Отказ: базата ${u.hostname} не е локална`);
  u.pathname = `/${process.env.CATALOG_MANUAL_DB || "joan_local"}`;
  return u.toString();
};
const open = async (write: boolean) => {
  const c = await mysql.createConnection({ uri: local(write ? process.env.DATABASE_URL : process.env.CATALOG_READONLY_DATABASE_URL, write), charset: "utf8mb4", dateStrings: true });
  if (!write) await c.query("SET SESSION TRANSACTION READ ONLY");
  return c;
};
const q = async <T>(c: mysql.Connection, sql: string, p: unknown[] = []) => (await c.query(sql, p))[0] as T[];

export const rowToForm = (r: any): Form => ({ name: r.name ?? "", description: r.description ?? "", features: parseFeatures(r.featuresJson ?? "[]").filter(line => !isLegacyOption(line)).join("\n"), seo_title: r.legacyMetaTitleBg ?? "", seo_description: r.legacyMetaDescriptionBg ?? "", keywords: r.legacySeoKeywordBg ?? "" });
const hashRow = (r: any) => crypto.createHash("sha1").update(JSON.stringify([r.name, r.description, r.featuresJson, r.legacyMetaTitleBg, r.legacyMetaDescriptionBg, r.legacySeoKeywordBg, r.isActive, r.isArchived])).digest("hex");

export async function dbProduct(pid: number) {
  const c = await open(false);
  try {
    const [row] = await q<any>(c, `SELECT ${COLUMNS} FROM catalogue_products WHERE id=?`, [pid]);
    if (!row) return null;
    const [ai] = await q<any>(c, "SELECT aiProvider, aiStatus, aiConfidence, aiGeneratedAt FROM catalogue_product_ai_content WHERE productId=?", [pid]);
    const [bk] = await q<any>(c, "SELECT restoredAt FROM catalogue_product_ai_backups WHERE productId=?", [pid]);
    const [cat] = await q<any>(c, "SELECT name FROM catalogue_categories WHERE id=?", [row.categoryId]);
    return { row, form: rowToForm(row), baseline: hashRow(row), ai: ai ?? null, canRestore: !!bk && !bk.restoredAt, categoryName: cat?.name ?? null };
  } finally { await c.end().catch(() => {}); }
}

const normalize = (f: Partial<Form>): Form => Object.fromEntries(FORM_KEYS.map(k => [k, String(f[k] ?? "").replace(/\r\n/g, "\n").trim()])) as Form;
const featureList = (f: Form) => f.features.split("\n").map(s => s.trim()).filter(Boolean);

async function commercialLinks(c: mysql.Connection, id: number) {
  const links = [];
  for (const table of COMMERCIAL_LINKS) {
    links.push(await q(c, `SELECT * FROM ${table} WHERE productId=? ORDER BY id FOR UPDATE`, [id]));
  }
  const campaigns = await q(c, "SELECT c.* FROM promotion_campaigns c JOIN promotion_campaign_products p ON p.campaignId=c.id WHERE p.productId=? ORDER BY c.id FOR UPDATE", [id]);
  return { links, campaigns };
}

export function checkForm(form: Form, src: SourceProduct) {
  const hard: string[] = [];
  if (featureList(form).some(isLegacyOption)) hard.push("Архивните продуктови варианти не могат да се редактират през характеристиките.");
  if (!form.name) hard.push("Наименованието е празно");
  if (form.name.length > 500) hard.push("Наименование над 500 знака");
  if (form.seo_title.length > 500) hard.push("SEO заглавие над 500 знака");
  if (form.keywords.length > 255) hard.push(`Ключови думи ${form.keywords.length} знака (макс. 255 в базата)`);
  if (!form.description) hard.push("Описанието е празно");
  const gen: Generated = { productId: src.productId, description: form.description, features: featureList(form), seo_title: form.seo_title, seo_description: form.seo_description, keywords: form.keywords, source_urls: [], confidence: "висока" };
  const v = validateGenerated(gen, src);
  return { hard, errors: v.errors, warnings: v.warnings };
}

type ApprovalGuard = {
  verifyEvidence: (row: any) => boolean;
  reviewed?: { version: number; digest: string; urls: string[] };
  expectedManual: string;
  expectedAi: unknown;
};

export async function approve(store: Store, pid: number, input: Partial<Form>, baseline: string, src: SourceProduct, override: boolean, guard?: ApprovalGuard) {
  const form = normalize(input), chk = checkForm(form, src);
  if (chk.hard.length || (chk.errors.length && !override)) return { ok: false as const, ...chk };
  const c = await open(true);
  try {
    await c.beginTransaction();
    const [p] = await q<any>(c, "SELECT * FROM catalogue_products WHERE id=? FOR UPDATE", [pid]);
    if (!p) { await c.rollback(); return { ok: false as const, hard: ["Продуктът не съществува"], errors: [], warnings: [] }; }
    if (hashRow(p) !== baseline) { await c.rollback(); return { ok: false as const, conflict: true, hard: ["Продуктът е променен в базата след като го отвори (агент или друг запис). Презареди го и повтори."], errors: [], warnings: [] }; }
    if (p.isArchived) { await c.rollback(); return { ok: false as const, hard: ["Продуктът е архивиран"], errors: [], warnings: [] }; }
    const [currentAi] = await q(c, "SELECT aiProvider, aiStatus, aiConfidence, aiGeneratedAt FROM catalogue_product_ai_content WHERE productId=? FOR UPDATE", [pid]);
    const protectedContext = () => !guard || (guard.verifyEvidence(p) &&
      JSON.stringify(store.load()[pid] ?? null) === guard.expectedManual &&
      JSON.stringify(currentAi ?? null) === JSON.stringify(guard.expectedAi));
    const conflictingContext = async () => {
      await c.rollback();
      return { ok: false as const, conflict: true, hard: ["Доказателствата или текущата редакция са променени. Проверете продукта отново."], errors: [], warnings: [] };
    };
    if (!protectedContext()) return await conflictingContext();
    const protectedFeatures = protectedFeatureRows(p.featuresJson);
    const linksBefore = await commercialLinks(c, pid);
    const [bk] = await q<any>(c, "SELECT restoredAt FROM catalogue_product_ai_backups WHERE productId=? FOR UPDATE", [pid]);
    const bv = { description: p.description, featuresJson: p.featuresJson, seoTitle: p.legacyMetaTitleBg, seoDescription: p.legacyMetaDescriptionBg, keywords: p.legacySeoKeywordBg, restoredAt: null };
    if (!bk) await c.query("INSERT INTO catalogue_product_ai_backups SET productId=?, ?", [pid, bv]);
    else if (bk.restoredAt) await c.query("UPDATE catalogue_product_ai_backups SET ? WHERE productId=?", [bv, pid]);
    const before = rowToForm(p), feats = featureList(form);
    const set: Record<string, string> = {};
    if (form.name !== before.name) set.name = form.name;
    if (form.description !== p.description) set.description = form.description;
    if (form.features !== before.features) set.featuresJson = JSON.stringify([...protectedFeatures, ...feats]);
    if (form.seo_title !== before.seo_title) set.legacyMetaTitleBg = form.seo_title;
    if (form.seo_description !== before.seo_description) set.legacyMetaDescriptionBg = form.seo_description;
    if (form.keywords !== before.keywords) set.legacySeoKeywordBg = form.keywords;
    if (Object.keys(set).length) await c.query("UPDATE catalogue_products SET ? WHERE id=?", [set, pid]);
    const ai = { aiProvider: "manual", aiModel: "dashboard", aiDescription: form.description, aiFeatures: feats.join("\n"), aiSeoTitle: form.seo_title, aiSeoDescription: form.seo_description, aiKeywords: form.keywords, aiSourceUrls: "[]", aiConfidence: "high", aiError: null, aiGeneratedAt: new Date(), aiSearchCount: 0 };
    await c.query("INSERT INTO catalogue_product_ai_content SET productId=?, aiStatus='published', ? ON DUPLICATE KEY UPDATE aiStatus='published', ?", [pid, ai, ai]);
    const [after] = await q<any>(c, "SELECT * FROM catalogue_products WHERE id=?", [pid]);
    if (!after) throw new Error("Продуктът липсва при проверката преди commit.");
    const moved = Object.keys(p).filter(k => !EDITABLE_COLUMNS.has(k) && !Object.is(after[k], p[k]));
    if (JSON.stringify(protectedFeatureRows(after.featuresJson)) !== JSON.stringify(protectedFeatures)) moved.push("featuresJson: архивни варианти");
    if (JSON.stringify(await commercialLinks(c, pid)) !== JSON.stringify(linksBefore)) moved.push("свързани търговски записи");
    if (moved.length) { await c.rollback(); throw new Error(`защитени полета се промениха: ${moved.join(", ")}`); }
    const dry = DRY();
    if (!protectedContext()) return await conflictingContext();
    await (dry ? c.rollback() : c.commit());
    store.log({ productId: pid, action: "approve", dry, override: override && chk.errors.length ? chk.errors : false, changed: Object.keys(set), before, after: form, ...(guard?.reviewed ? { evidence: guard.reviewed } : {}) });
    if (!dry) store.patch(pid, e => ({ ...e, draft: undefined, rejected: undefined, requeue: undefined, approved: { at: new Date().toISOString(), before: e.approved?.before ?? before } }));
    return { ok: true as const, dry, changed: Object.keys(set), warnings: chk.warnings };
  } catch (e) { await c.rollback().catch(() => {}); throw e; } finally { await c.end().catch(() => {}); }
}

/** Restore editorial fields and undo a manual rename only while its recorded result is still current. */
export async function restore(store: Store, pid: number) {
  const c = await open(true);
  try {
    await c.beginTransaction();
    const [product] = await q<{ name: string; featuresJson: string }>(c, "SELECT name, featuresJson FROM catalogue_products WHERE id=? FOR UPDATE", [pid]);
    const [bk] = await q<any>(c, "SELECT * FROM catalogue_product_ai_backups WHERE productId=? AND restoredAt IS NULL FOR UPDATE", [pid]);
    if (!product || !bk) { await c.rollback(); return { ok: false as const, error: "Няма резервно копие за възстановяване (или вече е възстановено)" }; }
    const set: Record<string, unknown> = { description: bk.description, featuresJson: restoreEditorialFeatures(product.featuresJson, bk.featuresJson), legacyMetaTitleBg: bk.seoTitle, legacyMetaDescriptionBg: bk.seoDescription, legacySeoKeywordBg: bk.keywords };
    const oldName = store.load()[pid]?.approved?.before?.name;
    const latestApproval = store.history(pid).find(entry => entry.action === "approve" && entry.dry === false);
    if (oldName && latestApproval?.after?.name === product.name) set.name = oldName;
    await c.query("UPDATE catalogue_products SET ? WHERE id=?", [set, pid]);
    await c.query("UPDATE catalogue_product_ai_backups SET restoredAt=NOW() WHERE productId=?", [pid]);
    await c.query("UPDATE catalogue_product_ai_content SET aiStatus='reviewed' WHERE productId=?", [pid]);
    const dry = DRY();
    await (dry ? c.rollback() : c.commit());
    store.log({ productId: pid, action: "restore", dry });
    if (!dry) store.patch(pid, e => ({ ...e, approved: undefined }));
    return { ok: true as const, dry };
  } catch (e) { await c.rollback().catch(() => {}); throw e; } finally { await c.end().catch(() => {}); }
}

// ---------- index (pure over the already loaded snapshot) ----------
export type Item = { id: number; sku: string | null; name: string; brand: string | null; category: string; batch: string | null; status: string; reason: string; confidence: "high" | "low" | null; at: string | null; manual: boolean; requeue: boolean };
const STATE_TAB: Record<string, string> = { imported: "imported", staged_low: "draft", rejected: "rejected", validation_failed: "rejected", failed: "rejected", skipped: "skipped" };

export function buildIndex(products: any[], queue: Map<number, any>, state: Record<string, any>, store: Record<string, Entry>): Item[] {
  const latest = new Map<number, any>();
  for (const p of products) { const s = state[p.productId]; if (!latest.has(p.productId) || s?.batch === p.batch) latest.set(p.productId, p); }
  const out: Item[] = [];
  const ids = new Set<number>([...latest.keys(), ...queue.keys(), ...Object.keys(store).map(Number)]);
  for (const id of ids) {
    const p = latest.get(id), qi = queue.get(id), s = state[id], m = store[id];
    const src = p ? { name: p.name, sku: p.sku, brand: p.brand, category: p.category } : qi?.source ?? { name: `ID ${id}`, sku: null, brand: null, category: "" };
    let status = !s ? "unprocessed" : STATE_TAB[s.status] ?? "processing";
    if (m?.approved) status = "manual"; else if (m?.rejected) status = "rejected";
    const reason = [m?.rejected?.note, p?.review?.decision === "reject" ? [p.review.cause, ...(p.review.reasons ?? [])].filter(Boolean).join("; ") : "", p?.validation?.ok === false ? (p.validation.errors ?? []).join("; ") : "", s?.note].filter(Boolean).join(" | ");
    const conf = p?.generated?.confidence === "висока" ? "high" : p?.generated?.confidence === "ниска" ? "low" : null;
    out.push({ id, sku: src.sku ?? null, name: src.name, brand: src.brand ?? null, category: src.category, batch: s?.batch || p?.batch || null, status, reason, confidence: conf, at: m?.updatedAt || s?.at || null, manual: !!m?.approved, requeue: !!m?.requeue });
  }
  return out;
}

export type Filters = { tab?: string; q?: string; category?: string; batch?: string; reason?: string; conf?: string; sort?: string; page?: number; size?: number; requeue?: boolean };
export function listItems(all: Item[], f: Filters, current = false) {
  const counts: Record<string, number> = { all: 0, imported: 0, draft: 0, rejected: 0, skipped: 0, manual: 0, unprocessed: 0, requeue: 0 };
  for (const i of all) { if (i.status !== "unprocessed") counts.all++; if (counts[i.status] !== undefined) counts[i.status]++; if (i.requeue) counts.requeue++; }
  const text = (f.q ?? "").trim().toLowerCase(), reason = (f.reason ?? "").toLowerCase();
  const complete = (i: Item) => ["ready", "imported", "manual"].includes(i.status);
  if (current) Object.assign(counts, { all: all.length, eligible: all.length, ready: all.filter(i => i.status === "ready").length,
    processing: all.filter(i => i.status === "processing").length, completed: all.filter(complete).length, remaining: all.filter(i => !complete(i)).length });
  const inTab = (i: Item) => {
    if (!current) return f.tab && f.tab !== "all" ? i.status === f.tab : i.status !== "unprocessed";
    if (!f.tab || f.tab === "all" || f.tab === "eligible") return true;
    if (f.tab === "completed") return complete(i);
    if (f.tab === "remaining") return !complete(i);
    if (f.tab === "requeue") return i.requeue;
    return i.status === f.tab;
  };
  let r = all.filter(i => inTab(i)
    && (!f.requeue || i.requeue) && (!f.category || i.category.startsWith(f.category)) && (!f.batch || i.batch === f.batch)
    && (!reason || i.reason.toLowerCase().includes(reason)) && (!f.conf || i.confidence === f.conf)
    && (!text || String(i.id) === text || i.name.toLowerCase().includes(text) || (i.sku ?? "").toLowerCase().includes(text)));
  r = r.sort((a, b) => f.sort === "oldest" ? (a.at ?? "").localeCompare(b.at ?? "") || a.id - b.id : (b.at ?? "").localeCompare(a.at ?? "") || a.id - b.id);
  const size = Math.min(200, Math.max(5, f.size ?? 50)), page = Math.max(1, f.page ?? 1);
  const categories = [...new Set(all.map(i => i.category.split(" › ")[0]).filter(Boolean))].sort();
  const batches = [...new Set(all.map(i => i.batch).filter(Boolean) as string[])].sort().reverse();
  return { counts, total: r.length, page, size, items: r.slice((page - 1) * size, page * size), categories, batches };
}
