import { describe, expect, it } from "vitest";
import { sourceConflicts, bathCategoryIds, classifyProduct, duplicateTexts, fieldProblems, ungroundedLatin, validateGenerated, type CategoryRow, type Generated, type ProductRow } from "../scripts/catalog-content/rules";

const cat = (id: number, name: string, extra: Partial<CategoryRow> = {}): CategoryRow => ({ id, name, slug: null, parentId: null, legacyCategoryId: null, legacyParentCategoryId: null, isActive: true, isArchived: false, ...extra });
const categories: CategoryRow[] = [
  cat(1, "Инструменти", { slug: "instrumenti" }),
  cat(4, "Баня", { slug: "banya" }),
  cat(60029, "Баня", { slug: "legacy-95-record", legacyCategoryId: 95, legacyParentCategoryId: 86, isActive: false }),
  cat(60076, "Смесители", { legacyCategoryId: 146, legacyParentCategoryId: 95, isActive: false }),
  cat(60999, "Смесители за кухня", { legacyCategoryId: 999, legacyParentCategoryId: 146, isActive: false }), // deep descendant
  cat(70001, "Нативна подкатегория", { parentId: 60076 }),
  cat(60100, "Бормашини", { legacyCategoryId: 120, legacyParentCategoryId: 91, isActive: false }),
  cat(8, "Скрита", { slug: "skrita", isActive: false }),
];
const bathIds = bathCategoryIds(categories);
const good: ProductRow = { id: 10, name: "Бормашина X 500W", slug: "bormashina", sku: "1", brand: null, categoryId: 1, description: "Бормашина X 500W", featuresJson: '["Модел: 839"]', legacyMetaTitleBg: "Бормашина X 500W", legacyMetaDescriptionBg: "Бормашина X 500W", legacySeoKeywordBg: "бормашина", isActive: true, isArchived: false };
const ctx = (over: Partial<Parameters<typeof classifyProduct>[1]> = {}) => ({ categories: new Map(categories.map(c => [c.id, c])), bathIds, bathNamedIds: new Set<number>(), linkedCategoryIds: [60100], aiStatus: null, manuallyEdited: false, ...over });

