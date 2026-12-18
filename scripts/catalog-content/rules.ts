/**
 * Pure rules for the catalogue content pipeline (no DB access).
 * Selection: which products may be processed. Validation: what generated content may be imported.
 * Tested by server/catalogContentPipeline.test.ts.
 */
import { legacyCategoryRootsByPublicSlug } from "../../server/productCategoryAssignments";
import { validateAiPayload } from "../../server/aiContentService";
import { alignInternalCodeTechnicalSpecs, splitProductDescription } from "../../server/technicalSpecifications";

export type CategoryRow = {
  id: number; name: string; slug: string | null; parentId: number | null;
  legacyCategoryId: number | null; legacyParentCategoryId: number | null;
  isActive: boolean | number; isArchived: boolean | number;
};

export type ProductRow = {
  id: number; name: string; slug: string; sku: string | null; brand: string | null; categoryId: number;
  description: string; featuresJson: string; legacyMetaTitleBg: string | null; legacyMetaDescriptionBg: string | null;
  legacySeoKeywordBg: string | null; isActive: boolean | number; isArchived: boolean | number;
};

export type ContentField = "description" | "features" | "seo_title" | "seo_description" | "keywords";
export const CONTENT_FIELDS: ContentField[] = ["description", "features", "seo_title", "seo_description", "keywords"];
export const BATH_ROOT_SLUG = "banya";

/** Same parent resolution as server/aiContentService.ts categoryParentId (legacy tree + public root mapping). */
export function categoryParentId(row: CategoryRow, rows: CategoryRow[]): number | null {
  if (row.parentId != null) return row.parentId;
  const legacyKey = row.legacyCategoryId ?? row.legacyParentCategoryId ?? -1;
  const publicRoot = rows.find(c => c.legacyCategoryId == null && c.slug && (legacyCategoryRootsByPublicSlug[c.slug] ?? []).includes(legacyKey));
  if (publicRoot && publicRoot.id !== row.id) return publicRoot.id;
  if (row.legacyParentCategoryId == null) return null;
  return rows.find(c => c.legacyCategoryId === row.legacyParentCategoryId)?.id ?? null;
}

/** All category ids under the Баня root, including archived/inactive ones (exclusion must be total). */
export function bathCategoryIds(rows: CategoryRow[]): Set<number> {
  const root = rows.find(r => r.slug === BATH_ROOT_SLUG && r.parentId == null && r.legacyCategoryId == null);
  if (!root) throw new Error("Категория „Баня“ (slug banya) не е намерена — спирам, за да не обработя продукти от нея.");
  const ids = new Set([root.id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const r of rows) {
      if (ids.has(r.id)) continue;
      const parent = categoryParentId(r, rows);
      if (parent != null && ids.has(parent)) { ids.add(r.id); changed = true; }
    }
  }
  return ids;
}

/** Categories outside the Баня tree whose name still says "баня" — excluded by default, listed for the owner. */
export function bathNamedOutsideTree(rows: CategoryRow[], bathIds: Set<number>) {
  return rows.filter(r => !bathIds.has(r.id) && /бан(я|и)/i.test(r.name.toLocaleLowerCase("bg-BG")));
}

