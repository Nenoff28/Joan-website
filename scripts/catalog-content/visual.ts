/**
 * Visual research (queue B): pure helpers — no network, no DB, never touches state.json.
 * Flow: image → reverse image search (Google Lens through Claude in Chrome, agent-driven) → product pages → identity check → facts.
 * Everything the agent finds is stored as one JSON per product (.catalog-work/visual/results/<id>.json, schema = VisualResult),
 * keyed by image hash in cache.jsonl, so identical images are researched once. Only facts of a CONFIRMED exact match reach the writer.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type Verdict = "exact" | "probable" | "similar" | "none"; // confirmed exact / probable / visually similar but different / unidentified
export type Match = { url: string; site: string; verdict: Verdict; evidence: string[]; imageSimilar?: boolean };
export type VFact = { label: string; value: string; url: string; quote: string };
export type VisualResult = {
  productId: number; name: string; imageFile: string; imageSha256: string; researchedAt: string;
  methods: string[]; pagesChecked: number; matches: Match[];
  identity: { brand?: string; model?: string; catalogNo?: string; barcode?: string };
  facts: VFact[]; unconfirmed: string[]; contradictions: string[];
  confidence: "high" | "medium" | "low" | "none"; notes?: string;
};

/** DB path "/manus-storage/catalogue/x.jpg" → local file client/public/media/catalogue/x.(jpg|webp|png). Null when the file is not on disk. */
export function localImage(root: string, imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null;
  const rel = imageUrl.replace(/^\/manus-storage\//, "media/").replace(/^\/+/, "");
  const base = path.join(root, "client", "public", rel);
  const stem = base.replace(/\.[a-z0-9]+$/i, "");
  return [base, `${stem}.webp`, `${stem}.jpg`, `${stem}.png`].find(f => fs.existsSync(f)) ?? null;
}
export const sha256File = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Structural validation of an agent result: rejects what cannot be traced or contradicts itself. */
export function validateResult(r: VisualResult): string[] {
  const e: string[] = [];
  if (!r.productId || !r.imageSha256) e.push("липсва productId или хеш на снимката");
  if (!Array.isArray(r.methods) || !r.methods.length) e.push("липсва метод на търсене");
  const textOk = independentHosts(r) >= 2 && !!(r.identity?.model || r.identity?.catalogNo || r.identity?.barcode); // text-first research: 2 independent sites + a model/code stands in for the reverse image search
  if (!textOk && !r.methods?.some(m => /lens|bing visual|tineye|google images|yandex/i.test(m)) && r.matches?.some(m => m.verdict === "exact")) e.push("точно съвпадение без реално обратно търсене по изображение");
  for (const m of r.matches ?? []) {
    if (!m.url?.startsWith("https://")) e.push(`съвпадение без https адрес: ${m.url}`);
    if (m.verdict === "exact" && (m.evidence ?? []).length < 2) e.push(`точно съвпадение без поне 2 доказателства за идентичност: ${m.url}`);
  }
  const exact = new Set((r.matches ?? []).filter(m => m.verdict === "exact").map(m => m.url));
  for (const f of r.facts ?? []) if (!exact.has(f.url)) e.push(`факт „${f.label}“ не е от потвърдено точно съвпадение`);
  if ((r.facts?.length ?? 0) && r.confidence === "none") e.push("факти при ниво на увереност „none“");
  return e;
}

/** Facts the writer may use: only from confirmed exact matches, with https URL and a verbatim quote containing the value. */
export function usableFacts(r: VisualResult): VFact[] {
  if (validateResult(r).length || (r.contradictions ?? []).length) return [];
  const exact = new Set(r.matches.filter(m => m.verdict === "exact").map(m => m.url));
  return r.facts.filter(f => exact.has(f.url) && f.label && f.value && f.quote && f.quote.toLocaleLowerCase("bg-BG").includes(f.value.toLocaleLowerCase("bg-BG")));
}

export type QueueB = { productId: number; name: string; brand: string | null; why: string; worth?: boolean; image: string | null; sha256: string | null; dupOf?: number };
/** Queue B without overlaps: one entry per product, and products sharing an image hash are marked as duplicates of the first (researched once). */
export function dedupeByImage(items: QueueB[]): QueueB[] {
  const first = new Map<string, number>();
  return items.map(i => { if (!i.sha256) return i; const f = first.get(i.sha256); if (f === undefined) { first.set(i.sha256, i.productId); return i; } return { ...i, dupOf: f }; });
}

/** Agents on Windows sometimes write paths with a single backslash (invalid JSON escape); repair those and parse. */
export const parseResult = (text: string): VisualResult => JSON.parse(text.replace(/\\(?!["\\/bfnrtu])/g, "/"));

/** Distinct sites behind the confirmed exact matches; the BG and EN pages of one shop (or one distributor) count once. */
export const independentHosts = (r: VisualResult) => new Set(r.matches.filter(m => m.verdict === "exact").map(m => { try { return new URL(m.url).hostname.replace(/^www\./, ""); } catch { return m.url; } })).size;

/** Worth a visual search? Generic names without brand, model or size give Lens only look-alikes (test vt0001: 0 of 7 such products identified). */
export const worthVisual = (name: string, brand: string | null | undefined) => Boolean(brand) || /\b[A-Za-z]{2,}\b/.test(name) || /\d+\s*[хx×*]\s*\d+|\b\d{3,}\b/.test(name);