describe("catalogue content selection", () => {
  it("includes the whole Баня tree: root, legacy root, children, deep and native descendants", () => {
    expect(Array.from(bathIds).sort()).toEqual([4, 60029, 60076, 60999, 70001].sort());
    expect(bathIds.has(60100)).toBe(false);
  });

  it("accepts a published non-bath product with weak content and lists the invalid fields", () => {
    const c = classifyProduct(good, ctx());
    expect(c.eligible).toBe(true);
    if (c.eligible) expect(Object.keys(c.needs).sort()).toEqual(["description", "features", "seo_description"]);
  });

  it.each([
    ["inactive", { ...good, isActive: false }, ctx(), "непубликуван/скрит"],
    ["archived", { ...good, isArchived: true }, ctx(), "архивиран"],
    ["bath primary", { ...good, categoryId: 4 }, ctx(), "Баня (основна категория)"],
    ["bath via link", good, ctx({ linkedCategoryIds: [60100, 60076] }), "Баня (допълнителна категория)"],
    ["bath via deep legacy link", good, ctx({ linkedCategoryIds: [60999] }), "Баня (допълнителна категория)"],
    ["bath via native child link", good, ctx({ linkedCategoryIds: [70001] }), "Баня (допълнителна категория)"],
    ["hidden category", { ...good, categoryId: 8 }, ctx(), "основната категория е скрита/архивирана"],
    ["already published", good, ctx({ aiStatus: "published" }), "вече обработен (AI published)"],
    ["pending reviewed draft", good, ctx({ aiStatus: "reviewed" }), "чакаща чернова в админа (reviewed)"],
    ["manual edit", good, ctx({ manuallyEdited: true }), "ръчно редактиран от администратор"],
  ])("skips %s", (_label, product, context, reason) => {
    expect(classifyProduct(product as ProductRow, context)).toEqual({ eligible: false, reason });
  });

  it("skips products whose content is already valid", () => {
    const done = { ...good, description: "Бормашината X е с мощност 500 W и е подходяща за пробиване в дърво и метал при домашни ремонти.", featuresJson: '["Мощност: 500 W"]', legacyMetaDescriptionBg: "Бормашина X с мощност 500 W за пробиване в дърво и метал при домашни ремонти и монтаж." };
    expect(fieldProblems(done)).toEqual({});
    expect(classifyProduct(done, ctx())).toEqual({ eligible: false, reason: "всички полета са валидни" });
  });

  it("judges description and features the way the product page shows them", () => {
    const bulletsOnly = { ...good, description: "- Материал: масивна дървесина\n- Монтаж на стена" };
    const problems = fieldProblems(bulletsOnly);
    expect(problems.description).toBe("на страницата няма текст (само списък)");
    expect(problems.features).toBeUndefined(); // bullet lines already render as technical data
  });

  it("treats the OpenCart template meta description as invalid", () => {
    expect(fieldProblems({ ...good, legacyMetaDescriptionBg: "Бормашина X 500W от категория Бормашини | Инструменти - на топ цена в Joan.bg" }).seo_description).toContain("шаблонно");
  });

  it("excludes bath-named categories outside the tree (Лири за баня) as primary or linked category", () => {
    const named = new Set([60100]);
    expect(classifyProduct(good, ctx({ bathNamedIds: named }))).toEqual({ eligible: false, reason: "изключена категория „… за баня“ (напр. Лири за баня)" });
  });

  it("flags over-limit SEO fields and store name", () => {
    expect(fieldProblems({ ...good, legacyMetaTitleBg: "x".repeat(61) }).seo_title).toContain(">60");
    expect(fieldProblems({ ...good, legacyMetaTitleBg: "Бормашина | ЖОАН" }).seo_title).toBe("съдържа името на магазина");
    expect(fieldProblems({ ...good, legacySeoKeywordBg: "" }).keywords).toBe("липсва");
  });
});

