import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { classifySections, validateSections, sizeConflict, identityConflict, quantities, headerUnitValues, type SourceProduct } from "../scripts/catalog-content/rules";

const p = (name: string, description: string, features: unknown[] = []) => ({ name, description, featuresJson: JSON.stringify(features), sku: "1" });
const DELIVERY = "Default:Доставка:Описание на доставка:СРОК НА ДОСТАВКА: Всяка доставка от Онлайн магазин ЖОАН е Експресна!";

describe("classifySections", () => {
  it("READY: real description + structured specs", () => {
    expect(classifySections(p("Лампа LED 12W", "LED лампа с неутрална светлина за дома.", ["Мощност: 12 W", "Цокъл: E27"])).cls).toBe("READY");
  });
  it("RESTRUCTURE: facts only in the description", () => {
    expect(classifySections(p("Пръскачка 16л", "Акумулаторна гръбна пръскачка с обем 16 л и мощност 35W. Има две степени.", ["Модел: 1"])).cls).toBe("RESTRUCTURE");
  });
  it("legacy delivery/option rows are not specs, and are flagged", () => {
    const c = classifySections(p("Перфоратор 800W", "Перфоратор за ударно пробиване в бетон и тухли с мощност 800 W.", ["Модел: 3033", DELIVERY, "radio:Размер:M:+0.0000:0:1:"]));
    expect(c.cls).toBe("RESTRUCTURE");
    expect(c.legacyOptions).toBe(true);
  });
  it("PARTIAL: description ok, no specs and no facts to move", () => {
    expect(classifySections(p("Пистолет за лепене BOSCH PKP 18 E", "Пистолет за лепене с топящо се лепило. Служи за залепване на чисти и сухи повърхности.", ["Модел: 3199"])).cls).toBe("PARTIAL");
  });
  it("generic 'Характеристика' rows do not count as structured specs", () => {
    expect(classifySections(p("Четка", "Плоска четка за боядисване на стени и тавани.", ["Характеристика: мека"])).cls).toBe("PARTIAL");
  });
  it("EMPTY: no description beyond the name, specs exist", () => {
    expect(classifySections(p("Ключ гаечен 12х13", "Ключ гаечен 12х13", ["Материал: CrV стомана"])).cls).toBe("EMPTY");
  });
  it("RESEARCH: nothing but the name", () => {
    expect(classifySections(p("Телескоп алуминиев 2м", "", [])).cls).toBe("RESEARCH");
  });
  it("REVIEW only for a real size conflict, not a unit change", () => {
    expect(sizeConflict("Пано 70*70*0,6", "Размер 70 х 70 см, дебелина 6 мм.")).toBeNull();
    expect(sizeConflict("Мрежа 4х75 м", "Мрежа с размер 5 х 50 м.")).not.toBeNull();
  });
  it("READY sample misses: spec heading, sentences in specs, repeated sentence", () => {
    expect(classifySections(p("Скеле", "Технически характеристики Работна височина 7 m ( A ) Размер на платформата.", ["Работна височина: 7 м", "Тегло: 84 кг"])).cls).toBe("RESTRUCTURE");
    expect(classifySections(p("Кореселин 1л", "Разредител за нитроцелулозни бои и лакове.", ["Опаковка: 1 л", "Характеристика: Отлично почиства бояджийски пистолети и инструменти"])).cls).toBe("RESTRUCTURE");
    expect(classifySections(p("Пистолет за силикон", "Пистолет от PVC. Служи за полагане на силикони и лепила. Служи за полагане на силикони и лепила.", ["Материал: PVC"])).cls).toBe("RESTRUCTURE");
  });
  it("description that is a parameter list is RESTRUCTURE even with specs", () => {
    expect(classifySections(p("Скеле KRAUSE", "Технически характеристики Работна височина 7 m Височина на площадката 5 m Височина на скелето 6 m Тегло 120 кг", ["Материал: Алуминий", "Работна височина: 7 м"])).cls).toBe("RESTRUCTURE");
  });
});

