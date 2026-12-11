import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canonicalizeAiFeatures, validateAiPayload } from "./aiContentService";

describe("AI product content review and publishing", () => {
  it("enforces the product-content quality limits", () => {
    expect(validateAiPayload({ description: "Описание", features: [], seo_title: "Кратко заглавие", seo_description: "Кратко SEO описание", keywords: "боя, лак", confidence: "висока", source_urls: ["https://example.com/product"] })).toEqual([]);
    expect(validateAiPayload({ description: "Описание", features: [], seo_title: "Кратко заглавие", seo_description: "Кратко SEO описание", keywords: "боя, лак", confidence: "висока", source_urls: [] })).toEqual([]);
    expect(validateAiPayload({ description: "", features: {}, seo_title: "x".repeat(61), seo_description: "x".repeat(201), keywords: "x".repeat(256), confidence: "medium" })).toEqual([
      "description трябва да е непразен текст",
      "seo_title трябва да е до 60 знака",
      "seo_description трябва да е до 200 знака",
      "keywords трябва да е до 255 знака",
      "features трябва да е масив от низове; празен масив е допустим",
      "confidence трябва да е „висока“ или „ниска“",
      "source_urls трябва да съдържа поне един валиден URL",
    ]);
    expect(validateAiPayload({ description: "Няма информация", features: [], seo_title: "Заглавие", seo_description: "Описание", keywords: "ключова дума", confidence: "ниска", source_urls: ["https://example.com"] })).toContain("съдържанието не трябва да съдържа фрази без информационна стойност");
    expect(validateAiPayload({ description: "Описание на продукта. Номинална мощност: 3 kW Номинален обем: 80 л", features: [], seo_title: "Заглавие", seo_description: "Описание", keywords: "ключова дума", confidence: "ниска", source_urls: [] })).toContain("description трябва да е отделен текст, без технически списък");
  });

  it("canonicalizes technical data before publish", () => {
    expect(canonicalizeAiFeatures("Номинална мощност: 3 kW Максимално количество: 177л\nМодел: 9685\nКатегория: Баня\nРазмери:79 x 44 см", "118909")).toEqual([
      "Номинална мощност: 3 kW",
      "Максимално количество: 177 л",
      "Размери: 79 x 44 см",
    ]);
  });

  it("keeps stored AI fields reviewable and publishable, with generation removed", () => {
    const schema = fs.readFileSync(path.resolve(import.meta.dirname, "../drizzle/schema.ts"), "utf8");
    const service = fs.readFileSync(path.resolve(import.meta.dirname, "./aiContentService.ts"), "utf8");
    const router = fs.readFileSync(path.resolve(import.meta.dirname, "./routers.ts"), "utf8");
    const page = fs.readFileSync(path.resolve(import.meta.dirname, "../client/src/pages/AdminAIContent.tsx"), "utf8");
    expect(schema).toContain('mysqlTable("catalogue_product_ai_content"');
    expect(schema).toContain('mysqlTable("catalogue_product_ai_backups"');
    expect(schema).toContain('unique().references(() => catalogueProducts.id)');
    expect(service).not.toContain('callGemini');
    expect(service).not.toContain('google_search');
    expect(service).toContain('aiInputTokens');
    expect(service).toContain('aiOutputTokens');
    expect(service).toContain("aiSearchCount");
    expect(service).toContain('AiAvailabilityFilter');
    expect(service).toContain('AiVisibilityFilter');
    expect(service).toContain('stockQuantity');
    expect(service).toContain('updated-desc');
    expect(service).toContain('descendantCategoryIds');
    expect(service).toContain('catalogueProductCategoryLinks');
    expect(service).toContain('flattenCategoryOptions');
    expect(service).toContain("reviewAdminAiContentBatch");
    expect(service).toContain('action === "approve" ? ["generated", "reviewed"] as const : ["generated", "reviewed", "error"] as const');
    expect(service).toContain('count: counts.get(row.id)');
    expect(service).toContain("validateAiPayload");
    expect(service).toContain("publishApprovedAiContent");
    expect(service).toContain("restoreAiBackups");
    expect(service).toContain("aiFeaturesToJson");
    expect(router).toContain("publishApprovedAiContent");
    expect(router).toContain("restoreAiBackups");
    expect(router).toContain("reviewAiContentBatch");
    for (const gone of ["generateAiContent", "saveAiSettings", "checkFreeAiConnection", "enqueueAiGeneration", "aiQueue:"]) expect(router).not.toContain(gone);
    expect(service).not.toContain("invokeLLM");
    expect(page).not.toContain("generateAiContent");
    expect(page).not.toContain("enqueueAiGeneration");
    expect(page).toContain("admin-ai-workflow-guide");
    expect(page).toContain("toast.success(\"AI съдържанието е запазено.\")");
    expect(page).toContain("Одобри въпреки грешката");
    expect(page).toContain("selectedErrorCount");
    expect(page).toContain('item.aiStatus === "error"');
    expect(page).toContain("utils.admin.aiProductIds.invalidate()");
    expect(page).toContain("Няма одобрени продукти.");
    expect(page).toContain("technicalRows");
    expect(page).toContain("admin-ai-technical-table");
    expect(page).toContain("replace(/\\\\n/g");
  });
});