describe("generated content validation", () => {
  const src = { productId: 10, name: "Ренде за гипсокартон 250х40мм. алуминиево DECOR", brand: null, sku: "34719", category: "Инструменти › Ръчни инструменти", description: "Ренде за гипсокартон марка DECOREX е с размери 250 х 40 мм. Разполага с алуминиева дръжка.", features: ["Модел: 1523"] };
  const gen: Generated = {
    productId: 10,
    description: "Ренде DECOREX за обработка на гипсокартон с работна повърхност 250 х 40 мм. Алуминиевата дръжка позволява удобен захват при изравняване на ръбове и срезове.",
    features: ["Размери: 250 х 40 мм", "Дръжка: алуминиева"],
    seo_title: "Ренде за гипсокартон DECOREX 250х40 мм",
    seo_description: "Ренде DECOREX за гипсокартон с размери 250 х 40 мм и алуминиева дръжка – за изравняване на ръбове и срезове при сухо строителство и ремонти у дома.",
    keywords: "ренде за гипсокартон, ренде DECOREX, ренде 250х40 мм, ръчно ренде",
    source_urls: [], confidence: "висока",
  };

  it("passes grounded content", () => expect(validateGenerated(gen, src).errors).toEqual([]));
  it("rejects invented numbers", () => expect(validateGenerated({ ...gen, features: [...gen.features, "Тегло: 0.4 кг"] }, src).errors.join()).toContain("0.4"));
  it("treats ®/™ as part of the same brand name", () => expect(ungroundedLatin("лепило SikaCeram-225", "Лепило SikaCeram®-225")).toEqual([]));
  it("rejects brands not in the catalogue", () => expect(validateGenerated({ ...gen, keywords: gen.keywords + ", ренде Stanley" }, src).errors.join()).toContain("Stanley"));
  it("rejects clichés, store name, source URLs and model lines", () => {
    const errors = validateGenerated({ ...gen, description: gen.description + " Перфектен избор.", seo_title: "Ренде ЖОАН", source_urls: ["https://x.bg"], features: ["Модел: 1523"] }, src).errors.join();
    expect(errors).toContain("клишета");
    expect(errors).toContain("името на магазина");
    expect(errors).toContain("source_urls");
    expect(errors).toContain("модел");
  });
  it("rejects catalogue/category meta-text and unsupported 'серия'", () => {
    const errors = validateGenerated({ ...gen, description: gen.description + " Предлага се в категория ръчни инструменти от серията DECOREX." }, src).errors.join();
    expect(errors).toContain("каталога/категорията");
    expect(validateGenerated({ ...gen, description: gen.description + " От серията DECOREX." }, src).warnings.join()).toContain("серия"); // non-essential: warning only
  });
  it("relaxed v2: a name/description size conflict only blocks the disputed size; short descriptions are fine", () => {
    const conflicted = { ...src, name: "Ренде 250х40 мм", description: "Ренде 300х60 мм с дървен корпус." };
    const ok = validateGenerated({ ...gen, description: "Ренде с дървен корпус.", seo_title: "Ренде с дървен корпус", seo_description: "Ренде с дървен корпус", keywords: "ренде" , features: [] }, conflicted);
    expect(ok.errors.join()).not.toMatch(/спорен размер|под 10|под 25/);
    expect(validateGenerated({ ...gen, description: "Ренде 250х40 мм с дървен корпус." }, conflicted).errors.join()).toContain("спорен размер");
  });
  it("v2: a short description from the name alone is a warning; a bare copy of the name is an error", () => {
    const r = validateGenerated({ ...gen, description: "Ренде за гипсокартон, алуминиево.", features: [] }, src);
    expect(r.errors.join()).not.toContain("извън името");
    expect(validateGenerated({ ...gen, description: src.name }, src).errors.join()).toContain("копие на името");
  });
  it("rejects meaningless features, buyer advice and commercial text", () => {
    const errors = validateGenerated({ ...gen, features: ["Характеристика: алуминиева", "Дръжка: Дръжка", "Размери: 250 х 40 мм", "Размери: 250 х 40 мм"], description: gen.description + " Проверете размера преди поръчка. Цената е изгодна." }, src).errors.join();
    expect(errors).toContain("безсмислен етикет");
    expect(errors).toContain("еднакви");
    expect(errors).toContain("повторена");
    expect(errors).toContain("съвет към купувача");
    expect(errors).toContain("търговска информация");
  });
  it("rejects wrong Bulgarian prepositions (с сая → със сая, в въздух → във въздух)", () => {
    expect(validateGenerated({ ...gen, seo_description: gen.seo_description + " Работен сандал с сая от велур." }, src).errors.join()).toContain("със");
    expect(validateGenerated({ ...gen, description: gen.description + " Подходящо за работа в въздух." }, src).errors.join()).toContain("във");
    expect(validateGenerated({ ...gen, seo_description: gen.seo_description + " Дръжка със стойност и във врата." }, src).errors.join()).not.toContain("правопис");
  });
  it("detects catalogue data whose name and description sizes contradict each other", () => {
    expect(sourceConflicts({ name: "Свредло 10х250х315", description: "Свредло 8.0x150x315" })).toContain("противоречиви");
    expect(sourceConflicts({ name: "Свредло 10х250х315", description: "Размери 315 х 250 х 10 мм" })).toBeNull();
    expect(sourceConflicts({ name: "Свредло 10 мм", description: "дължина 250 мм" })).toBeNull();
  });
  it("rejects over-limit SEO title", () => expect(validateGenerated({ ...gen, seo_title: "Ренде ".repeat(15) }, src).errors.join()).toContain("60"));
  it("detects duplicates across products", () => expect(duplicateTexts([gen, { ...gen, productId: 11 }]).length).toBe(3));
});
