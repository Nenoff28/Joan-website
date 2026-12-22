/**
 * Monitoring + manual review page for the catalogue pipeline: corepack pnpm catalog:dashboard  →  http://127.0.0.1:3200
 * Monitoring is read-only (.catalog-work state/batches/events, SELECT-only DB reads). The only writes are the POST /api/manual/* endpoints
 * implemented in manual.ts (own files under .catalog-work/manual + one transaction per manually approved product in joan_local).
 */
import "dotenv/config";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import mysql from "mysql2/promise";
import { Coord } from "./coord";
import { currentActivity, readEvents } from "./events";
import { currentCatalog } from "./current-catalog";
import { sectionsStats } from "./sections";
import type { CategoryRow, ProductRow } from "./rules";
import { approve, buildIndex, checkForm, dbProduct, listItems, makeStore, restore, type Form } from "./manual";
import { manualEvidenceContext, readManualEvidence } from "./manual-evidence";

const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = process.env.CATALOG_WORK_DIR || path.join(ROOT, ".catalog-work"); // override only for demos on a copy of the data
const PORT = Number(process.env.CATALOG_DASHBOARD_PORT ?? 3200);
const SHOP = process.env.CATALOG_SHOP_URL ?? "http://localhost:3000";
const rj = <T,>(f: string, d: T): T => { try { return JSON.parse(fs.readFileSync(f, "utf8")) as T; } catch { return d; } };

async function liveCatalog() {
  const raw = process.env.CATALOG_READONLY_DATABASE_URL;
  if (!raw) throw new Error("Missing CATALOG_READONLY_DATABASE_URL");
  const url = new URL(raw);
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new Error("Dashboard requires local MySQL");
  url.pathname = "/joan_local";
  const conn = await mysql.createConnection({ uri: url.toString(), charset: "utf8mb4" });
  try {
    await conn.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const [rows] = await conn.query("SELECT p.id,p.name,p.slug,p.sku,p.brand,p.categoryId,p.isActive,p.isArchived,p.description,p.featuresJson,p.legacyMetaTitleBg,p.legacyMetaDescriptionBg,p.legacySeoKeywordBg,a.aiStatus,a.aiProvider FROM catalogue_products p LEFT JOIN catalogue_product_ai_content a ON a.productId=p.id WHERE p.isActive=1 AND p.isArchived=0");
    const [categories] = await conn.query("SELECT id,name,slug,parentId,legacyCategoryId,legacyParentCategoryId,isActive,isArchived FROM catalogue_categories");
    const [categoryLinks] = await conn.query("SELECT productId,categoryId FROM catalogue_product_category_links");
    const links = new Map<number, number[]>();
    for (const { productId, categoryId } of categoryLinks as Array<{ productId: number; categoryId: number }>) {
      const ids = links.get(productId) ?? [];
      ids.push(categoryId);
      links.set(productId, ids);
    }
    const [brandRows] = await conn.query("SELECT DISTINCT brand n FROM catalogue_products WHERE brand IS NOT NULL AND brand<>'' UNION SELECT name FROM catalogue_manufacturers");
    return { brands: (brandRows as Array<{ n: string }>).map(r => String(r.n)), rows: rows as Array<ProductRow & { aiStatus: string | null; aiProvider: string | null }>, categories: categories as CategoryRow[], links };
  } finally { await conn.end(); }
}

let qCache: { m: number; map: Map<number, any> } | null = null; // queue.jsonl is large: reparse only when it changes
function queueMap() {
  const f = path.join(WORK, "audit", "queue.jsonl");
  try { const m = fs.statSync(f).mtimeMs; if (qCache?.m !== m) qCache = { m, map: new Map(fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean).map(l => { const o = JSON.parse(l); return [o.productId as number, o] as [number, any]; })) }; return qCache.map; } catch { return null; }
}
const store = makeStore(WORK);