describe("validateSections", () => {
  const src: SourceProduct = { productId: 1, name: "Акумулаторна пръскачка 16л. PREMIUM", brand: "Premium", sku: null, category: "Градина", description: "Акумулаторна гръбна пръскачка Premium с обем 16 л и мощност 35W. Има две степени на пръскане.", features: [] };
  const ok = { productId: 1, description: "Акумулаторна гръбна пръскачка Premium за пръскане в градината. Има две степени на пръскане.", features: ["Обем: 16 л", "Мощност: 35 W"], confidence: "висока" };
  it("accepts a clean split", () => expect(validateSections(ok, src).errors).toEqual([]));
  it("rejects invented numbers", () => expect(validateSections({ ...ok, features: [...ok.features, "Тегло: 4 кг"] }, src).errors.join()).toMatch(/4/));
  it("lost information: error without a reason, reviewer warning with one", () => {
    expect(validateSections({ ...ok, features: ["Обем: 16 л"] }, src).errors.join()).toMatch(/загубени.*35/);
    const r = validateSections({ ...ok, features: ["Обем: 16 л"], dropped: [{ value: "35W", reason: "мощността е на друг модел" }] }, src);
    expect(r.errors).toEqual([]); expect(r.warnings.join()).toMatch(/35W/);
  });
  it("rejects heavy duplication between the sections", () => {
    const s = { ...src, description: src.description + " Тегло 4 кг.", features: [] };
    const g = { ...ok, description: "Пръскачка с обем 16 л, мощност 35 W и тегло 4 кг. Има две степени на пръскане.", features: ["Обем: 16 л", "Мощност: 35 W", "Тегло: 4 кг"] };
    expect(validateSections(g, s).errors.join()).toMatch(/дублира/);
  });
  it("warranty only when the source has it", () => {
    expect(validateSections({ ...ok, features: [...ok.features, "Гаранция: 2 години"] }, src).errors.join()).toMatch(/гаранци/i);
    expect(validateSections({ ...ok, features: [...ok.features, "Гаранция: 2 години"] }, { ...src, description: src.description + " Гаранция 2 години." }).errors).toEqual([]);
  });
  it("never leaves the description empty and no minimum length otherwise", () => {
    expect(validateSections({ ...ok, description: "" }, src).errors.join()).toMatch(/празно/);
    expect(validateSections({ ...ok, description: "Гръбна пръскачка с две степени на пръскане." }, src).errors).toEqual([]);
  });
});

describe("sectionsStats (dashboard)", () => {
  it("partitions products once; approved thin products count as done with limited data", async () => {
    const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
    const { sectionsStats } = await import("../scripts/catalog-content/sections");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "sections-"));
    fs.mkdirSync(path.join(work, "s0001"));
    fs.writeFileSync(path.join(work, "s0001", "import.json"), JSON.stringify({ results: { 2: { result: "accepted-unchanged" }, 3: { result: "skipped" }, 5: { result: "imported" } } }));
    const cat = (id: number, slug: string, parentId: number | null = null) => ({ id, name: slug, slug, parentId, legacyCategoryId: null, legacyParentCategoryId: null, isActive: 1, isArchived: 0 });
    const row = (id: number, categoryId: number, name: string, description: string, features: string[]) => ({ id, categoryId, name, sku: null, brand: null, description, featuresJson: JSON.stringify(features), isActive: 1, isArchived: 0 });
    const rows = [
      row(1, 1, "Лампа LED", "LED лампа с неутрална светлина за дома.", ["Мощност: 12 W"]),
      row(2, 1, "Ключ гарга 3,4", "Ключ гарга 3,4", []),
      row(3, 1, "Пръскачка", "Гръбна пръскачка с обем 16 л за градината.", []),
      row(4, 2, "Смесител", "", []),
      row(5, 1, "Ръкавици", "Ръкавици от латекс с дължина 31 см за домакинството.", []), // still RESTRUCTURE although "imported": never counted as ready
    ];
    const s = sectionsStats(rows as any, [cat(1, "tools"), cat(2, "banya")] as any, new Map(), work);
    expect(s.total).toBe(5); // Bath included, and shown as a subset
    expect(s.bath.total).toBe(1);
    expect(s.limited).toBe(1);
    expect(s.counts.RESTRUCTURE).toBe(2); // 3 (16 л not structured, skipped) and 5 (imported, problem left)
    expect(s.counts.READY + s.limited + s.counts.RESTRUCTURE + s.counts.PARTIAL + s.counts.EMPTY + s.counts.RESEARCH + s.counts.REVIEW).toBe(5);
    expect(s.remaining).toBe(3);
    expect(s.imported).toBe(1); // only really written products, not accepted-unchanged
    expect(s.unchanged).toBe(1);
  });
});

