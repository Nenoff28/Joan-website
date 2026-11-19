/**
 * Read-only monitoring page for the catalogue pipeline: corepack pnpm catalog:dashboard  →  http://127.0.0.1:3200
 * Reads .catalog-work (state.json, activity.json, batches/*) and, SELECT-only, slugs from joan_dryrun.
 * GET only; there is no endpoint that writes anything.
 */
import "dotenv/config";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import mysql from "mysql2/promise";
import { currentActivity, readEvents } from "./events";

const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = process.env.CATALOG_WORK_DIR || path.join(ROOT, ".catalog-work"); // override only for demos on a copy of the data
const PORT = Number(process.env.CATALOG_DASHBOARD_PORT ?? 3200);
const SHOP = process.env.CATALOG_SHOP_URL ?? "http://localhost:3100";
const rj = <T,>(f: string, d: T): T => { try { return JSON.parse(fs.readFileSync(f, "utf8")) as T; } catch { return d; } };

async function slugs(ids: number[]): Promise<Record<number, string>> {
  const raw = process.env.CATALOG_READONLY_DATABASE_URL;
  if (!raw || !ids.length) return {};
  const url = new URL(raw);
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return {};
  url.pathname = "/joan_dryrun"; // never joan_local
  let conn;
  try {
    conn = await mysql.createConnection({ uri: url.toString(), charset: "utf8mb4" });
    await conn.query("SET SESSION TRANSACTION READ ONLY");
    const [r] = (await conn.query("SELECT id, slug FROM catalogue_products WHERE id IN (?)", [ids])) as any;
    return Object.fromEntries(r.map((x: any) => [x.id, x.slug]));
  } catch { return {}; } finally { await conn?.end().catch(() => {}); }
}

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
  const sl = await slugs(products.map(p => p.productId));
  for (const p of products) p.url = sl[p.productId] ? `${SHOP}/product/${sl[p.productId]}` : null;
  return { at: new Date().toISOString(), activity: currentActivity(readEvents(WORK), Date.now(), pidAlive), events: readEvents(WORK, 40).reverse(), batches, products };
}

const page = () => fs.readFileSync(path.join(import.meta.dirname, "dashboard.html"), "utf8");
http.createServer(async (req, res) => {
  if (req.method !== "GET") { res.writeHead(405).end("read-only"); return; }
  if (req.url === "/api/data") { res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(await snapshot())); return; }
  if (req.url === "/" || req.url?.startsWith("/?")) { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page()); return; }
  res.writeHead(404).end("not found");
}).listen(PORT, "127.0.0.1", () => console.log(`Dashboard (само за четене): http://127.0.0.1:${PORT}`));
