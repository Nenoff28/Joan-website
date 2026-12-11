// Words that are also manufacturer names but in product names mean something else.
const NOT_A_BRAND = new Set(["Хром" /* chrome finish */, "PHILIPS" /* Phillips screwdriver head */, "CAT" /* "Cat Face" toy */, "3M" /* 3 metres */]);
// When both match, the first is the maker and the second is part of the product name ("Timmer Effect Coating").
const PREFER = [["Timmer", "Effect"]];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (name) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}($|[^\\p{L}\\p{N}])`, "iu");

/** The one manufacturer named as a whole word in a product name, or why none is chosen. */
export function brandFromName(productName, manufacturers) {
  let hits = manufacturers.filter((m) => !NOT_A_BRAND.has(m.name) && wordRe(m.name).test(productName));
  // "Bio Plantella" also matches "Plantella": keep the longer name.
  hits = hits.filter((h) => !hits.some((o) => o !== h && o.name.length > h.name.length && wordRe(h.name).test(o.name)));
  for (const [keep, drop] of PREFER) if (hits.some((h) => h.name === keep)) hits = hits.filter((h) => h.name !== drop);
  if (hits.length === 1) return { brand: hits[0].name };
  return { brand: null, reason: hits.length ? `ambiguous: ${hits.map((h) => h.name).join(" + ")}` : "no brand in name" };
}