describe("QA 2026-12-18 findings", () => {
  const bolter = "Вложка дванадесетостенна 1/2” 14мм Cr-V XG53069 - BOLTER. Изполвай качествения инструмент от BOLTER и работи професионално.";
  it("brand conflict МТХ (name) vs BOLTER (description) → REVIEW; compatible brands are not a conflict", () => {
    expect(classifySections({ name: "Вложка 1/2 14мм 12-стенна хром МТХ", description: bolter, featuresJson: "[]", sku: "1" }).cls).toBe("REVIEW");
    expect(identityConflict("Диск PREMIUM 125мм", null, "Диск за ъглошлайф, съвместим с BOSCH и MAKITA.")).toBeNull();
    expect(identityConflict("Ключ гарга PREMIUM", "Premium", "Ключ гарга от PREMIUM.")).toBeNull();
  });
  it("validator rejects output that keeps the unresolved brand conflict", () => {
    const s: SourceProduct = { productId: 65009, name: "Вложка 1/2 14мм 12-стенна хром МТХ", brand: null, sku: null, category: "", description: bolter, features: [] };
    expect(validateSections({ productId: 65009, description: "Дванадесетостенна вложка 1/2” от BOLTER с каталожен номер XG53069.", features: ["Размер: 14 мм", "Материал: Cr-V"], confidence: "висока" }, s).errors.join()).toMatch(/идентичността/);
  });
  const lak: SourceProduct = { productId: 2, name: "Лак за дърво", brand: null, sku: null, category: "", description: "Безцветен лак за дърво в опаковка 400 мл. Дължина на четката 1000 мм.", features: ["Тегло: 0.400000"] };
  const base = { productId: 2, description: "Безцветен лак за защита на дърво.", confidence: "висока" };
  it("units: 400 мл ≠ 400 кг; 1000 мм = 1 м is a valid normalisation", () => {
    expect(validateSections({ ...base, features: ["Опаковка: 400 кг", "Дължина на четката: 1 м"], dropped: [{ value: "0.400000", reason: "без мерна единица" }] }, lak).errors.join()).toMatch(/400 кг/);
    expect(validateSections({ ...base, features: ["Опаковка: 400 мл", "Дължина на четката: 1 м"], dropped: [{ value: "0.400000", reason: "без мерна единица" }] }, lak).errors).toEqual([]);
  });
  it("a unit in the source label grounds the value (L, [mm]: 38 → 38 мм)", () => {
    const s: SourceProduct = { productId: 3, name: "Вложка 9мм", brand: null, sku: null, category: "", description: "Вложка за тресчотка.", features: ["L, [mm]: 38", "Тегло: 0,056 kg"] };
    expect(validateSections({ productId: 3, description: "Вложка за тресчотка.", features: ["Дължина: 38 мм", "Тегло: 56 г"], confidence: "висока" }, s).errors).toEqual([]);
    expect(validateSections({ productId: 3, description: "Вложка за тресчотка.", features: ["Дължина: 38 см", "Тегло: 56 г"], confidence: "висока" }, s).errors.join()).toMatch(/38 см/);
  });
  it("invented material and unit-less weight turned into kg are rejected", () => {
    const e = validateSections({ ...base, features: ["Опаковка: 400 мл", "Дължина на четката: 1000 мм", "Материал: титан", "Тегло: 0,4 кг"] }, lak).errors.join();
    expect(e).toMatch(/титан/); expect(e).toMatch(/0,4 кг/);
  });
  it("unchanged RESTRUCTURE output is not accepted (60069: known 31 см must be structured)", () => {
    const s: SourceProduct = { productId: 60069, name: "Ръкавици STARLING", brand: "Бултекс 99", sku: null, category: "", description: "Санитарни ръкавици STARLING с дължина 31 см, изработени от латекс.", features: [] };
    expect(validateSections({ productId: 60069, description: s.description, features: [], confidence: "висока" }, s).errors.join()).toMatch(/проблемът остава/);
    expect(validateSections({ productId: 60069, description: "Санитарни ръкавици STARLING от латекс.", features: ["Дължина: 31 см", "Материал: латекс"], confidence: "висока" }, s).errors).toEqual([]);
  });
  it("company text instead of a product description → RESTRUCTURE; a short real description stays READY", () => {
    expect(classifySections(p("Отвертка C-PLUS 3.0x100", "Ceta Form е 30-годишният специализиран производител на ръчни инструменти. Продуктовата гама на фирмата включва 1500 продукта.", ["Дължина: 100 мм"])).cls).toBe("RESTRUCTURE");
    expect(classifySections(p("Отвертка C-PLUS 3.0x100", "Шлицова отвертка с изолирана дръжка за електротехници.", ["Дължина: 100 мм"])).cls).toBe("READY");
  });
});