async function snapshot() {
  const state = rj<{ products: Record<string, any> }>(path.join(WORK, "state.json"), { products: {} }).products;
  const batchesDir = path.join(WORK, "batches");
  const batches: any[] = [];
  const products: any[] = [];
  for (const id of fs.existsSync(batchesDir) ? fs.readdirSync(batchesDir).filter(d => /^[bt]\d{4,}$/.test(d)).sort() : []) {
    const dir = path.join(batchesDir, id);
    const input = rj<any>(path.join(dir, "input.json"), { items: [] });
    const output = rj<any>(path.join(dir, "output.json"), { items: [] });
    const validation = rj<any>(path.join(dir, "validation.json"), { results: [] });
    const review = rj<any>(path.join(dir, "review.json"), { decisions: [] });
    const imp = rj<any>(path.join(dir, "import.json"), { results: {} });
    const gen = new Map(output.items.map((g: any) => [g.productId, g]));
    const val = new Map(validation.results.map((v: any) => [v.productId, v]));
    const rev = new Map(review.decisions.map((d: any) => [d.productId, d]));
    for (const q of input.items) {
      const pid = q.productId, v = val.get(pid) as any, d = rev.get(pid) as any, g = gen.get(pid) as any;
      products.push({ batch: id, productId: pid, name: q.source.name, sku: q.source.sku, brand: q.source.brand, category: q.source.category,
        original: { description: q.source.description, features: q.source.features }, generated: g ?? null,
        validation: v ? { ok: v.ok, errors: v.errors, warnings: v.warnings } : null,
        review: d ? { decision: d.decision, cause: d.cause, reasons: d.reasons } : null,
        import: imp.results[pid] ?? null, state: state[pid]?.status ?? "—", previousRejection: q.previousRejection });
    }
    const st: Record<string, number> = {};
    for (const q of input.items) { const s = state[q.productId]?.status ?? "—"; st[s] = (st[s] ?? 0) + 1; }
    const stage = !output.items.length ? "генериране (чака писача)" : !validation.results.length ? "генерирано · чака валидация" : !review.decisions.length ? "валидирано · чака рецензия" : !Object.keys(imp.results).length ? "рецензирано · чака импорт" : "импортирано";
    const processed = input.items.filter((q: any) => !["batched", "generated", "approved", undefined].includes(state[q.productId]?.status)).length;
    batches.push({ id, stage, processed, remaining: input.items.length - processed, total: input.items.length, generated: output.items.length, validated: validation.results.length, reviewed: review.decisions.length, imported: Object.keys(imp.results).length, states: st });
  }
  const { rows, categories, links, brands } = await liveCatalog();
  const sl = new Map(rows.map(row => [row.id, row.slug]));
  for (const p of products) p.url = sl.has(p.productId) ? `${SHOP}/product/${sl.get(p.productId)}` : null;
  const manual = store.load();
  const current = currentCatalog(rows, categories, links, state, buildIndex(products, queueMap() ?? new Map(), state, manual), manual);
  if (!secC || Date.now() - secC.t > 30_000) secC = { t: Date.now(), v: sectionsStats(rows as any, categories, links, undefined, brands) }; // ~6k classifications: refreshed every 30 s
  return { at: new Date().toISOString(), stats: { current: current.stats, sections: secC.v }, activity: currentActivity(readEvents(WORK), Date.now(), pidAlive), events: readEvents(WORK, 40).reverse(), batches, products, _state: state, _all: current.all };

}
let secC: { t: number; v: ReturnType<typeof sectionsStats> } | null = null;
let snapC: { t: number; v: Awaited<ReturnType<typeof snapshot>> } | null = null;
const cached = async () => (snapC && Date.now() - snapC.t < 1500 ? snapC.v : (snapC = { t: Date.now(), v: await snapshot() }).v);

const page = () => fs.readFileSync(path.join(import.meta.dirname, "dashboard.html"), "utf8");
const json = (res: http.ServerResponse, code: number, v: unknown) => res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(v));
type Snap = Awaited<ReturnType<typeof snapshot>>;

async function index() { const sn = await cached(); return { sn, all: sn._all }; }