const strip = (value: string | null | undefined) => (value ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&amp;|&quot;/g, " ").replace(/\s+/g, " ").trim();
export const norm = (value: string | null | undefined) => strip(value).toLocaleLowerCase("bg-BG").replace(/[\s.,;:!?"'„“()\-–—/]+/g, "");
const IDENTITY_LABELS = /^(модел|model|вътрешен код|internal code|категория|category)\s*:/i;
const PLACEHOLDER = /няма информация|не е налично|не е налична|няма данни|неизвестно|lorem ipsum/i;
const STORE_NAME = /жоан|joan/i;
/** OpenCart auto-generated meta description: "<name> от категория <X> | <Y> - на топ цена в Joan.bg". */
export const TEMPLATE_SEO_DESCRIPTION = /на топ цена в joan.bg/i;
const GENERIC_FEATURE_LABEL = /^(характеристика|характеристики|особеност|особености|параметър|параметри|други|друго|информация|описание|предимство|предимства|свойство|детайл)$/i;
const BUYER_ADVICE = /проверете|при избор|препоръчваме|препоръчително е|уверете се|не забравяйте|изберете|поръчайте/gi;
const COMMERCIAL = /(?<![а-яА-Я])цена(та)?(?![а-яА-Я])|наличност|налични?\s+(?:в\s+)?(?:размер|цвят|цвет|вариант)[а-я]*|налично\s+в\s|доставк[аи]|гаранци[яи]|промоци[яи]|отстъпк[аи]/gi;

export function parseFeatures(featuresJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(featuresJson || "[]");
    return Array.isArray(parsed) ? parsed.map(item => typeof item === "string" ? item : item && typeof item === "object" ? `${(item as any).name ?? (item as any).label ?? ""}: ${(item as any).value ?? ""}` : "").map(s => s.trim()).filter(Boolean) : [];
  } catch { return featuresJson.trim() ? featuresJson.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : []; }
}

/** What the product page actually shows: same split as server/catalogueService.ts (prose + technical specs). */
export function pagePresentation(p: Pick<ProductRow, "description" | "featuresJson" | "sku">) {
  const split = splitProductDescription(p.description, parseFeatures(p.featuresJson));
  const specs = alignInternalCodeTechnicalSpecs(split.technicalSpecs, p.sku).filter(s => !["категория", "category"].includes(s.label.trim().toLocaleLowerCase("bg-BG")));
  return { prose: strip(split.description), specs };
}

/** Fields that are missing or genuinely invalid on the public page. A valid field is never overwritten. */
export function fieldProblems(p: ProductRow): Partial<Record<ContentField, string>> {
  const out: Partial<Record<ContentField, string>> = {};
  const name = norm(p.name);
  const page = pagePresentation(p);
  const d = page.prose;
  if (!d) out.description = strip(p.description) ? "на страницата няма текст (само списък)" : "липсва";
  else if (norm(d) === name) out.description = "повтаря името";
  else if (d.length < 60) out.description = "под 60 знака";
  else if (PLACEHOLDER.test(d)) out.description = "фраза без информация";
  else if (specDumpReason(d, parseFeatures(p.featuresJson)) || isSpecList(p.description)) out.description = "описанието е само списък с технически данни";
  if (!page.specs.length) out.features = "няма технически данни на страницата (само модел/код)";
  const t = (p.legacyMetaTitleBg ?? "").trim();
  if (!t) out.seo_title = "липсва";
  else if (t.length > 60) out.seo_title = `${t.length} знака (>60)`;
  else if (STORE_NAME.test(t)) out.seo_title = "съдържа името на магазина";
  else if (/<[^>]+>/.test(t)) out.seo_title = "HTML";
  const sd = (p.legacyMetaDescriptionBg ?? "").trim();
  if (!sd) out.seo_description = "липсва";
  else if (TEMPLATE_SEO_DESCRIPTION.test(sd)) out.seo_description = "шаблонно SEO описание („… на топ цена в Joan.bg“)";
  else if (/\s-\s\d+\s-\s.+\s-\s/.test(sd)) out.seo_description = "автоматичен шаблон „име - номер - категория - …“";
  else if (sd.length > 200) out.seo_description = `${sd.length} знака (>200)`;
  else if (norm(sd) === name || norm(sd) === norm(t)) out.seo_description = "повтаря името/заглавието";
  else if (sd.length < 50) out.seo_description = "под 50 знака";
  else if (/<[^>]+>/.test(sd)) out.seo_description = "HTML";
  const k = (p.legacySeoKeywordBg ?? "").trim();
  if (!k) out.keywords = "липсва";
  else if (k.length > 255) out.keywords = `${k.length} знака (>255)`;
  return out;
}

export type Classification = { eligible: true; needs: Partial<Record<ContentField, string>> } | { eligible: false; reason: string };

/** Mirrors the public product query (getProductBySlug): product active + not archived, primary category active + not archived. */
export function classifyProduct(p: ProductRow, ctx: {
  categories: Map<number, CategoryRow>; bathIds: Set<number>; bathNamedIds: Set<number>; linkedCategoryIds: number[];
  aiStatus: string | null; manuallyEdited: boolean;
}): Classification {
  const category = ctx.categories.get(p.categoryId);
  if (p.isArchived) return { eligible: false, reason: "архивиран" };
  if (!p.isActive) return { eligible: false, reason: "непубликуван/скрит" };
  if (!category) return { eligible: false, reason: "липсва основна категория" };
  if (!category.isActive || category.isArchived) return { eligible: false, reason: "основната категория е скрита/архивирана" };
  if (ctx.bathNamedIds.has(p.categoryId)) return { eligible: false, reason: "изключена категория „… за баня“ (напр. Лири за баня)" };
  if (ctx.bathIds.has(p.categoryId)) return { eligible: false, reason: "Баня (основна категория)" };
  if (ctx.linkedCategoryIds.some(id => ctx.bathIds.has(id))) return { eligible: false, reason: "Баня (допълнителна категория)" };
  if (ctx.linkedCategoryIds.some(id => ctx.bathNamedIds.has(id))) return { eligible: false, reason: "изключена категория „… за баня“ (напр. Лири за баня)" };
  if (ctx.aiStatus === "published") return { eligible: false, reason: "вече обработен (AI published)" };
  if (ctx.aiStatus === "generated" || ctx.aiStatus === "reviewed") return { eligible: false, reason: `чакаща чернова в админа (${ctx.aiStatus})` };
  if (ctx.manuallyEdited) return { eligible: false, reason: "ръчно редактиран от администратор" };
  const needs = fieldProblems(p);
  if (!Object.keys(needs).length) return { eligible: false, reason: "всички полета са валидни" };
  return { eligible: true, needs };
}

// ---------- validation of generated content ----------

export type Generated = { productId: number; description: string; features: string[]; seo_title: string; seo_description: string; keywords: string; source_urls: unknown[]; confidence: string };
export type SourceProduct = { productId: number; name: string; brand: string | null; sku: string | null; category: string; description: string; features: string[]; research?: { facts: Array<{ label: string; value: string; url: string }> } };

const CLICHES = ["перфектен избор", "перфектното решение", "идеален избор", "идеалното решение", "уникално качество", "революцион", "незаменим", "безупреч", "превъзход", "най-добрият", "несравним", "впечатляващ", "изключително качество", "високо качество", "мечтан", "отличен избор", "задължителен", "не пропускайте", "открийте", "потопете се"];

/** Numbers in the output must exist in the product's own catalogue data (catches invented specs). */
export function ungroundedNumbers(text: string, source: string) {
  const nums = (value: string) => (value.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => n.replace(",", "."));
  const sourceNums = new Set(nums(source).flatMap(n => [n, String(Number(n))]));
  return Array.from(new Set(nums(text).filter(n => !sourceNums.has(n) && !sourceNums.has(String(Number(n))))));
}

/** Latin words (brands, models, technologies) in the output must exist in the source. */
export function ungroundedLatin(text: string, source: string) {
  const src = source.toLowerCase().replace(/[®™©]/g, ""); // "SikaCeram®-225" and "SikaCeram-225" are the same name
  const units = /^(mm|cm|m2|m3|kg|kw|hz|ml|mah|ah|nm|rpm|min|max|led|usb|ip\d{2})$/i;
  return Array.from(new Set((text.replace(/[®™©]/g, "").match(/[A-Za-z][A-Za-z0-9+\-]{1,}/g) ?? []).filter(w => !units.test(w) && !src.includes(w.toLowerCase()))));
}

/** Dimension groups like 10х250х315 / 8.0x150x315 as sorted number lists. */
const dimGroups = (t: string) => (t.match(/\d+(?:[.,]\d+)?(?:\s*[хxX×*]\s*\d+(?:[.,]\d+)?){1,3}/g) ?? []).map(g => g.split(/\s*[хxX×*]\s*/).map(n => String(parseFloat(n.replace(",", ".")))).sort().join("x"));
/** Source data that contradicts itself (sizes in the name differ from sizes in the description) — not suitable for generation. */
export function sourceConflicts(src: Pick<SourceProduct, "name" | "description">): string | null {
  const a = dimGroups(src.name ?? ""), b = dimGroups(src.description ?? "");
  return a.length && b.length && !a.some(x => b.includes(x)) ? `противоречиви размери в каталога: име „${a.join(", ")}“ срещу описание „${b.join(", ")}“` : null;
}
/** Bulgarian preposition forms the model keeps getting wrong: „с“ before с/з → „със“, „в“ before в/ф → „във“. */
/** Filler/meta phrases the writer produced only to reach a length (seen in b0041–b0047): they describe the catalogue entry, not the product. */
export const META_FILLER = /модел\s+premium|според\s+(?:описанието|наименованието|името|данните|каталога)|посочен[оаи]?\s+(?:е|са)?\s*в\s+(?:наименованието|описанието)|при\s+която\s+е\s+посочена|с\s+посочен[аои]?\s+(?:размер|стойност|обозначение)|в\s+обозначението|представен[оа]?\s+само\s+с|при\s+която\s+е\s+посочен|с\s+посочена\s+стойност|определен[аои]?\s+като|записан[аои]?\s+като|води\s+се\s+като|в\s+ролята\s+на|наименованието\s+му|със\s+следните\s+данни|в\s+името\s+на\s+артикула|посочен[оа]?\s+в\s+името|само\s+вида\s+и\s+числата|без\s+посочени\s+(?:размери|материал)/i;
/** Words of the text that carry information beyond the product name: numbers, or words that occur in the catalogue description/features. */
export function informativeExtras(text: string, name: string, source: string) {
  const words = (s: string) => (s.toLocaleLowerCase("bg-BG").match(/[a-zа-я0-9]{4,}|\d+(?:[.,]\d+)?/g) ?? []);
  const nameWords = new Set(words(name)), src = new Set(words(source));
  return Array.from(new Set(words(text).filter(w => !nameWords.has(w) && (/^\d/.test(w) || src.has(w)))));
}
/** A description that is just the technical data again ("Етикет: стойност" lines, or words that all come from the features) is not a description. */
/** Raw (HTML) catalogue description that is only a parameter table written line by line ("Мощност(W) 3.5W", "Цокъл E14", …), with no prose line. */
export function isSpecList(html: string | null | undefined): boolean {
  const lines = String(html ?? "").replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ")
    .split(/\n+/).map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (lines.length < 5) return false;
  const prose = lines.filter(l => l.length >= 70 && /[а-я]{3,}\s+[а-я]{3,}\s+[а-я]{3,}/i.test(l)).length;
  return prose === 0 && lines.reduce((a, l) => a + l.length, 0) / lines.length < 48;
}
export function specDumpReason(description: string, features: string[]): string | null {
  const labels = (description.match(/[^\s:.;]{2,40}:\s*\S/g) ?? []).length;
  // dense = few characters per "label:" (a real description with prose and two spec lines is longer per label)
  if (labels >= 3 && description.replace(/\s+/g, " ").trim().length / labels < 55) return "description е списък от параметри („Етикет: стойност“), а не описание на продукта";
  const words = (s: string) => (s.toLocaleLowerCase("bg-BG").match(/[a-zа-я0-9]{2,}/g) ?? []);
  const feat = new Set(words(features.join(" "))), dw = words(description);
  const sentences = (description.match(/[.!?](\s|$)/g) ?? []).length;
  if (dw.length >= 10 && sentences <= 1 && dw.filter(w => feat.has(w)).length / dw.length >= 0.9) return "description само повтаря характеристиките, без собствено описание на продукта";
  return null;
}
const BAD_PREPOSITION =/(^|[\s(„"«])(с\s+[сз][а-я]|в\s+[вф][а-я])/;
export function validateGenerated(gen: Generated, src: SourceProduct): { errors: string[]; warnings: string[] } {
  const errors = validateAiPayload(gen as unknown as Record<string, unknown>);
  const warnings: string[] = [];
  const allowedUrls = new Set((src.research?.facts ?? []).map(f => f.url));
  if (!Array.isArray(gen.source_urls) || gen.source_urls.some(u => !allowedUrls.has(String(u)))) errors.push("source_urls трябва да са само от потвърдените източници на проучването (иначе [])");
  const allowedKeys = new Set(["productId", "description", "features", "seo_title", "seo_description", "keywords", "source_urls", "confidence"]);
  const extra = Object.keys(gen).filter(k => !allowedKeys.has(k));
  if (extra.length) errors.push(`непознати полета: ${extra.join(", ")}`);
  // internal model/code lines are not facts: their numbers must not "ground" invented sizes
  const source = [src.name, src.brand, src.category, src.description, ...src.features.filter(f => !IDENTITY_LABELS.test(f)), ...(src.research?.facts ?? []).map(f => `${f.label}: ${f.value}`)].filter(Boolean).join(" \n ");
  const output = [gen.description, gen.seo_title, gen.seo_description, gen.keywords, ...(gen.features ?? [])].join(" \n ");
  const prep = output.match(BAD_PREPOSITION);
  if (prep) errors.push(`правопис: „${prep[2]}“ — пред с/з се пише „със“, пред в/ф — „във“`);
  // a name/description size conflict is not a reason to drop the product: the disputed dimensions just must not appear in the output
  if (sourceConflicts(src) && !(src as { research?: { facts?: unknown[] } }).research?.facts?.length) {
    const disputed = new Set([...dimGroups(src.name ?? ""), ...dimGroups(src.description ?? "")]);
    const used = dimGroups(output).filter(g => disputed.has(g));
    if (used.length) errors.push(`спорен размер в текста (име и описание си противоречат): ${used.join(", ")}`);
  }
  const badNums = ungroundedNumbers(output, source);
  if (badNums.length) errors.push(`числа, които ги няма в каталога: ${badNums.join(", ")}`);
  const badLatin = ungroundedLatin(output, source);
  if (badLatin.length) errors.push(`латински думи/марки, които ги няма в каталога: ${badLatin.join(", ")}`);
  for (const f of gen.features ?? []) if (!/^[^:]{2,72}:\s*\S/.test(f)) errors.push(`характеристика не е „Характеристика: Стойност“: ${f}`);
  if ((gen.features ?? []).some(f => IDENTITY_LABELS.test(f))) errors.push("features не трябва да съдържа модел/вътрешен код/категория");
  const seenFeatures = new Set<string>();
  for (const f of gen.features ?? []) {
    const [label, ...rest] = f.split(":"); const value = rest.join(":").trim();
    if (GENERIC_FEATURE_LABEL.test(label.trim())) errors.push(`безсмислен етикет на характеристика: ${f}`);
    if (norm(label) === norm(value)) errors.push(`етикетът и стойността са еднакви: ${f}`);
    if (norm(value) === norm(src.name)) errors.push(`характеристиката повтаря името: ${f}`);
    if (seenFeatures.has(norm(f))) errors.push(`повторена характеристика: ${f}`);
    seenFeatures.add(norm(f));
  }
  const lower = output.toLocaleLowerCase("bg-BG");
  const cliches = CLICHES.filter(c => lower.includes(c));
  if (cliches.length) errors.push(`рекламни клишета: ${cliches.join(", ")}`);
  if (STORE_NAME.test(gen.seo_title ?? "")) errors.push("seo_title съдържа името на магазина");
  const prose = `${gen.description} ${gen.seo_description}`;
  const sourceLower = source.toLocaleLowerCase("bg-BG");
  const meta = (prose.match(/категори[яиите]+|каталог|предлага се|намира се в|от групата на|част от групата|в нашия|онлайн магазин/gi) ?? []).filter(m => !sourceLower.includes(m.toLowerCase()));
  if (meta.length) errors.push(`текст за каталога/категорията вместо за продукта: ${Array.from(new Set(meta.map(m => m.toLowerCase()))).join(", ")}`);
  const advice = (prose.match(BUYER_ADVICE) ?? []).filter(m => !sourceLower.includes(m.toLowerCase()));
  if (advice.length) errors.push(`съвет към купувача вместо факт: ${advice.join(", ")}`);
  const commercial = output.match(COMMERCIAL);
  if (commercial) errors.push(`търговска информация (цена/наличност/доставка): ${Array.from(new Set(commercial.map(c => c.toLowerCase()))).join(", ")}`);
  // a length floor alone rewards padding: the description must be short-but-real (>=25 chars) AND say something beyond the product name
  if (strip(gen.description).length < 10) errors.push("description е празен или под 10 знака");
  else if (!informativeExtras(gen.description, src.name, source).length) { // v2: a short description built only from the identified name is acceptable, but a bare copy of the name is not
    if (norm(gen.description) === norm(src.name)) errors.push("description е копие на името на продукта"); else warnings.push("description е само по наличното име (няма допълнителни факти)");
  }
  const specDump = specDumpReason(gen.description, gen.features ?? []);
  if (specDump) errors.push(specDump);
  const filler = prose.match(META_FILLER);
  if (filler) errors.push(`пълнеж/мета фраза: ${filler[0].toLowerCase()}`);
  const loose = ["серия", "серията"].filter(w => lower.includes(w) && !sourceLower.includes(w));
  if (loose.length) warnings.push(`„${loose[0]}“ я няма в каталога`);
  if (/[a-zа-я]/i.test(gen.description) && !/[а-я]/i.test(gen.description)) errors.push("description не е на български");
  const sentences = (gen.description.match(/[.!?](\s|$)/g) ?? []).length;
  if (sentences > 5) warnings.push(`description има ${sentences} изречения (препоръка 2–4)`);
  if (norm(gen.description) === norm(gen.seo_description)) errors.push("description и seo_description са еднакви");
  if ((gen.seo_description ?? "").length < 140) warnings.push(`seo_description е ${gen.seo_description?.length ?? 0} знака (препоръка 140–180)`);
  const kw = (gen.keywords ?? "").split(",").map(s => s.trim().toLocaleLowerCase("bg-BG")).filter(Boolean);
  if (new Set(kw).size !== kw.length) errors.push("повтарящи се ключови фрази");
  if (kw.length > 12) warnings.push(`${kw.length} ключови фрази — риск от keyword stuffing`);
  if (gen.confidence === "висока" && src.features.length === 0 && strip(src.description).length < 60) warnings.push("„висока“ увереност при почти липсващи данни");
  return { errors, warnings };
}

/** Cross-product duplicate detection for one batch (and optionally previously approved texts). */
export function duplicateTexts(items: Generated[], previous: Map<string, number> = new Map()) {
  const seen = new Map(previous);
  const dupes: Array<{ productId: number; field: string; otherProductId: number }> = [];
  for (const g of items) for (const field of ["description", "seo_description", "seo_title"] as const) {
    const key = `${field}:${norm(g[field])}`;
    const other = seen.get(key);
    if (other != null && other !== g.productId) dupes.push({ productId: g.productId, field, otherProductId: other });
    else seen.set(key, g.productId);
  }
  return dupes;
}