describe("QA 2026-12-21: semantics and identifiers", () => {
  const src = (name: string, description: string): SourceProduct => ({ productId: 1, name, brand: null, sku: null, category: "", description, features: [] });
  const out = (description: string, features: string[]) => ({ productId: 1, description, features, confidence: "висока" });
  const spray = src("Спрей VERY WELL 3002 тъмно червен", "Акрилна боя в спрей. Разфасовка 400 мл. Размер 6.8x6.8x19.3 см.");
  const lak = src("Емайллак Марсел RAL3020 Червен - 0,650л", "Емайллак за метал и дърво. Цветове: RAL 1015, RAL 3020, RAL 9005.");
  const chuk = src("Чук с дървена дръжка 800гр. PREMIUM", "Чук с дървена дръжка, тегло 800 гр. и дължина 350 мм.");
  it("69458: 400 мл → 400 мг is rejected; 400 мл = 0,4 л is accepted", () => {
    expect(validateSections(out("Акрилна боя в спрей.", ["Разфасовка: 400 мг", "Размер: 6.8x6.8x19.3 см"]), spray).errors.join()).toMatch(/400 мг/);
    expect(validateSections(out("Акрилна боя в спрей.", ["Обем: 0,4 л", "Размер: 6.8x6.8x19.3 см"]), spray).errors).toEqual([]);
  });
  it("69659: RAL of the name only (RAL 3020 → RAL 1015 rejected)", () => {
    expect(validateSections(out("Червен емайллак за метал и дърво.", ["Цвят: RAL 1015", "Обем: 0,650 л"], ), lak).errors.join()).toMatch(/RAL1015/);
    expect(validateSections({ ...out("Червен емайллак за метал и дърво.", ["Цвят: червен RAL 3020", "Обем: 650 мл"]), dropped: [{ value: "RAL 1015, RAL 9005", reason: "други цветови варианти" }] }, lak).errors).toEqual([]);
  });
  it("65037: тегло in mm / дължина in g are rejected; 0,8 кг and 35 см are fine", () => {
    const e = validateSections(out("Чук с дървена дръжка.", ["Тегло: 350 мм", "Дължина: 800 гр"]), chuk).errors.join();
    expect(e).toMatch(/Тегло ≠ L/); expect(e).toMatch(/Дължина ≠ M/);
    expect(validateSections(out("Чук с дървена дръжка.", ["Тегло: 0,8 кг", "Дължина: 35 см"]), chuk).errors).toEqual([]);
  });
  it("unknown labels and unitless values are not over-checked; area units work", () => {
    const s = src("Гранитогрес 33x33", "Гранитогрес 33x33 см, 1,5 м² в кутия, клас PEI 4.");
    expect(validateSections(out("Гранитогрес за под.", ["Размер: 33x33 см", "Площ в кутия: 1,5 м²", "Клас PEI: 4"]), s).errors).toEqual([]);
    expect(validateSections(out("Гранитогрес за под.", ["Размер: 33x33 см", "Площ в кутия: 1,5 м"]), s).errors.join()).toMatch(/Площ/);
  });
  it("65009: the program gate blocks an unresolved REVIEW even with a valid reviewer approval", async () => {
    const { programCheck } = await import("../scripts/catalog-content/sections");
    const s = src("Вложка 1/2 14мм 12-стенна хром МТХ", "Вложка 1/2” 14мм Cr-V XG53069 - BOLTER");
    const r = programCheck(out("Дванадесетостенна вложка 1/2” с каталожен номер XG53069.", ["Размер: 14 мм", "Материал: Cr-V"]), s, { cls: "REVIEW", reasons: ["марка"] }, {});
    expect(r.errors.join()).toMatch(/REVIEW/);
  });
  it("--from-backup: the archived text does not resolve a REVIEW conflict (65009 МТХ/BOLTER), in validate and import", async () => {
    const { programCheck } = await import("../scripts/catalog-content/sections");
    const backup = { label: "Оригинален текст на артикула", value: "Вложка 1/2” 14мм Cr-V XG53069 - BOLTER", url: "joan_local:catalogue_product_ai_backups/productId=65009" };
    const s = { ...src("Вложка 1/2 14мм 12-стенна хром МТХ", "Вложка 1/2” 14мм Cr-V XG53069 - BOLTER"), research: { facts: [backup] } };
    const g = out("Дванадесетостенна вложка 1/2” с каталожен номер XG53069.", ["Размер: 14 мм", "Материал: Cr-V"]);
    expect(programCheck(g, s, { cls: "REVIEW", reasons: ["марка"] }, {}).errors.join()).toMatch(/REVIEW/);
    // A flat fact has no evidence binding this page to the item.
    const ext = { ...s, research: { facts: [backup, { label: "Марка", value: "BOLTER", url: "https://example.com/xg53069" }] } };
    expect(programCheck(g, ext, { cls: "REVIEW", reasons: ["марка"] }, {}).errors.join()).toMatch(/REVIEW/);
  });
  it("--from-backup restoration without a conflict still passes (65117/68338 case)", async () => {
    const { programCheck } = await import("../scripts/catalog-content/sections");
    const s = { ...src("Гранитогрес 33x33", "Гранитогрес 33x33 см, 1,5 м² в кутия."), research: { facts: [{ label: "Оригинален текст на артикула", value: "Гранитогрес 33x33 см, 1,5 м² в кутия, клас PEI 4.", url: "joan_local:catalogue_product_ai_backups/productId=1" }] } };
    expect(programCheck(out("Гранитогрес за под.", ["Размер: 33x33 см", "Площ в кутия: 1,5 м²", "Клас PEI: 4"]), s, { cls: "READY", reasons: [] }, {}).errors).toEqual([]);
  });
});