/** Source data for the programmatic checks: what the batch/queue saw, else the current DB row. */
function sourceFor(id: number, sn: Snap, db: Awaited<ReturnType<typeof dbProduct>>) {
  const p = sn.products.find(x => x.productId === id && x.batch === sn._state[id]?.batch) ?? [...sn.products].reverse().find(x => x.productId === id), qi = queueMap()?.get(id);
  if (p) return { productId: id, name: p.name, brand: p.brand, sku: p.sku, category: p.category, description: p.original.description, features: p.original.features };
  if (qi) return qi.source;
  return { productId: id, name: db?.row.name ?? "", brand: db?.row.brand ?? null, sku: db?.row.sku ?? null, category: "", description: db?.row.description ?? "", features: db ? db.form.features.split("\n").filter(Boolean) : [] };
}

async function detail(id: number) {
  const { sn, all } = await index();
  const item = all.find(i => i.id === id);
  const db = await dbProduct(id);
  if (!item && !db) return null;
  const p = [...sn.products].reverse().find(x => x.productId === id);
  const src = sourceFor(id, sn, db), m = store.load()[id];
  const g = p?.generated;
  const ai: Form | null = g ? { name: db?.form.name ?? src.name, description: g.description, features: (g.features ?? []).join("\n"), seo_title: g.seo_title, seo_description: g.seo_description, keywords: g.keywords } : null;
  const img = db?.row.imageUrl ? (String(db.row.imageUrl).startsWith("/") ? SHOP + db.row.imageUrl : db.row.imageUrl) : null;
  return { item, original: { description: src.description, features: src.features }, generated: g ?? null, ai, validation: p?.validation ?? null, review: p?.review ?? null, import: p?.import ?? null, state: sn._state[id] ?? null,
    db: db ? { form: db.form, baseline: db.baseline, ai: db.ai, canRestore: db.canRestore, image: img, imageAlt: db.row.imageAlt, slug: db.row.slug, category: db.categoryName } : null,
    url: db ? `${SHOP}/product/${db.row.slug}` : null, draft: m?.draft ?? null, manual: m ?? null, history: store.history(id), previousRejection: p?.previousRejection ?? null };
}

async function body(req: http.IncomingMessage) { const c: Buffer[] = []; let n = 0; for await (const x of req) { n += x.length; if (n > 1_000_000) throw new Error("твърде голяма заявка"); c.push(x as Buffer); } return JSON.parse(Buffer.concat(c).toString("utf8") || "{}"); }
// POST needs a custom header (a cross-site form cannot send it) and a local Host/Origin.
const sameOrigin = (req: http.IncomingMessage) => { const h = req.headers.host ?? "", o = req.headers.origin; return req.headers["x-joan-manual"] === "1" && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h) && (!o || o === `http://${h}`); };

