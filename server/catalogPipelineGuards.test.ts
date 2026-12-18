import { describe, expect, it } from "vitest";
import { acceptFacts, classifySource, poolFilter } from "../scripts/catalog-content/classify";
import { classifyProduct, validateGenerated, type Generated, type SourceProduct } from "../scripts/catalog-content/rules";
import { adoptOrphans, canGenerate, runCheckpointed, setStatus, type ImportLog, type State } from "../scripts/catalog-content/state";

const src = (o: Partial<SourceProduct> = {}): SourceProduct => ({ productId: 1, name: "Свредло Bosch HSS 4.5 мм", brand: "Bosch", sku: "1", category: "Инструменти", description: "Цилиндрично свредло за метал с диаметър 4.5 мм, самоцентриращ връх.", features: [], ...o });
const gen = (o: Partial<Generated> = {}): Generated => ({ productId: 1, description: "Цилиндрично свредло Bosch за метал с диаметър 4.5 мм и самоцентриращ връх.", features: [], seo_title: "Свредло Bosch HSS 4.5 мм", seo_description: "Свредло Bosch HSS за метал с диаметър 4.5 мм.", keywords: "свредло, bosch", source_urls: [], confidence: "висока", ...o });

describe("classify", () => {
  it("separates sufficient / researchable / insufficient / conflict", () => {
    expect(classifySource(src()).cls).toBe("sufficient");
    expect(classifySource(src({ description: "", features: [] })).cls).toBe("researchable"); // brand + size in the name
    expect(classifySource(src({ name: "Кош", brand: null, description: "", features: [] })).cls).toBe("insufficient");
    expect(classifySource(src({ name: "Плоча 10х250х315", description: "Плоча 8х150х315" })).cls).toBe("conflict");
  });
  it("a description that only repeats the name is not information (b0049 regression)", () => {
    const name = "Дръжка за гребло раздвижено 22 зъба L120Ф28 1 качество";
    expect(classifySource(src({ name, brand: null, description: name, features: ["Модел: 1"] })).cls).toBe("researchable");
  });
  it("identity-only features do not make a product sufficient", () => {
    expect(classifySource(src({ name: "Кош", brand: null, description: "", features: ["Модел: 123", "Вътрешен код: 9"] })).cls).toBe("insufficient");
  });
});

describe("batch pool filtering", () => {
  const q = (productId: number, s: Partial<SourceProduct>) => ({ productId, source: src({ productId, ...s }) });
  const pool = [q(1, {}), q(2, { description: "" }), q(3, { name: "Кош", brand: null, description: "" }), q(4, {}), q(5, {})];
  it("takes only the wanted classes and drops products a human approved or rejected in the dashboard", () => {
    const manual = { 4: { approved: { at: "x" } }, 5: { rejected: { at: "x" } } };
    expect(poolFilter(pool, ["sufficient"], manual).map(x => x.productId)).toEqual([1]);
    expect(poolFilter(pool, ["sufficient", "researchable"], {}).map(x => x.productId)).toEqual([1, 2, 4, 5]);
  });
  it("a manual re-queue makes a rejected product eligible again, but not an approved one", () => {
    expect(poolFilter(pool, ["sufficient"], { 5: { rejected: {}, requeue: {} }, 4: { approved: {}, requeue: {} } }).map(x => x.productId)).toEqual([1, 5]);
  });
});

describe("research-merge fact acceptance", () => {
  it("requires https, a quote, and the value inside the quote", () => {
    const ok = { label: "Материал", value: "Неръждаема стомана", url: "https://x.example/p", quote: "изработен от неръждаема стомана" };
    expect(acceptFacts([ok, { ...ok, url: "http://x.example" }, { ...ok, quote: "" }, { ...ok, value: "алуминий" }])).toEqual([ok]);
  });
});

describe("mandatory programmatic validation", () => {
  it.each(["Според описанието продуктът се монтира лесно.", "Размер, посочен в наименованието, е 4.5 мм.", "Свредло с размер, определен като 4.5 мм, и обозначение при която е посочена стойност."])("rejects meta phrase: %s", d => {
    expect(validateGenerated(gen({ description: d }), src()).errors.length).toBeGreaterThan(0);
  });
  it("rejects a description that only repeats the name, but allows a short true one", () => {
    expect(validateGenerated(gen({ description: "Свредло Bosch HSS 4.5 мм" }), src()).errors.join()).toMatch(/извън името|под 25|копие на името/);
    expect(validateGenerated(gen(), src()).errors).toEqual([]);
    expect(validateGenerated(gen({ description: "Свредло за метал, диаметър 4.5 мм." }), src()).errors).toEqual([]);
  });
  it("source_urls only from researched facts", () => {
    expect(validateGenerated(gen({ source_urls: ["https://x.example"] }), src()).errors.join()).toMatch(/source_urls/);
    const withFact = src({ research: { facts: [{ label: "Материал", value: "стомана", url: "https://x.example" }] } });
    expect(validateGenerated(gen({ source_urls: ["https://x.example"] }), withFact).errors.join()).not.toMatch(/source_urls/);
  });
});

describe("manual approval protection and resume", () => {
  it("a manually approved (aiStatus published) or admin-edited product is never eligible for import", () => {
    const base = { isArchived: 0, isActive: 1, categoryId: 5, description: "x", featuresJson: "[]", sku: "1", legacyMetaDescriptionBg: "", legacyMetaTitleBg: "", name: "n" } as any;
    const ctx = { categories: new Map([[5, { id: 5, isActive: 1, isArchived: 0 } as any]]), bathIds: new Set<number>(), bathNamedIds: new Set<number>(), linkedCategoryIds: [], aiStatus: "published", manuallyEdited: false };
    expect(classifyProduct(base, ctx)).toMatchObject({ eligible: false });
    expect(classifyProduct(base, { ...ctx, aiStatus: null, manuallyEdited: true })).toMatchObject({ eligible: false });
  });
  it("an interrupted run resumes without redoing finished products and rejected ones stay retryable only twice", async () => {
    const log: ImportLog = { results: {} }, state: State = { products: {} }; const seen: number[] = [];
    const run = (ids: number[], boomAt?: number) => runCheckpointed(ids, id => id, log, async id => { if (id === boomAt) throw new Error("стоп"); seen.push(id); setStatus(state, id, { status: "imported" }); log.results[id] = { result: "imported", at: "t" }; }, () => {});
    await run([1, 2, 3], 3).catch(() => {});
    seen.length = 0; await run([1, 2, 3]);
    expect(seen).toEqual([3]);
    expect(canGenerate({ status: "rejected", attempts: 2 } as any, 2)).toBe(false);
    expect(adoptOrphans({ products: {} }, [], "t")).toEqual([]);
  });
});