describe("sections REVIEW: validate and dry-run importer", () => {
  const socket = { id: 65009, name: "Вложка 1/2 14мм 12-стенна хром МТХ", description: "Вложка 1/2” 14мм Cr-V XG53069 - BOLTER", featuresJson: "[]" };
  const panel = { id: 2, name: "Пано 10x20 см МТХ", description: "Пано 15x25 см за стена.", featuresJson: "[]" };
  const both = { ...panel, description: "Пано 15x25 см за стена - BOLTER" };
  const tile = { id: 65117, name: "Гранитогрес 33x33", description: "Гранитогрес за облицоване на подове в помещения.", featuresJson: '["Размер: 33x33 см","Площ в кутия: 1,5 м²"]' };
  const brand = { label: "Марка", value: "MTX" }, size = { label: "Размер", value: "10x20 см" }, mm = { label: "Размер", value: "14 мм" };
  let work: string;
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it.each([
    { test: "65009 backup", product: socket, backup: true },
    { test: "65009 allow-ready", product: socket, allow: true },
    { test: "65009 both flags", product: socket, backup: true, allow: true },
    { test: "65009 unrelated size", product: socket, facts: [mm] },
    { test: "65009 both flags + unrelated size", product: socket, backup: true, allow: true, facts: [mm] },
    { test: "65117 legitimate restore", product: tile, backup: true, allow: true, pass: true },
    { test: "65009 confirmed МТХ", product: socket, facts: [brand], pass: true },
    { test: "65009 identity evidence removed after approval", product: socket, facts: [brand], stripProof: true },
    { test: "65009 code missing on cited page", product: socket, facts: [brand], pageCode: "143090" },
    { test: "65009 brand is only a substring of the quote", product: socket, facts: [brand], quote: "Марка: MTXPRO" },
    { test: "65009 compatibility is not a maker", product: socket, facts: [brand], quote: "Съвместим с MTX" },
    { test: "65009 wrong article", product: socket, facts: [brand], code: "143090" },
    { test: "65009 misfiled research", product: socket, facts: [brand], researchId: 99 },
    { test: "65009 conflicting brand", product: socket, facts: [{ ...brand, value: "BOLTER" }] },
    { test: "brand cannot resolve size", product: panel, facts: [brand] },
    { test: "wrong unit", product: panel, facts: [{ ...size, value: "10x20 мм" }] },
    { test: "package size is not product size", product: panel, facts: [size], quote: "Размер на опаковката: 10x20 см" },
    { test: "equivalent dimensions", product: panel, facts: [{ ...size, value: "100 × 200 mm" }], pass: true },
    { test: "only brand resolved", product: both, facts: [brand] },
    { test: "only size resolved", product: both, facts: [size] },
    { test: "both conflicts resolved", product: both, facts: [brand, size], pass: true },
  ])("$test", async ({ product, facts = [], backup, allow, pass = false, code = "14309", pageCode = code, researchId, stripProof, quote }) => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "joan-review-"));
    vi.stubEnv("SECTIONS_WORK", work).stubEnv("SECTIONS_DB", "joan_dryrun");
    for (const key of ["DATABASE_URL", "CATALOG_READONLY_DATABASE_URL"]) vi.stubEnv(key, "mysql://fixture@127.0.0.1:1/joan_dryrun");
    vi.resetModules();
    vi.spyOn(await import("../scripts/catalog-content/events"), "emit").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { run, contentHash } = await import("../scripts/catalog-content/sections");
    const { id, name } = product;
    const row = { ...product, sku: "14309", brand: null, categoryId: 1, isActive: 1, isArchived: 0 };
    const original = product === tile ? "Гранитогрес 33x33 см, 1,5 м² в кутия, клас PEI 4." : row.description;
    let updates = 0;
    const query = async (sql: string, args: string[]) => {
      if (sql.includes("GET_LOCK")) return [[{ got: 1 }]];
      if (sql.includes("FROM catalogue_categories")) return [[{ id: 1, name: "Стоки", isActive: 1 }, { id: 4, name: "Баня", slug: "banya" }]];
      if (sql.includes("FROM catalogue_product_ai_backups")) return [[{ description: original }]];
      if (sql.includes("FROM catalogue_products p LEFT JOIN") || sql.startsWith("SELECT * FROM catalogue_products WHERE")) return [[{ ...row }]];
      if (sql.startsWith("UPDATE catalogue_products SET")) {
        updates++; [row.description, row.featuresJson] = args;
        return [{ affectedRows: 1 }];
      }
      if (/^(SET SESSION|SELECT RELEASE_LOCK|SELECT DISTINCT brand|INSERT IGNORE INTO catalogue_product_ai_backups)|FROM (catalogue_product_ai_content|catalogue_product_category_links|promotion_campaign_products)/.test(sql)) return [[]];
      throw new Error(sql);
    };
    vi.spyOn(mysql, "createConnection").mockResolvedValue({ query, beginTransaction: vi.fn(), rollback: async () => {}, end: vi.fn() } as unknown as mysql.Connection);
    const args = ["batch", "--ids", String(id)];
    if (backup) args.push("--from-backup");
    if (allow) args.push("--allow-ready", String(id));
    if (facts.length) {
      const url = "https://example.org/item";
      fs.writeFileSync(path.join(work, id + ".json"), JSON.stringify({
        productId: researchId ?? id, name, methods: ["Google Lens"], imageSha256: "0".repeat(64), confidence: "high",
        identity: { catalogNo: code }, matches: [{ url, verdict: "exact", evidence: ["Код " + pageCode, name] }],
        facts: facts.map(f => ({ ...f, url, quote: quote ?? f.label + ": " + f.value })), contradictions: [],
      }));
      args.push("--research", work);
    }
    await run(args);
    const file = (key: string) => path.join(work, "s0001", key + ".json");
    const read = (key: string) => JSON.parse(fs.readFileSync(file(key), "utf8"));
    const g = { productId: id, confidence: "висока", ...(product === tile
      ? { description: row.description, features: [...JSON.parse(row.featuresJson), "Клас PEI: 4"] }
      : product === socket
        ? { description: "Дванадесетостенна вложка 1/2” за крепежни елементи.", features: ["Размер: 14 мм", "Материал: Cr-V"], dropped: [{ value: "XG53069", reason: "Код на друга марка" }] }
        : { description: "Пано за монтаж върху стена.", features: ["Размер: 10x20 см"], dropped: [{ value: "15x25 см", reason: "Противоречив размер" }] }) };
    fs.writeFileSync(file("output"), JSON.stringify({ items: [g] }));
    await run(["validate", "s0001"]);
    const input = read("input");
    if (product === both) expect(input.items[0].reasons).toHaveLength(2);
    // Force a valid approval even when validation failed. Import must independently refuse.
    fs.writeFileSync(file("review"), JSON.stringify({ decisions: [{ productId: id, decision: "approve", contentHash: contentHash(g) }] }));
    if (stripProof) {
      delete input.items[0].source.evidence;
      fs.writeFileSync(file("input"), JSON.stringify(input));
    }
    await run(["import", "s0001"]);
    const validation = read("validation").results[0], result = read("import.dryrun").results[id];
    expect(validation.errors.join(), JSON.stringify(result)).toMatch(pass || stripProof ? /^$/ : /REVIEW/);
    expect(result.result, result.detail).toBe(pass ? "would-import" : "skipped");
    if (!pass) expect(result.detail).toMatch(/REVIEW/);
    expect(updates).toBe(pass ? 1 : 0);
  });
});

