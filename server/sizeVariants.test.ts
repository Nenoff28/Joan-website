import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { toLatinSlug as scriptSlug } from "../scripts/lib/product-slug.mjs";
import { productPayloadSchema } from "../shared/productValidation";
import { parseCsv, toCsv } from "../scripts/lib/csv.mjs";
import { compareSizeLabels, parseSizeVariant, proposeSizeVariantGroups, sizeGroupKey, stripSizeFromName, toLatinSlug, type SizeCandidateRow } from "../shared/sizeVariants";

const workwear = "Работно облекло";
const row = (id: number, name: string, rootCategoryName = workwear, brand: string | null = "Stenso"): SizeCandidateRow => ({ id, slug: `p-${id}`, sku: String(id), brand, name, rootCategoryName, priceEur: "38.96", availability: "in_stock" });

describe("parseSizeVariant", () => {
  it("recognises shoe numbers and clothing sizes", () => {
    expect(parseSizeVariant("Обувка STRONG WINTERS3 №40 6039")).toEqual({ baseName: "Обувка STRONG WINTERS3 6039", sizeLabel: "40" });
    expect(parseSizeVariant("Обувка STRONG WINTERS3 № 47 6039")?.sizeLabel).toBe("47");
    expect(parseSizeVariant("Елек FLASH черно/бордо (M)")).toEqual({ baseName: "Елек FLASH черно/бордо", sizeLabel: "M" });
    expect(parseSizeVariant("Полугащеризон и яке STAN - S")).toEqual({ baseName: "Полугащеризон и яке STAN", sizeLabel: "S" });
    expect(parseSizeVariant("Елек SPEEDY камуфлаж (2XL)")?.sizeLabel).toBe("2XL");
    expect(parseSizeVariant("Панталон ROYAL (52)")?.sizeLabel).toBe("52");
    expect(parseSizeVariant("Д-р ФРЕШ Ръкавици XL")).toEqual({ baseName: "Д-р ФРЕШ Ръкавици", sizeLabel: "XL" });
    expect(parseSizeVariant("Син работен полугащеризон PLUTON COTTON, XXL")?.baseName).toBe("Син работен полугащеризон PLUTON COTTON");
  });

  it("ignores letters and numbers that are part of a model name", () => {
    expect(parseSizeVariant("Спрей CAR S-600 бял гланц")).toBeNull();
    expect(parseSizeVariant("Мотофреза GARDENIA GD 17 M MEGA")).toBeNull();
    expect(parseSizeVariant("Луна PICCO SL 214 BR/M")).toBeNull();
  });
});

describe("compareSizeLabels", () => {
  it("orders letters, numbers and equivalents", () => {
    expect(["XL", "S", "3XL", "M", "XS", "2XL", "L"].sort(compareSizeLabels)).toEqual(["XS", "S", "M", "L", "XL", "2XL", "3XL"]);
    expect(["XXL", "2XL"].sort(compareSizeLabels)).toEqual(["2XL", "XXL"]);
    expect(["46", "40", "43"].sort(compareSizeLabels)).toEqual(["40", "43", "46"]);
    expect(["M", "42"].sort(compareSizeLabels)).toEqual(["42", "M"]);
  });
});

describe("stripSizeFromName", () => {
  it("removes the size only when it is present", () => {
    expect(stripSizeFromName("Обувка STRONG WINTERS3 №42 6039", "42")).toBe("Обувка STRONG WINTERS3 6039");
    expect(stripSizeFromName("Boot STRONG WINTERS3 6039", "42")).toBe("Boot STRONG WINTERS3 6039");
    expect(stripSizeFromName("Елек FLASH черно/бордо (M)", null)).toBe("Елек FLASH черно/бордо (M)");
  });
});

