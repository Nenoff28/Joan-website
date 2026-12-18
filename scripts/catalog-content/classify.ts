/**
 * Deterministic Product Data Classifier — no AI, no DB. Decides from the catalogue source alone how a product may be processed:
 *   sufficient   – enough facts for the writer (real description or >=2 informative features)
 *   researchable – thin catalogue data, but a brand or a model/size token makes external research worthwhile
 *   insufficient – only a generic name: nothing true can be added, send to manual review (no writer tokens spent)
 *   conflict     – the catalogue contradicts itself: manual review
 */
import { sourceConflicts, type SourceProduct } from "./rules";

export type DataClass = "sufficient" | "researchable" | "insufficient" | "conflict";
export type Classified = { cls: DataClass; tier: "enough" | "limited" | "name-only"; reason: string };

const IDENTITY = /^(модел|model|вътрешен код|internal code|категория|category)\s*:/i;
const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
// model/size token: digits with a unit or dimension, or a Latin/digit code of >=3 chars (e.g. "HS-250", "M8x40")
const MODEL_TOKEN = /\d+\s*(?:мм|см|м|мл|л|кг|гр|г|w|v|а|ah|mm|cm|ml|kg|бр|метра|ет|етажа|части|нива|гнезда|шиш)(?![а-яa-z0-9_])|\d+\s*(?:[хx×*\/в]\s*\d+|[-][кц]а|["″])|[фø№]\s*\d+|(?:^|[\s/])(?:\d+[.,]\d+|\d{2,}|[а-я]{1,6}-?\d+(?:-\d+)?)(?=\s|$)|\b[A-Za-z]{1,6}[-/]?\d{2,}[A-Za-z0-9-]*\b/i;

export function classifySource(src: SourceProduct): Classified {
  const researched = ((src as { research?: { facts?: unknown[] } }).research?.facts?.length ?? 0) > 0; // verified research facts resolve a name/description conflict and count as enough data
  const conflict = researched ? null : sourceConflicts(src);
  if (researched) return { cls: "sufficient", tier: "enough", reason: "потвърдени факти от проучване" };
  if (conflict) return { cls: "conflict", tier: "limited", reason: conflict };
  // a description that just repeats the name (very common in the catalogue) carries no facts: only the text beyond the name counts
  const descFull = text(src.description), desc = descFull.toLocaleLowerCase("bg-BG").split(text(src.name).toLocaleLowerCase("bg-BG")).join(" ").trim().length < 30 ? "" : descFull;
  const feats = src.features.filter(f => !IDENTITY.test(f) && text(f).length > 3);
  if (desc.length >= 60 || feats.length >= 2) return { cls: "sufficient", tier: "enough", reason: `описание ${desc.length} зн., ${feats.length} характеристики` };
  const tier = desc.length || feats.length ? "limited" : "name-only";
  const namedSize = /(?:^|\s)(?:малък|малк[аои]|голям[аои]?|среден|средна|дълга|ниска|xs|s|m|l|xl)(?=\s|$)/i.test(src.name);
  const material = /(?:^|[\s-])(?:метал|метал(?:ен|на|но|ни)|пластмасов[аои]?|чугун|микрофибър)(?=\s|$)/i.test(src.name);
  const purpose = /\sза\s+[а-яa-z]{3,}/i.test(src.name);
  const planting = /(?:^|›\s*)Посадъчен материал$/i.test(src.category ?? "");
  const design = /(?:^|\s)(?:с лагер|гладка|права|мебелна|зидарска|дървесен|български|черен|резерв|мултитул)(?=\s|$)/i.test(src.name);
  const hints = [planting ? "посадъчен материал" : "", design ? "тип или свойство в името" : "", purpose ? "предназначение в името" : "", material ? "материал в името" : "", namedSize ? "размер в името" : "", src.brand ? `марка ${src.brand}` : "", MODEL_TOKEN.test(src.name) ? "модел/размер в името" : ""].filter(Boolean);
  if (hints.length) return { cls: "researchable", tier, reason: `оскъдни данни; ${hints.join(", ")}` };
  return { cls: "insufficient", tier, reason: "само общо име, без марка, модел, размер или описание" };
}

/** Researcher output is accepted only with an https source, a value and a verbatim quote that contains the value. */
export type Fact = { label: string; value: string; url: string; quote: string };
export const acceptFacts = (facts: Fact[] = []) => facts.filter(f => f.url?.startsWith("https://") && f.label && f.value && f.quote && f.quote.toLocaleLowerCase("bg-BG").includes(f.value.toLocaleLowerCase("bg-BG")));

/** Batch pool filter: only the wanted data classes, and never products a human decided on in the dashboard (approved or rejected without re-queue). */
export function poolFilter<T extends { productId: number; source: SourceProduct }>(pool: T[], classes: DataClass[], manual: Record<string, { approved?: unknown; rejected?: unknown; requeue?: unknown }>): T[] {
  return pool.filter(q => {
    const m = manual[q.productId];
    if (m && (m.approved || (m.rejected && !m.requeue))) return false;
    return classes.includes(classifySource(q.source).cls);
  });
}
