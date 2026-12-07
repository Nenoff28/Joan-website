// Size variants: products that differ only by size share `variantGroup` and carry their size in `variantLabel`.

const cyrillicToLatin: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya",
};

/** TypeScript copy of `toLatinSlug` in scripts/lib/product-slug.mjs (kept equal by server/sizeVariants.test.ts). */
export function toLatinSlug(value: string | null | undefined) {
  return Array.from(String(value ?? "").trim().toLocaleLowerCase("bg-BG").normalize("NFD"))
    .map((character) => cyrillicToLatin[character] ?? character)
    .join("")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 150)
    .replace(/-+$/g, "");
}

const letterSize = "XS|S|M|L|XL|XXL|XXXL|[2-5]XL";
// Order matters: the first match wins. Letter sizes are accepted only at the end of the name.
const sizePatterns = [
  /\s№\s?(\d{2})(?=\s|$)/,
  new RegExp(`\\s\\((${letterSize})\\)\\s*$`, "i"),
  new RegExp(`\\s-\\s(${letterSize})\\s*$`),
  /\s\((\d{2})\)\s*$/,
  new RegExp(`\\s(${letterSize})\\s*$`),
];

export function parseSizeVariant(name: string): { baseName: string; sizeLabel: string } | null {
  for (const pattern of sizePatterns) {
    const match = name.match(pattern);
    if (!match || match.index === undefined) continue;
    const baseName = `${name.slice(0, match.index)} ${name.slice(match.index + match[0].length)}`.replace(/\s+/g, " ").replace(/[\s,;-]+$/, "").trim();
    if (baseName) return { baseName, sizeLabel: match[1].toUpperCase() };
  }
  return null;
}

const letterRank: Record<string, number> = { XS: 0, S: 1, M: 2, L: 3, XL: 4, XXL: 5, "2XL": 5, XXXL: 6, "3XL": 6, "4XL": 7, "5XL": 8 };

function sizeRank(label: string): [number, number] {
  const value = label.trim().toUpperCase();
  if (/^\d+(?:[.,]\d+)?$/.test(value)) return [0, Number(value.replace(",", "."))];
  if (value in letterRank) return [1, letterRank[value]];
  return [2, 0];
}

/** Numbers ascending, then XS…5XL, then anything else alphabetically. */
export function compareSizeLabels(a: string, b: string) {
  const [groupA, rankA] = sizeRank(a);
  const [groupB, rankB] = sizeRank(b);
  return groupA - groupB || rankA - rankB || a.localeCompare(b, "bg");
}

export function stripSizeFromName(name: string, sizeLabel: string | null | undefined) {
  if (!sizeLabel) return name;
  const parsed = parseSizeVariant(name);
  return parsed && parsed.sizeLabel === sizeLabel.trim().toUpperCase() ? parsed.baseName : name;
}

export function sizeGroupKey(brand: string | null, baseName: string) {
  return toLatinSlug(`${brand ?? ""} ${baseName}`).slice(0, 160);
}

export type SizeCandidateRow = { id: number; slug: string; sku: string | null; brand: string | null; name: string; rootCategoryName: string; priceEur: string | null; availability: string };
export type ProposedRow = SizeCandidateRow & { proposedGroup: string; proposedLabel: string };

const autoGroupedRootCategories = new Set(["работно облекло"]);

/** Proposes size groups for review; only workwear is grouped automatically, duplicate sizes go to `conflicts`. */
export function proposeSizeVariantGroups(rows: SizeCandidateRow[]): { groups: ProposedRow[]; conflicts: ProposedRow[] } {
  const byKey = new Map<string, ProposedRow[]>();
  for (const row of rows) {
    if (!autoGroupedRootCategories.has(row.rootCategoryName.trim().toLocaleLowerCase("bg-BG"))) continue;
    const parsed = parseSizeVariant(row.name);
    if (!parsed) continue;
    const proposedGroup = sizeGroupKey(row.brand, parsed.baseName);
    if (!proposedGroup) continue;
    const members = byKey.get(proposedGroup) ?? [];
    members.push({ ...row, proposedGroup, proposedLabel: parsed.sizeLabel });
    byKey.set(proposedGroup, members);
  }
  const groups: ProposedRow[] = [];
  const conflicts: ProposedRow[] = [];
  for (const members of Array.from(byKey.values())) {
    if (members.length < 2) continue;
    const labels = new Set(members.map((member) => member.proposedLabel));
    if (labels.size !== members.length) conflicts.push(...members);
    else groups.push(...members.sort((left, right) => compareSizeLabels(left.proposedLabel, right.proposedLabel)));
  }
  return { groups, conflicts };
}
