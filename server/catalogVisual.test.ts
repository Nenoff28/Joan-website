import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dedupeByImage, localImage, usableFacts, validateResult, type VisualResult } from "../scripts/catalog-content/visual";

const url = "https://shop.example/p/1";
const base = (o: Partial<VisualResult> = {}): VisualResult => ({
  productId: 1, name: "Ръкавици BIKE", imageFile: "a.webp", imageSha256: "h", researchedAt: "2026-11-27", methods: ["Google Lens (качване на файл)"], pagesChecked: 3,
  matches: [{ url, site: "shop.example", verdict: "exact", evidence: ["същ модел ASK-7012", "същата марка BIKE"] }],
  identity: { brand: "BIKE", model: "ASK-7012" }, facts: [{ label: "Материал", value: "агнешка кожа", url, quote: "изработени от агнешка кожа и трико" }],
  unconfirmed: [], contradictions: [], confidence: "high", ...o,
});

describe("visual research results", () => {
  it("accepts a traceable confirmed match and exposes its facts", () => {
    expect(validateResult(base())).toEqual([]);
    expect(usableFacts(base())).toHaveLength(1);
  });
  it("an exact match needs two pieces of identity evidence (same photo is not proof)", () => {
    const r = base({ matches: [{ url, site: "s", verdict: "exact", evidence: ["същата снимка"] }] });
    expect(validateResult(r).join()).toMatch(/2 доказателства/);
    expect(usableFacts(r)).toEqual([]);
  });
  it("probable / similar matches never feed the writer", () => {
    for (const verdict of ["probable", "similar", "none"] as const) expect(usableFacts(base({ matches: [{ url, site: "s", verdict, evidence: ["a", "b"] }] }))).toEqual([]);
  });
  it("a fact must come from an exact-match URL and quote its value", () => {
    expect(usableFacts(base({ facts: [{ label: "Материал", value: "стомана", url, quote: "кожа" }] }))).toEqual([]);
    expect(validateResult(base({ facts: [{ label: "Материал", value: "кожа", url: "https://other.example", quote: "кожа" }] })).join()).toMatch(/не е от потвърдено/);
  });
  it("contradictions block enrichment; text-only search is not reverse image search", () => {
    expect(usableFacts(base({ contradictions: ["тегло 2 кг срещу 3 кг"] }))).toEqual([]);
    expect(validateResult(base({ methods: ["текстово търсене"] })).join()).toMatch(/обратно търсене/);
  });
  it("text-first research: text-only methods are valid with 2 independent hosts and a model/code", () => {
    const two = base({ methods: ["текстово търсене"], matches: [{ url, site: "a", verdict: "exact", evidence: ["модел", "марка"] }, { url: "https://b.example/p", site: "b", verdict: "exact", evidence: ["модел", "размер"] }] });
    expect(validateResult(two)).toEqual([]);
    expect(validateResult({ ...two, identity: { brand: "BIKE" } }).join()).toMatch(/обратно търсене/); // brand alone is not an identity
  });
  it("non-https sources are rejected", () => {
    expect(validateResult(base({ matches: [{ url: "http://x.example", site: "x", verdict: "similar", evidence: [] }] })).join()).toMatch(/https/);
  });
});

describe("queue B helpers", () => {
  it("duplicate images are researched once", () => {
    const q = (productId: number, sha256: string | null) => ({ productId, name: "n", brand: null, why: "w", image: "i", sha256 });
    expect(dedupeByImage([q(1, "a"), q(2, "a"), q(3, "b"), q(4, null)]).map(i => i.dupOf)).toEqual([undefined, 1, undefined, undefined]);
  });
  it("maps the DB image path to the local file, tolerating the .jpg→.webp rename", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vis-")), dir = path.join(root, "client/public/media/catalogue");
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "x.webp"), "i");
    expect(localImage(root, "/manus-storage/catalogue/x.jpg")).toBe(path.join(dir, "x.webp"));
    expect(localImage(root, "/manus-storage/catalogue/missing.jpg")).toBeNull();
    expect(localImage(root, null)).toBeNull();
  });
});

import { independentHosts, worthVisual } from "../scripts/catalog-content/visual";
describe("visual research improvements", () => {
  it("counts independent sites; two language versions of one shop are one site", () => {
    const m = (u: string) => ({ url: u, site: "s", verdict: "exact" as const, evidence: ["a", "b"] });
    expect(independentHosts({ matches: [m("https://www.valerii.com/bg/x"), m("https://valerii.com/en/x")] } as any)).toBe(1);
    expect(independentHosts({ matches: [m("https://hardy.pl/x"), m("https://praktis.bg/x")] } as any)).toBe(2);
  });
  it("skips generic no-brand names without model or size, keeps branded or sized ones", () => {
    expect(worthVisual("Кош за отпадък U-образен", null)).toBe(false);
    expect(worthVisual("Дръжка метална конус", null)).toBe(false);
    expect(worthVisual("Валяк Hardex ПАК 24см", "HARDY")).toBe(true);
    expect(worthVisual("Лист за бичкия 610мм ТОРЕХ", null)).toBe(true);
    expect(worthVisual("Ролетка 5*16 COMPACT CF", null)).toBe(true);
  });
});