async function manualPost(action: string, b: any): Promise<[number, unknown]> {
  const id = Number(b.id);
  if (!Number.isInteger(id) || id <= 0) return [400, { error: "невалидно ID" }];
  const { sn } = await index();
  if (action === "draft") { store.patch(id, e => ({ ...e, draft: b.form })); return [200, { ok: true }]; }
  if (action === "reject") { store.patch(id, e => ({ ...e, rejected: { at: new Date().toISOString(), note: String(b.note ?? "").slice(0, 500) || "ръчно отхвърлен" } })); store.log({ productId: id, action: "reject", note: b.note }); return [200, { ok: true }]; }
  if (action === "requeue") { store.patch(id, e => ({ ...e, requeue: b.on === false ? undefined : { at: new Date().toISOString() } })); store.log({ productId: id, action: b.on === false ? "unrequeue" : "requeue" }); return [200, { ok: true }]; }
  if (action === "restore") return [200, await restore(store, id)];
  const db = await dbProduct(id);
  if (!db) return [404, { error: "Продуктът не е в базата" }];
  if (action === "check" || action === "approve") {
    const blocked = (message: string): [number, unknown] => [200, { ok: false, conflict: true, hard: [message], errors: [], warnings: [] }];
    if (b.baseline !== db.baseline) return blocked("Продуктът е променен. Презаредете го и проверете отново.");
    const source = sourceFor(id, sn, db);
    const read = (row: typeof db.row) => readManualEvidence(WORK, id, db.baseline, row);
    let reviewed;
    try { reviewed = read(db.row); }
    catch (error) { return blocked((error as Error).message); }
    const expectedManual = JSON.stringify(store.load()[id] ?? null);
    const { source: checkedSource, token } = manualEvidenceContext(source, b.form, db.baseline, reviewed, [expectedManual, db.ai]);
    if (action === "check") return [200, { ...checkForm(b.form, checkedSource), evidenceToken: token, evidenceVersion: reviewed?.version }];
    if ((b.evidenceToken ?? null) !== token || (reviewed && b.override === true)) {
      return blocked("Проверете формата и актуалните доказателства отново. Override е недостъпен за проверени факти.");
    }
    const verifyEvidence = (row: typeof db.row) => {
      try { return (read(row)?.digest ?? null) === (reviewed?.digest ?? null); }
      catch { return false; }
    };
    return [200, await approve(store, id, b.form, db.baseline, checkedSource, b.override === true, {
      verifyEvidence,
      reviewed: reviewed ? { version: reviewed.version, digest: reviewed.digest, urls: reviewed.facts.map(fact => fact.url).filter(Boolean) } : undefined,
      expectedManual,
      expectedAi: db.ai,
    })];
  }
  return [404, { error: "непознато действие" }];
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url ?? "/", "http://x");
    if (req.method === "POST" && u.pathname.startsWith("/api/manual/")) {
      if (!sameOrigin(req)) { res.writeHead(403).end("forbidden"); return; }
      const action = u.pathname.slice(12);
      const [code, v] = await manualPost(action, await body(req));
      if (action !== "check") snapC = null;
      json(res, code, v); return;
    }
    if (req.method !== "GET") { res.writeHead(405).end("method not allowed"); return; }
    if (u.pathname === "/api/coord") { // read-only view of the shared queue (coord.db): agents, task states, work per agent
      const dbf = path.join(WORK, "coord.db");
      if (!fs.existsSync(dbf)) { json(res, 200, { tasks: {}, agents: [], byAgent: [], inbox: 0 }); return; }
      const co = new Coord(dbf); try { const now = Date.now(); json(res, 200, { tasks: co.status(), agents: co.agents().map(a => ({ ...a, idleSec: Math.round((now - a.last_seen) / 1000) })), byAgent: co.byAgent() }); } finally { co.close(); } return;
    }
    if (u.pathname === "/api/data") { const { _state, _all, ...sn } = await cached(); json(res, 200, { ...sn, products: sn.products.slice(-100), manualDryRun: process.env.CATALOG_MANUAL_DRYRUN === "1" }); return; }
    if (u.pathname === "/api/list") { const g = (k: string) => u.searchParams.get(k) ?? undefined; json(res, 200, listItems((await index()).all, { tab: g("tab"), q: g("q"), category: g("category"), batch: g("batch"), reason: g("reason"), conf: g("conf"), sort: g("sort"), page: Number(g("page")) || 1, size: Number(g("size")) || 50, requeue: g("requeue") === "1" }, true)); return; }
    if (u.pathname === "/api/product") { const d = await detail(Number(u.searchParams.get("id"))); json(res, d ? 200 : 404, d ?? { error: "няма такъв продукт" }); return; }
    if (u.pathname === "/api/reprocess") {
      const { sn, all } = await index();
      const items = all.filter(item => ["rejected", "draft"].includes(item.status) || item.requeue)
        .sort((a, b) => Number(b.status === "rejected") - Number(a.status === "rejected") || a.id - b.id);
      json(res, 200, { at: sn.at, total: items.length, items });
      return;
    }
    if (u.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page()); return; }
    res.writeHead(404).end("not found");
  } catch (e) { json(res, 500, { error: (e as Error).message }); }
}).listen(PORT, "127.0.0.1", () => console.log(`Dashboard: http://127.0.0.1:${PORT}${process.env.CATALOG_MANUAL_DRYRUN === "1" ? " (ТЕСТОВ РЕЖИМ: записите в базата се връщат назад)" : ""}`));
