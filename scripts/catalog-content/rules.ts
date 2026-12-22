/**
 * Pure rules for the catalogue content pipeline (no DB access).
 * Selection: which products may be processed. Validation: what generated content may be imported.
 * Tested by server/catalogContentPipeline.test.ts.
 */
import { legacyCategoryRootsByPublicSlug } from "../../server/productCategoryAssignments";
import { validateAiPayload } from "../../server/aiContentService";
import { alignInternalCodeTechnicalSpecs, splitProductDescription } from "../../server/technicalSpecifications";
import { isLegacyOption } from "../../shared/catalogueProtectedFeatures";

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
  const split = splitProductDescription(p.description, parseFeatures(p.featuresJson).filter(f => !isLegacyOption(f))); // = publicProductFeatures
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
const LOOK: Record<string, string> = { А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", У: "Y", а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", к: "k", м: "m", т: "t", н: "h", в: "b" };
/** Е100 typed with a Cyrillic Е is the same code as E100. */
export const latinLookalike = (s: string) => s.replace(/[АВЕКМНОРСТХУаеорсухкмтнв](?=[\dA-Za-z-])|(?<=[\dA-Za-z-])[АВЕКМНОРСТХУаеорсухкмтнв]/g, c => LOOK[c] ?? c);
export function ungroundedLatin(text: string, source: string) {
  const src = `${source} ${latinLookalike(source)}`.toLowerCase().replace(/[®™©]/g, ""); // "SikaCeram®-225" and "SikaCeram-225" are the same name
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

// ---------- sections mode: „За продукта“ (description) + „Технически данни“ (featuresJson) ----------

export type SectionsClass = "READY" | "RESTRUCTURE" | "PARTIAL" | "EMPTY" | "RESEARCH" | "REVIEW";
const GENERIC_SPEC = /^(характеристика|характеристики|допълнителна информация)$/i;
/** A number with a unit: the kind of fact that belongs in „Технически данни“. */
const FACT_UNIT = /(\d+(?:[.,]\d+)?)\s*(?:мм|см|м²|м2|м3|м|мл|л|кг|гр|г|w|kw|v|вт|ah|mah|bar|бар|nm|hz|об\/мин|rpm|°c|mm|cm|kg|ml|m|бр)(?![а-яa-z\d])/gi; // 94W100 is a code, not 94 W
const DIM = /\d+(?:[.,]\d+)?(?:\s*[хxX×*]\s*\d+(?:[.,]\d+)?){1,3}/g;
const numsOf = (s: string) => (s.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => Number(n.replace(",", ".")));
const contentWords = (s: string) => s.toLocaleLowerCase("bg-BG").match(/[a-zа-я0-9]{3,}/g) ?? [];
const compact = (s: string) => s.toLocaleLowerCase("bg-BG").replace(/\s+/g, "").replace(",", ".");

/** Sizes in the name that the description contradicts; the same size in another unit (70*70*0,6 vs 70 х 70 см, 6 мм) is not a conflict. */
export function sizeConflict(name: string, prose: string): string | null {
  const nameDims = name.match(DIM) ?? [];
  if (!nameDims.length || !(prose.match(DIM) ?? []).length) return null;
  const pn = new Set(numsOf(prose).map(n => Math.round(n * 1e6)));
  const known = (n: number) => [1, 10, 100, 1000].some(f => pn.has(Math.round(n * f * 1e6)) || pn.has(Math.round((n / f) * 1e6)));
  return nameDims.flatMap(numsOf).every(known) ? null : `размер в името (${nameDims.join(", ")}) не съвпада с описанието`;
}

// ---- identity (brand/manufacturer) ----
const LOOKALIKE: Record<string, string> = { А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", У: "Y" };
/** МТХ and MTX are the same brand written in two alphabets. */
export const brandKey = (s: string) => s.toUpperCase().replace(/[АВЕКМНОРСТХУ]/g, c => LOOKALIKE[c]).replace(/[^A-Z0-9А-Я]/g, "");
const CAPS_STOP = new Set(["ЖОАН", "JOAN", "ГОСТ", "DIN", "TUV", "TEST", "AISI", "EPDM", "TV", "ХРОМ", "FPM", "EN", "ISO", "PVC", "LED", "USB", "HSS", "SDS", "SDSPLUS", "CRV", "CRMO", "DIY", "ABS", "RAL", "HEX", "TORX", "PH", "PZ", "UV", "XL", "XXL", "XXXL", "IP", "AC", "DC", "HD", "MAX", "MINI", "PRO", "PLUS", "SET", "BG", "EU", "ЕС", "БДС", "ДДС", "PE", "PP", "PU", "PA", "TPR", "HSSG", "HSSCO", "INOX", "LCD", "RGB", "SMD", "WC", "ЛЕД", "ПВЦ", "ДЛЖ"].map(brandKey));
const capsTokens = (s: string) => (s.match(/(?<![\p{L}\d])[A-ZА-Я][A-ZА-Я0-9&]{2,15}(?![\p{L}\d])/gu) ?? []);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text: string, brands: string[]) => brands.filter(b => b.length >= 3 && new RegExp(`(?<![\\p{L}\\d])${escapeRe(b)}(?![\\p{L}\\d])`, "iu").test(text));
const TRANSLIT: Record<string, string> = { Б: "B", Г: "G", Д: "D", Ж: "J", З: "Z", И: "I", Й: "I", Л: "L", П: "P", Ф: "F", Ц: "C", Ч: "CH", Ш: "SH", Щ: "SHT", Ъ: "A", Ь: "", Ю: "IU", Я: "IA" };
const latinKey = (k: string) => k.replace(/[БГДЖЗИЙЛПФЦЧШЩЪЬЮЯ]/g, c => TRANSLIT[c]).replace(/K[SC]/g, "X").replace(/Y/g, "I").replace(/(.)\1/g, "$1");
function sameBrand(a: string, b: string) { // МЕДИКС = MEDIX, HERLI = HERLY, KARCHER = KRCHER (Kärcher), BOLTER ≠ MTX
  const x = latinKey(a), y = latinKey(b);
  if (x.includes(y) || y.includes(x)) return true;
  if (Math.min(x.length, y.length) < 5) return false;
  const d = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= y.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (x[i - 1] === y[j - 1] ? 0 : 1)); prev = t; } }
  return d[y.length] <= 1;
}
// "съвместим с Bosch", "подходящ за Makita": another brand that is not the product's own
const COMPAT = /(?:съвместим|подходящ|пасва|за\s+машини|за\s+модели|като\s+оригинал)[^.;]{0,80}/gi;