describe("toLatinSlug", () => {
  it("matches the catalogue script helper", () => {
    for (const value of ["Stenso Обувка STRONG WINTERS3 6039", "Елек FLASH черно/бордо", "  Щипка ЮЯ  "]) expect(toLatinSlug(value)).toBe(scriptSlug(value));
    expect(sizeGroupKey("Stenso", "Обувка STRONG WINTERS3 6039")).toBe("stenso-obuvka-strong-winters3-6039");
  });
});

describe("product payload size fields", () => {
  const valid = { categoryId: 1, slug: "obuvka-strong-42", name: "Обувка STRONG WINTERS3 №42 6039", description: "Работна обувка с метално бомбе.", imageUrl: "/a.webp", gallery: ["/a.webp"], imageAlt: "Обувка STRONG", availability: "in_stock" as const, stockQuantity: 1, features: [], isActive: true };
  const issue = (input: object) => { const result = productPayloadSchema.safeParse({ ...valid, ...input }); return result.success ? null : result.error.issues.map((item) => item.message).join(" "); };

  it("accepts a group with its size and empty fields", () => {
    expect(issue({ variantGroup: "stenso-strong", variantLabel: "42" })).toBeNull();
    expect(issue({ variantGroup: null, variantLabel: null })).toBeNull();
    expect(productPayloadSchema.parse({ ...valid, variantGroup: " ", variantLabel: "" })).toMatchObject({ variantGroup: null, variantLabel: null });
  });

  it("rejects incomplete or malformed size data", () => {
    expect(issue({ variantGroup: "stenso-strong", variantLabel: null })).toContain("Попълнете и размера, и групата.");
    expect(issue({ variantGroup: null, variantLabel: "42" })).toContain("Попълнете и размера, и групата.");
    expect(issue({ variantGroup: "Stenso Strong", variantLabel: "42" })).toContain("Групата може да съдържа само малки латински букви, цифри и тире.");
    expect(issue({ variantGroup: "stenso-strong", variantLabel: "x".repeat(49) })).not.toBeNull();
  });
});

describe("size groups in catalogue listings", () => {
  const service = readFileSync(resolve(process.cwd(), "server/catalogueService.ts"), "utf8");
  const storefront = readFileSync(resolve(process.cwd(), "client/src/components/Storefront.tsx"), "utf8");

  it("keeps one representative per group in SQL and summarises its sizes", () => {
    expect(service).toContain("ROW_NUMBER() OVER (PARTITION BY");
    expect(service).toContain("sizeSummary");
    expect(service).toMatch(/count\s*>=\s*2|count < 2/);
  });

  it("renders a size card that opens the product page instead of adding to the cart", () => {
    expect(storefront).toContain("product.sizeSummary");
    expect(storefront).toContain("stripSizeFromName");
    const sizeBranch = storefront.slice(storefront.indexOf("/* size-group-cart */"), storefront.indexOf("/* /size-group-cart */"));
    expect(sizeBranch.length).toBeGreaterThan(0);
    expect(sizeBranch).toContain("/product/");
    expect(sizeBranch).not.toContain("addItem(");
  });

  it("hides the representative's own size feature on a size card", () => {
    expect(storefront).toContain("!sizes || !/^(размер|size)");
  });
});