describe("sections: broken unit spacing in source", () => {
  it("reads '15 m 2 /л' as the same quantity as '15 m2/л'", () => {
    const [a] = quantities("разход - около 15 m 2 /л. за един слой");
    const [b] = quantities("Разход: около 15 m2/л за един слой");
    expect(a.dim).toBe(b.dim);
    expect(a.base).toBe(b.base);
  });
});

describe("sections: units in table headers (QA s0094)", () => {
  it("applies a header unit to the value after it", () => {
    expect(headerUnitValues("Дебит (l/h) 500")).toEqual(["500 l/h"]);
    expect(headerUnitValues("Работно налягане (bar/MPa) 150 / 15")).toEqual(["150 bar", "15 MPa"]);
    expect(headerUnitValues("Тегло [kg] 33")).toEqual(["33 kg"]);
    expect(headerUnitValues("ШИРИНА (см) 20")).toEqual(["20 см"]);
    expect(headerUnitValues("Работна височина (mm): -11 - +5")).toEqual(["-11 - +5 mm"]);
    expect(headerUnitValues("Разход кг/м2: 2,0 - 3,6")).toEqual(["2,0 - 3,6 кг/м2"]);
    expect(headerUnitValues("Обикновен текст без единица")).toEqual([]);
  });
  it("a table-header value passes validation; an invented one still fails", () => {
    const src = { name: "Водоструйка K 5", brand: "Kärcher", category: "Водоструйки", description: "Водоструйка за почистване.\nДебит (l/h) 500\nТегло [kg] 33", features: [] } as any;
    const ok = validateSections({ productId: 1, description: "Водоструйка Kärcher за почистване на настилки и автомобили.", features: ["Дебит: 500 l/h", "Тегло: 33 kg"], confidence: "high" }, src);
    expect(ok.errors.filter(e => e.includes("непотвърдена"))).toEqual([]);
    const bad = validateSections({ productId: 1, description: "Водоструйка Kärcher за почистване на настилки и автомобили.", features: ["Дебит: 600 l/h"], confidence: "high" }, src);
    expect(bad.errors.some(e => e.includes("непотвърдена"))).toBe(true);
  });
  it("a code like 94W100 is not a missing 94 W", () => {
    const p = { name: "Мултицет 94W100", sku: "1", description: "Дигиталният мултицет 94W100 има LCD дисплей. Измерва напрежение и ток.", featuresJson: JSON.stringify(["Дисплей: LCD"]) };
    expect(classifySections(p).cls).not.toBe("RESTRUCTURE");
  });
});