export const catalogueBrands = (name: string, brand?: string | null) =>
  new Set([brand ?? "", ...capsTokens(name).filter(t => !/\d/.test(t))].map(brandKey).filter(k => k && !CAPS_STOP.has(k)));

/** Brands named in the description (as "от X", "- X", "марка X", or a known brand) that are neither in the name nor the brand field. */
export function identityConflict(name: string, brand: string | null | undefined, description: string, brands: string[] = []): string | null {
  const own = catalogueBrands(name, brand);
  if (!own.size) return null;
  const text = description.replace(COMPAT, " ");
  // another brand = a known brand (brand column / manufacturers), or a Latin capitalised word introduced as the maker ("- BOLTER", "от BOLTER", "марка X")
  const named = [...text.matchAll(/(?<![A-Z]\s?)(?:^|[\s(„"])(?:от|-|–|марка(?:та)?|производител(?:я|ят)?)\s+([A-Z][A-Za-z\d&-]{3,20})(?![\p{L}\d])/gu)].map(m => m[1])
    .filter(t => t === t.toUpperCase() && /[A-Z]{4}/.test(t));
  // only an explicitly named maker counts: a known brand merely mentioned (a product line's parent company, a compatible machine) is not a conflict
  const other = Array.from(new Set(named.map(brandKey))).filter(k => k && !CAPS_STOP.has(k) && !/^\d+$/.test(k) && ![...own].some(o => sameBrand(o, k)));
  return other.length ? `марката в името/каталога (${[...own].join(", ")}) не съвпада с описанието (${other.join(", ")})` : null;
}

// ---- company / advertising text instead of a product description ----
const COMPANY_SENTENCE = /(?:водещ|специализиран|годишен|известен|световен|утвърден)\p{L}*\s+(?:\S+\s+){0,2}(?:производител|марка|компания|фирма)|основан[аo]?\s+(?:през|в)\s+\d{4}|продуктовата\s+гама\s+на\s+(?:фирмата|компанията)|(?:фирмата|компанията)\s+(?:е|предлага|произвежда|разработва)|години\s+опит|днес,?\s+името|(?:^|\s)(?:използвай|изполвай|избери|вземи|оцени)\s/iu;
export function companyTextShare(prose: string) {
  const sentences = prose.split(/(?<=[.!?])\s+/).filter(Boolean);
  const total = sentences.reduce((a, s) => a + s.length, 0);
  return total ? sentences.filter(s => COMPANY_SENTENCE.test(s)).reduce((a, s) => a + s.length, 0) / total : 0;
}

export type SectionsContext = { brands?: string[] };

/** Classifies a product by what its two public sections really contain (not by its AI status). */
export function classifySections(p: Pick<ProductRow, "name" | "description" | "featuresJson" | "sku"> & { brand?: string | null }, ctx: SectionsContext = {}): { cls: SectionsClass; reasons: string[]; legacyOptions: boolean } {
  const page = pagePresentation(p);
  const specs = page.specs.filter(s => !GENERIC_SPEC.test(s.label.trim()));
  const prose = page.prose;
  const legacyOptions = parseFeatures(p.featuresJson).some(isLegacyOption);
  const nameWords = new Set(contentWords(p.name));
  const hasDescription = contentWords(prose).filter(w => !nameWords.has(w)).length >= 2;
  const specNums = new Set(specs.flatMap(s => [...numsOf(s.value), ...numsOf(s.label)]));
  const facts = [...prose.matchAll(FACT_UNIT)].map(m => m[0]);
  const specQty = quantities(specs.map(s => s.value).join(" \n "));
  // a fact is missing only if neither its number nor its quantity (55 см = 550 мм) is in the specs; "GD 17 M" is a model, not 17 metres
  const missing = facts.filter(f => !/\d\s*[MМ]$/.test(f) && !specNums.has(numsOf(f)[0]) && !quantities(f).some(q => specQty.some(s => sameQty(s, q))));
  const sentences = (prose.match(/[.!?](\s|$)/g) ?? []).length;
  const dump = isSpecList(p.description) || !!specDumpReason(prose, parseFeatures(p.featuresJson)) || (facts.length >= 4 && sentences <= 1);
  const conflicts = [sizeConflict(p.name, prose), identityConflict(p.name, p.brand, strip(p.description), ctx.brands)].filter((s): s is string => !!s);
  const heading = /технически\s+(?:характеристики|данни)|спецификаци[яи]/i.test(prose); // a spec block the page could not split (no colons)
  const sentenceSpecs = page.specs.filter(s => GENERIC_SPEC.test(s.label.trim()) && s.value.split(/\s+/).length >= 6).length; // prose sitting in „Технически данни“
  const sentenceList = prose.split(/(?<=[.!?])\s+/).map(x => norm(x)).filter(x => x.length > 20);
  const repeated = sentenceList.length !== new Set(sentenceList).size;
  const company = companyTextShare(prose);
  if (conflicts.length) return { cls: "REVIEW", reasons: conflicts, legacyOptions };
  if (!hasDescription && !specs.length) return { cls: "RESEARCH", reasons: ["няма описание и технически данни (само името)"], legacyOptions };
  if (!hasDescription) return { cls: "EMPTY", reasons: ["няма описание извън името"], legacyOptions };
  if (dump || heading) return { cls: "RESTRUCTURE", reasons: ["описанието е списък с параметри"], legacyOptions };
  if (company >= 0.4) return { cls: "RESTRUCTURE", reasons: ["фирмено/рекламно представяне вместо описание на продукта"], legacyOptions };
  if (sentenceSpecs) return { cls: "RESTRUCTURE", reasons: [`изречения в „Технически данни“ (${sentenceSpecs})`], legacyOptions };
  if (repeated) return { cls: "RESTRUCTURE", reasons: ["повторен текст в описанието"], legacyOptions };
  // any known fact with a unit that is only in the prose must be structured (owner rule, 2026-12-18 QA)
  if (missing.length) return { cls: "RESTRUCTURE", reasons: [`данни в описанието, липсващи в „Технически данни“: ${missing.slice(0, 5).join(", ")}`], legacyOptions };
  if (!specs.length) return { cls: "PARTIAL", reasons: ["няма структурирани технически данни"], legacyOptions };
  return { cls: "READY", reasons: [], legacyOptions };
}

// ---- quantities: value + unit, normalised (1000 мм = 1 м) ----
const UNIT_TABLE: Record<string, [string, number]> = {
  мм: ["L", 0.001], mm: ["L", 0.001], см: ["L", 0.01], cm: ["L", 0.01], м: ["L", 1], m: ["L", 1], км: ["L", 1000],
  мл: ["V", 0.001], ml: ["V", 0.001], л: ["V", 1], l: ["V", 1],
  мг: ["M", 1e-6], mg: ["M", 1e-6], г: ["M", 0.001], гр: ["M", 0.001],
  "м³": ["V", 1000], м3: ["V", 1000], "m³": ["V", 1000], m3: ["V", 1000], "м²": ["A", 1], м2: ["A", 1], "m²": ["A", 1], m2: ["A", 1], "кв.м": ["A", 1], "см²": ["A", 1e-4], см2: ["A", 1e-4], cm2: ["A", 1e-4], "мм²": ["A", 1e-6], мм2: ["A", 1e-6], mm2: ["A", 1e-6], g: ["M", 0.001], кг: ["M", 1], kg: ["M", 1], т: ["M", 1000],
  w: ["P", 1], вт: ["P", 1], kw: ["P", 1000], квт: ["P", 1000], v: ["U", 1],
  ah: ["Q", 1], mah: ["Q", 0.001], bar: ["Pr", 1], бар: ["Pr", 1], nm: ["T", 1], hz: ["F", 1], rpm: ["R", 1], "об/мин": ["R", 1],
};
const QTY = /(\d+(?:[.,]\d+)?(?:\s*[хxX×*\/]\s*\d+(?:[.,]\d+)?)*)\s*(об\/мин|mah|квт|kw|м³|м3|m³|m3|мм²|мм2|mm2|см²|см2|cm2|кв\.?\s?м|м²|м2|m²|m2|мм|mm|см|cm|км|мл|ml|мг|mg|кг|kg|гр|ah|bar|бар|nm|hz|rpm|вт|м|m|л|l|г|g|т|w|v)(?![\p{L}\d²³])/giu;
/** What a label measures; only well-known labels, unknown ones are not checked (no over-strict rules). */
const LABEL_DIM: Array<[RegExp, string]> = [
  [/тегло|маса(?!т)|weight/i, "M"], [/обем|вместимост|литраж/i, "V"], [/площ(?!адк)|квадратура/i, "A"],
  [/дължина|ширина|височина|дълбочина|диаметър|дебелина|радиус|габарит|размер/i, "L"],
  [/мощност|power/i, "P"], [/напрежение|волтаж/i, "U"], [/(?<!звуково )налягане/i, "Pr"], [/обороти/i, "R"],
];
export const labelDim = (label: string) => { const d = Array.from(new Set(LABEL_DIM.filter(([re]) => re.test(label)).map(([, x]) => x))); return d.length === 1 ? d[0] : null; }; // ambiguous label (2 quantities) → not checked
/** Identifiers are checked as identifiers, not numbers: RAL 3020 ≠ RAL 1015, EN 420, catalogue codes like XG53069. */
const ID_RE = /(?<![\p{L}\d])(RAL|EN|ISO|DIN|IP|NCS)\s*-?\s*(\d{2,5}(?:[-:]\d+)*)|(?<![\p{L}\d])([A-Z]{1,5}-?\d{3,}[A-Z\d]*)(?![\p{L}\d])/gu;
export const identifiers = (text: string) => [...latinLookalike(text).matchAll(ID_RE)].map(m => m[1] ? { kind: m[1].toUpperCase(), id: m[1].toUpperCase() + m[2] } : { kind: "CODE", id: m[3].replace("-", "") });
/** A unit in a table header applies to the value after it: "Дебит (l/h) 500" → "500 l/h"; "(bar/MPa) 150 / 15" → "150 bar", "15 MPa". */
export function headerUnitValues(line: string): string[] {
  const VAL = "([+\\-−]?\\d[\\d.,\\sхx×*\\/+\\-−~]*)";
  const m = line.match(new RegExp(`^(.{2,80}?)[\\s,]*(?:\\(([^()]{1,12})\\)|\\[([^\\]]{1,12})\\]|\\/([^/\\d]{1,6})\\/)\\s*:?\\s*${VAL}$`, "iu"));
  const k = m ? null : line.match(new RegExp(`^([^:]{2,60}?)\\s+([^\\s:\\d][^\\s:]{0,7}):\\s*${VAL}$`, "iu"));
  const unit = (m ? m[2] ?? m[3] ?? m[4] : k?.[2])?.trim().replace(/^c(?=м)/i, "с"), val = (m ? m[5] : k?.[3])?.trim();
  if (!unit || !val) return [];
  const units = unit.split("/").map(u => u.trim()).filter(Boolean), parts = val.split("/").map(v => v.trim());
  return units.length > 1 && parts.length === units.length ? parts.map((p, i) => `${p} ${units[i]}`) : [`${val} ${unit}`];
}
export function quantities(text: string) {
  text = text.replace(/(\d\s*[mм])\s+([23])\s*(?=\/)/gi, "$1$2"); // "15 m 2 /л" = "15 m2/л" (broken source formatting)
  return [...text.matchAll(QTY)].flatMap(m => { const k = m[2].toLowerCase(); const u = UNIT_TABLE[k] ?? (/^кв/.test(k) ? UNIT_TABLE["м²"] : undefined); return u ? numsOf(m[1]).map(n => ({ dim: u[0], base: n * u[1], raw: m[0] })) : []; });
}
const sameQty = (a: { dim: string; base: number }, b: { dim: string; base: number }) => a.dim === b.dim && Math.abs(a.base - b.base) <= Math.max(Math.abs(a.base), Math.abs(b.base)) * 1e-6;
/** Compare whole dimension tuples, preserving order and distinguishing unitless sizes. */
export function dimensionKeys(text: string) {
  return [...text.matchAll(new RegExp(DIM.source + String.raw`(?:\s*(?:мм|mm|см|cm|м|m)(?![\p{L}\d²³]))?`, "giu"))].map(([raw]) => {
    const lengths = quantities(raw);
    return lengths.length ? lengths.map(q => q.base.toPrecision(12)).join("x") + "m" : numsOf(raw).join("x");
  });
}
/** Value words a writer may use without a source: structure words, not facts. */
const NEUTRAL_STEMS = new Set(["вклю", "комп", "няма", "един", "двой", "двус", "ръчн"]);
const stems = (s: string) => (s.toLocaleLowerCase("bg-BG").match(/[a-zа-я]{4,}/g) ?? []).map(w => w.replace(/^(.{3})[еъ]/, "$1").slice(0, 4)); // черен = черна

export type SectionsOutput = { productId: number; description: string; features: string[]; dropped?: Array<{ value: string; reason: string }>; confidence: string };
const COMMERCIAL_SECTIONS = /(?<![а-яА-Я])цена(та)?(?![а-яА-Я])|наличност|доставк[аи]|промоци[яи]|отстъпк[аи]/gi;

/** Programmatic gate for sections output: nothing invented (value+unit, words, brands), nothing silently lost, structure actually fixed. No minimum length or count. */
export function validateSections(gen: SectionsOutput, src: SourceProduct, ctx: SectionsContext = {}): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const features = Array.isArray(gen.features) ? gen.features.map(f => String(f).trim()).filter(Boolean) : [];
  const description = String(gen.description ?? "").trim();
  // {value, reason} or the string "value: reason" (both seen from the writer)
  const dropped = (Array.isArray(gen.dropped) ? gen.dropped : []).map((d: any) => typeof d === "string" ? { value: d.replace(/:\s*[^:]*$/, "").trim(), reason: (d.match(/:\s*([^:]*)$/)?.[1] ?? "").trim() } : d).filter(d => d && d.value && d.reason);
  const research = (src.research?.facts ?? []).map(f => `${f.label}: ${f.value}`);
  const oldFeatures = src.features.filter(f => !IDENTITY_LABELS.test(f));
  const source = [src.name, src.brand, src.category, src.description, ...oldFeatures, ...research].filter(Boolean).join(" \n ");
  const output = [description, ...features].join(" \n ");
  if (strip(description).length < 10) errors.push("описанието е празно");
  else if (norm(description) === norm(src.name)) errors.push("описанието е копие на името");
  else if (/[a-zа-я]/i.test(description) && !/[а-я]/i.test(description)) errors.push("описанието не е на български");
  const dump = specDumpReason(description, features);
  if (dump || isSpecList(description)) errors.push(dump ?? "описанието е списък с параметри");
  if (companyTextShare(description) >= 0.4) errors.push("описанието е фирмено/рекламно представяне, не описва продукта");
  // a unit in the label ("L, [mm]: 38", "Тегло (кг): 2") applies to the value
  const labelUnits = [...src.features, ...research, ...src.description.split(/\n|\s+(?=\p{Lu}[\p{L}\s.-]{2,60}(?:\([^()]{1,12}\))?\s*:)/u).map(l => l.replace(/^[\s•*-]+/, ""))].map(f => { const m = f.match(/^([^:]*?)[\s,]*[\[(]\s*([^\])]{1,6}?)\s*[\])][^:]*:\s*([\d.,\sхx×*\/-]+)$/i); if (m) return `${m[3].trim()} ${m[2]}`; const k = f.match(/^[^,:]{2,60},\s*([a-zа-я]{1,4})\.?\s+(\d+(?:[.,]\d+)?)\s*$/i); if (k) return `${k[2]} ${k[1]}`;
    const w = f.match(/^([^:]{2,60}):\s*(\d+(?:[.,]\d+)?)\s*$/); const lu = w?.[1].match(/(?<![\p{L}])(мм|см|м²|м2|м³|м3|мл|л|кг|гр|г|mm|cm|kg|ml|m2|m3|w|kw|вт)(?![\p{L}\d])/iu); return w && lu ? `${w[2]} ${lu[1]}` : headerUnitValues(f).join(" \n "); }).join(" \n "); // also "Тегло, kg 3,9"
  const srcQty = quantities(`${source} \n ${labelUnits}`), srcStems = new Set(stems(source));
  const seen = new Set<string>();
  for (const f of features) {
    const m = f.match(/^([^:]{2,72}):\s*(\S.*)$/);
    if (!m) { errors.push(`характеристика не е „Етикет: стойност“: ${f}`); continue; }
    const [, label, value] = m;
    if (IDENTITY_LABELS.test(f)) errors.push(`модел/код/категория не са технически данни: ${f}`);
    if (GENERIC_FEATURE_LABEL.test(label.trim())) errors.push(`безсмислен етикет: ${f}`);
    if (norm(label) === norm(value)) errors.push(`етикетът и стойността са еднакви: ${f}`);
    if (value.length > 120) errors.push(`стойността е изречение, не характеристика: ${label}`);
    if (seen.has(norm(label))) errors.push(`повторен етикет: ${label}`);
    seen.add(norm(label));
    // the value (number + unit, or the words) must come from the source: 400 мл ≠ 400 кг, no invented "титан"
    for (const q of quantities(value)) if (!srcQty.some(s => sameQty(s, q))) errors.push(`непотвърдена стойност/мерна единица: ${f}`);
    const want = labelDim(label), got = quantities(value).map(q => q.dim);
    if (want && got.length && got.every(d => d !== want)) errors.push(`мерната единица не отговаря на характеристиката (${label} ≠ ${got[0]}): ${f}`);
    if (!/\d/.test(value)) { const missingWords = stems(value).filter(s => !srcStems.has(s) && !NEUTRAL_STEMS.has(s)); if (missingWords.length) errors.push(`непотвърдена стойност (няма я в изходните данни): ${f}`); }
  }
  for (const q of quantities(description)) if (!srcQty.some(s => sameQty(s, q))) errors.push(`непотвърдена стойност в описанието: ${q.raw}`);
  // identifiers: if the name carries one of a kind (RAL3020), the output may only use the name's; otherwise it must be in the source
  const nameIds = identifiers(src.name), srcIds = new Set(identifiers(source).map(i => i.id));
  for (const i of identifiers(output)) {
    const own = ["RAL", "NCS"].includes(i.kind) ? nameIds.filter(n => n.kind === i.kind) : []; // a colour code in the name fixes the variant
    if (own.length ? !own.some(n => n.id === i.id) : !srcIds.has(i.id)) errors.push(`идентификатор, който не е на този продукт: ${i.id}`);
  }
  // unit normalisation: a number that is part of a quantity equal to a source quantity (1 м = 1000 мм) is grounded, and that source number is kept
  const outQty = quantities(output);
  const normalisedOut = new Set(outQty.filter(q => srcQty.some(s => sameQty(s, q))).flatMap(q => numsOf(q.raw)));
  const normalisedSrc = new Set(srcQty.filter(s => outQty.some(q => sameQty(s, q))).flatMap(s => numsOf(s.raw)));
  const badNums = ungroundedNumbers(output, source).filter(n => !normalisedOut.has(Number(n)));
  if (badNums.length) errors.push(`числа, които ги няма в изходните данни: ${badNums.join(", ")}`);
  const badLatin = ungroundedLatin(output, source);
  if (badLatin.length) errors.push(`латински думи/марки, които ги няма в изходните данни: ${badLatin.join(", ")}`);
  // identity: the output may not keep or introduce a brand that contradicts the name / brand field (unless research confirmed it)
  const researchBrands = (src.research?.facts ?? []).filter(f => /марка|производител|brand/i.test(f.label)).map(f => f.value);
  const idc = identityConflict(src.name, src.brand, output, [...(ctx.brands ?? []), ...researchBrands]);
  if (idc && !researchBrands.length) errors.push(`неразрешен конфликт на идентичността → REVIEW: ${idc}`);
  // nothing silently lost: every old number / old feature is still on the page or is listed in `dropped` with a reason
  const kept = new Set([...numsOf([description, ...features, src.name, src.brand ?? ""].join(" ")), ...normalisedSrc]);
  const droppedText = dropped.map(d => d.value).join(" ");
  const droppedNums = new Set(numsOf(droppedText));
  const lost = Array.from(new Set(numsOf([src.description, ...oldFeatures].join(" ")).filter(n => !kept.has(n) && !droppedNums.has(n))));
  if (lost.length) errors.push(`загубени данни без причина в „dropped“: ${lost.join(", ")}`);
  const outStems = new Set(stems(output));
  for (const f of oldFeatures) { const st = stems(f.split(":").slice(1).join(":")); if (st.length && !/\d/.test(f) && st.every(s => !outStems.has(s)) && !droppedText.includes(f.split(":").slice(1).join(":").trim())) errors.push(`изпусната потвърдена характеристика без причина: ${f}`); }
  for (const d of dropped) warnings.push(`изпуснато (рецензентът проверява причината): ${d.value} — ${d.reason}`);
  const repeated = features.filter(f => { const u = f.split(":").slice(1).join(":").match(FACT_UNIT)?.[0]; return u && compact(description).includes(compact(u)); });
  if (repeated.length >= 3) errors.push(`описанието дублира техническите данни (${repeated.length}): ${repeated.join("; ")}`);
  const lower = output.toLocaleLowerCase("bg-BG");
  const cliches = CLICHES.filter(c => lower.includes(c));
  if (cliches.length) errors.push(`рекламни клишета: ${cliches.join(", ")}`);
  const commercial = output.match(COMMERCIAL_SECTIONS);
  if (commercial) errors.push(`търговска информация: ${Array.from(new Set(commercial.map(c => c.toLowerCase()))).join(", ")}`);
  if (/гаранци/i.test(output) && !/гаранци/i.test(source)) errors.push("гаранция, която я няма в изходните данни");
  const prep = output.match(BAD_PREPOSITION);
  if (prep) errors.push(`правопис: „${prep[2]}“ — пред с/з се пише „със“, пред в/ф — „във“`);
  const sas = output.match(/(?<![\p{L}])(със|във)\s+(?![сзвф\d])(\p{L}+)/iu);
  if (sas) errors.push(`правопис: „${sas[1]} ${sas[2]}“ — „със“ само пред с/з, „във“ само пред в/ф`);
  const filler = description.match(META_FILLER);
  if (filler) errors.push(`пълнеж/мета фраза: ${filler[0].toLowerCase()}`);
  const advice = (description.match(BUYER_ADVICE) ?? []).filter(m => !source.toLocaleLowerCase("bg-BG").includes(m.toLowerCase()));
  if (advice.length) errors.push(`съвет към купувача вместо факт: ${advice.join(", ")}`);
  // the page after the change must not still have a structural problem (unchanged RESTRUCTURE output is not "done")
  const after = classifySections({ name: src.name, brand: src.brand, description, featuresJson: JSON.stringify(features), sku: src.sku }, ctx);
  if (after.cls === "RESTRUCTURE" || after.cls === "REVIEW") errors.push(`проблемът остава след промяната: ${after.reasons.join("; ")}`);
  if (!features.length) warnings.push("без технически данни");
  return { errors, warnings };
}