describe("size picker on the product page", () => {
  const service = readFileSync(resolve(process.cwd(), "server/catalogueService.ts"), "utf8");
  const productPage = readFileSync(resolve(process.cwd(), "client/src/pages/Product.tsx"), "utf8");

  it("loads the sibling sizes and keeps them out of recommendations", () => {
    expect(service).toContain("sizeVariants");
    expect(service).toMatch(/isNull\(catalogueProducts\.variantGroup\), ne\(catalogueProducts\.variantGroup/);
  });

  it("renders an accessible radio group that navigates to the chosen size", () => {
    const block = productPage.slice(productPage.indexOf("product-size-variants"));
    expect(block).toContain('role="radiogroup"');
    expect(block).toContain('role="radio"');
    expect(block).toContain("aria-checked={variant.isCurrent}");
    expect(block).toContain("setLocation(`/product/${variant.slug}`, { replace: true })");
    expect(block).toContain("ArrowRight");
  });
});

describe("final review fixes", () => {
  const service = readFileSync(resolve(process.cwd(), "server/catalogueService.ts"), "utf8");
  const script = readFileSync(resolve(process.cwd(), "scripts/size-variant-groups.mts"), "utf8");

  it("treats only out_of_stock sizes as sold out (on_request with 0 stock stays orderable)", () => {
    const sizeBlock = service.slice(service.indexOf("const sizeVariants = sizeRows"), service.indexOf(".sort((left, right) => compareSizeLabels(left.label"));
    expect(sizeBlock).toContain('isOutOfStock: size.availability === "out_of_stock" }');
    expect(sizeBlock).not.toContain("stockQuantity");
  });

  it("uses campaign prices for the size price range", () => {
    const summaryBlock = service.slice(service.indexOf("async function sizeSummariesByGroup"), service.indexOf("async function getPublicCataloguePageUncached"));
    expect(summaryBlock).toContain("activePromotionsByProductIds");
    expect(summaryBlock).toContain("campaignPrice(");
  });

  it("applies a CSV only to the product whose id and slug both match", () => {
    expect(script).toContain("WHERE id = ? AND slug = ? AND variantGroup IS NULL AND variantLabel IS NULL");
    expect(script).toMatch(/slug mismatch/i);
  });
});

describe("size variant CSV", () => {
  const bom = String.fromCharCode(0xfeff);
  it("round-trips names with quotes, commas and Cyrillic", () => {
    const rows = [{ id: 1, name: 'Елек "FLASH", черен (M)', proposedGroup: "stenso-elek", proposedLabel: "M" }];
    const text = toCsv(rows, ["id", "name", "proposedGroup", "proposedLabel"]);
    expect(text.startsWith(bom)).toBe(true);
    expect(parseCsv(text)).toEqual([{ id: "1", name: 'Елек "FLASH", черен (M)', proposedGroup: "stenso-elek", proposedLabel: "M" }]);
  });

  it("reads semicolon files saved by a Bulgarian Excel", () => {
    expect(parseCsv(`${bom}id;proposedGroup;proposedLabel\r\n7;stenso-strong;42\r\n`)).toEqual([{ id: "7", proposedGroup: "stenso-strong", proposedLabel: "42" }]);
  });
});

describe("proposeSizeVariantGroups", () => {
  it("groups one workwear model across its sizes", () => {
    const strong = [40, 41, 42, 43, 44, 45, 46, 47].map((size, index) => row(67402 + index, `Обувка STRONG WINTERS3 №${size} 6039`));
    const { groups, conflicts } = proposeSizeVariantGroups(strong);
    expect(conflicts).toEqual([]);
    expect(groups).toHaveLength(8);
    expect(new Set(groups.map((item) => item.proposedGroup))).toEqual(new Set(["stenso-obuvka-strong-winters3-6039"]));
    expect(groups.map((item) => item.proposedLabel)).toEqual(["40", "41", "42", "43", "44", "45", "46", "47"]);
  });

  it("never groups outside workwear, single items or duplicate sizes", () => {
    const { groups, conflicts } = proposeSizeVariantGroups([
      row(1, "Колело №60 1105", "Врати, Обков, Крепежи", null),
      row(2, "Колело №60 1103", "Врати, Обков, Крепежи", null),
      row(3, "Саксия звънец голяма L", "Градина", null),
      row(4, "Саксия звънец голяма M", "Градина", null),
      row(5, "Елек SPEEDY черен/сив (M)"),
      row(6, "Блуза WELBURN полар черна (S)"),
      row(7, "Блуза WELBURN полар черна (M)"),
      row(8, "Блуза WELBURN полар черна (M)"),
    ]);
    expect(groups).toEqual([]);
    expect(conflicts.map((item) => item.id).sort()).toEqual([6, 7, 8]);
  });
});