describe("sections: header units, more source formats (s0095)", () => {
  it("a mixed-script unit and several 'Label (unit): value' on one line", () => {
    expect(headerUnitValues("Размер на слушалката /cм/ 12.5x26")).toEqual(["12.5x26 см"]);
    const src = { name: "Ренде 1300 W", brand: null, category: "Инструменти", description: "Електрическо ренде.\nНоминална мощност (W): 1300 Работна ширина (mm): 320 Работна височина (mm): -11 - +5 Ниво на шум: 78dB(A)", features: [] } as any;
    const r = validateSections({ productId: 1, description: "Електрическо ренде за обработка на дървесина в работилницата.", features: ["Работна ширина: 320 mm", "Работна височина: -11 - +5 mm"], confidence: "high" }, src);
    expect(r.errors.filter(e => e.includes("непотвърдена"))).toEqual([]);
  });
});

describe("sectionsStats: known issues are not 'ready'", () => {
  it("a READY product on the manual list counts as remaining, not complete", async () => {
    const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
    const { sectionsStats } = await import("../scripts/catalog-content/sections");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "sections-"));
    fs.writeFileSync(path.join(work, "manual-decisions.json"), JSON.stringify({ items: [{ productId: 1 }] }));
    const cat = { id: 1, name: "tools", slug: "tools", parentId: null, legacyCategoryId: null, legacyParentCategoryId: null, isActive: 1, isArchived: 0 };
    const row = (id: number) => ({ id, categoryId: 1, name: `Лампа LED ${id}`, sku: null, brand: null, description: "LED лампа с неутрална светлина за дома.", featuresJson: JSON.stringify(["Мощност: 12 W"]), isActive: 1, isArchived: 0 });
    const s = sectionsStats([row(1), row(2)] as any, [cat, { ...cat, id: 2, name: "banya", slug: "banya" }] as any, new Map(), work);
    expect(s.counts.READY).toBe(1);
    expect(s.complete).toBe(1);
    expect(s.remaining).toBe(1);
    expect(s.knownIssues).toBe(1);
    expect(s.manual).toBe(1);
  });
});
