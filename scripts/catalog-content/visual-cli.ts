/**
 * Queue B (visual research) commands — separate from cli.ts so the active pipeline is untouched. Never writes state.json or the database.
 *   tsx scripts/catalog-content/visual-cli.ts queue                         → .catalog-work/visual/queue.json (+ counts, no overlaps)
 *   tsx scripts/catalog-content/visual-cli.ts prepare --ids 1,2 --out DIR   → DIR/input.json + DIR/writer.json (source + confirmed visual facts)
 *   tsx scripts/catalog-content/visual-cli.ts validate --dir DIR            → DIR/validation.json (mandatory programmatic validation of DIR/output.json)
 */
import fs from "node:fs";
import path from "node:path";
import { classifySource } from "./classify";
import { makeStore } from "./manual";
import { validateGenerated, type Generated, type SourceProduct } from "./rules";
import { dedupeByImage, localImage, independentHosts, parseResult, sha256File, usableFacts, validateResult, worthVisual, type QueueB, type VisualResult } from "./visual";

const ROOT = process.cwd(), WORK = path.join(ROOT, ".catalog-work"), VIS = path.join(WORK, "visual");
const [command, ...rest] = process.argv.slice(2);
const opt = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const readJson = <T>(f: string, d?: T): T => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : (d as T);
const writeJson = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };
type Q = { productId: number; snapshot: Record<string, string | null>; source: SourceProduct };
const lines = (f: string): Q[] => fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
// current queue first; the pre-refresh queue still holds sources of products that have since become drafts/published
const sources = () => { const m = new Map<number, Q>(); for (const f of ["queue.pre-refresh.jsonl", "queue.jsonl"]) for (const q of lines(path.join(WORK, "audit", f))) m.set(q.productId, q); return m; };

function queue() {
  const state = readJson<{ products: Record<string, { status: string; note?: string }> }>(path.join(WORK, "state.json"), { products: {} }).products;
  const manual = makeStore(WORK).load();
  const items: QueueB[] = [];
  for (const q of sources().values()) {
    const st = state[q.productId], m = manual[q.productId];
    if (m?.approved || st?.status === "imported" || st?.status === "approved") continue;
    const cls = classifySource(q.source).cls;
    let why = "";
    if (!st) why = cls === "researchable" ? "за проучване" : cls === "insufficient" ? "недостатъчно данни" : cls === "conflict" ? "противоречиви данни" : "";
    else if (st.status === "staged_low" && cls !== "sufficient") why = "чернова (недостатъчно данни)";
    else if (["rejected", "validation_failed"].includes(st.status) && (cls !== "sufficient" || /недостатъчно/.test(st.note ?? ""))) why = "отхвърлен (недостатъчно данни)";
    else if (st.status === "input_conflict") why = "противоречиви данни";
    if (!why) continue;
    const file = localImage(ROOT, q.snapshot.imageUrl);
    items.push({ productId: q.productId, name: q.source.name, brand: q.source.brand, why, worth: worthVisual(q.source.name, q.source.brand), image: file ? path.relative(ROOT, file) : null, sha256: file ? sha256File(file) : null });
  }
  const out = dedupeByImage(items), counts: Record<string, number> = {};
  for (const i of out) counts[i.why + (i.dupOf ? " (дублирана снимка)" : "")] = (counts[i.why + (i.dupOf ? " (дублирана снимка)" : "")] ?? 0) + 1;
  writeJson(path.join(VIS, "queue.json"), { at: new Date().toISOString(), total: out.length, uniqueImages: out.filter(i => !i.dupOf && i.sha256).length, noImage: out.filter(i => !i.image).length, counts, items: out });
  console.log(JSON.stringify({ total: out.length, uniqueImages: out.filter(i => !i.dupOf && i.sha256).length, noImage: out.filter(i => !i.image).length, counts }, null, 2));
}

function prepare() {
  const ids = (opt("ids") ?? "").split(",").map(Number).filter(Boolean), out = opt("out");
  if (!ids.length || !out) throw new Error("--ids и --out са задължителни");
  const src = sources(), items: Array<{ productId: number; source: SourceProduct; snapshot: Record<string, string | null> }> = [];
  for (const id of ids) {
    const q = src.get(id); if (!q) { console.log(`${id}: няма източник`); continue; }
    const rf = path.join(opt("results") ?? path.join(VIS, "results"), `${id}.json`); const r = fs.existsSync(rf) ? parseResult(fs.readFileSync(rf, "utf8")) : undefined;
    const facts = r ? usableFacts(r) : [];
    items.push({ productId: id, snapshot: q.snapshot, source: { ...q.source, ...(facts.length ? { research: { facts: facts.map(({ label, value, url }) => ({ label, value, url })) } } : {}) } });
  }
  writeJson(path.join(out, "input.json"), { batchId: path.basename(out), items });
  writeJson(path.join(out, "writer.json"), { batchId: path.basename(out), items: items.map(({ productId, source: s }) => ({ productId, name: s.name, ...(s.brand ? { brand: s.brand } : {}), category: s.category, description: s.description.slice(0, 2000), features: s.features, ...(s.research ? { research: s.research } : {}) })) });
  console.log(`Подготвени ${items.length} продукта в ${out}; с потвърдени факти: ${items.filter(i => i.source.research).length}`);
}

function validate() {
  const dir = opt("dir"); if (!dir) throw new Error("--dir е задължителен");
  const input = readJson<{ items: Array<{ productId: number; source: SourceProduct }> }>(path.join(dir, "input.json"));
  const output = readJson<{ items: Generated[] }>(path.join(dir, "output.json"), { items: [] });
  const by = new Map(output.items.map(g => [Number(g.productId), g]));
  const results = input.items.map(q => { const g = by.get(q.productId); if (!g) return { productId: q.productId, ok: false, errors: ["липсва резултат"], warnings: [] }; const v = validateGenerated(g, q.source); return { productId: q.productId, ok: !v.errors.length, errors: v.errors, warnings: v.warnings }; });
  writeJson(path.join(dir, "validation.json"), { results });
  console.log(`${results.filter(r => r.ok).length} минават, ${results.filter(r => !r.ok).length} отхвърлени програмно`);
}

function checkResults() { // structural check of every agent result file
  const dir = opt("results") ?? path.join(VIS, "results"); let bad = 0, n = 0, ok = 0; const stats: unknown[] = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.endsWith(".json")) : []) { const res = parseResult(fs.readFileSync(path.join(dir, f), "utf8")); const e = validateResult(res); n++; if (!e.length) ok++; stats.push({ id: res.productId, verdicts: res.matches.map(m => m.verdict).join("/") || "-", pages: res.pagesChecked, hosts: independentHosts(res), usableFacts: usableFacts(res).length, confidence: res.confidence }); if (e.length) { bad++; console.log(`${f}: ${e.join("; ")}`); } }
  console.log(`Проверени ${n} резултата, невалидни ${bad}, валидни ${ok}`); console.table(stats);
}

({ queue, prepare, validate, check: checkResults } as Record<string, () => void>)[command]?.() ?? (command in { queue: 1, prepare: 1, validate: 1, check: 1 } || (console.log(fs.readFileSync(import.meta.filename, "utf8").split("*/")[0]), process.exit(1)));
