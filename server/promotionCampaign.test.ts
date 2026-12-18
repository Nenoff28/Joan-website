import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const service = readFileSync(new URL("./catalogueService.ts", import.meta.url), "utf8");
const router = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const admin = readFileSync(new URL("../client/src/pages/Admin.tsx", import.meta.url), "utf8");
const schema = readFileSync(new URL("../drizzle/schema.ts", import.meta.url), "utf8");

describe("promotion campaigns", () => {
  it("stores scheduled campaigns separately from base product prices", () => {
    expect(schema).toContain("export const promotionCampaigns");
    expect(schema).toContain("discountPercent: decimal");
    expect(schema).toContain("startsAt: timestamp");
    expect(schema).toContain("endsAt: timestamp");
    expect(schema).toContain("export const promotionCampaignProducts");
    expect(schema).toContain("fixedPriceEur: decimal");
    expect(schema).toContain("discountPercent: decimal(\"discountPercent\"");
    expect(schema).toContain("startsAt: timestamp(\"startsAt\")");
    expect(schema).toContain("product base prices remain unchanged");
  });

  it("selects only active campaigns in the current time window and calculates the public price", () => {
    expect(service).toContain("eq(promotionCampaigns.isActive, true)");
    expect(service).toContain("const startsAt = row.linkStartsAt ?? row.campaignStartsAt");
    expect(service).toContain("const endsAt = row.linkEndsAt ?? row.campaignEndsAt");
    expect(service).toContain("if (startsAt > now || (endsAt && endsAt <= now)) continue");
    // The formula lives in shared/campaignPrice.ts so storefront and order requests cannot drift apart.
    expect(readFileSync(new URL("../shared/campaignPrice.ts", import.meta.url), "utf8")).toContain("Math.round(basePrice * (1 - (campaign.discountPercent ?? 0) / 100) * 100) / 100");
    expect(service).toContain("const promotionPrice = campaignPrice(basePrice, activePromotion);");
    expect(service).toContain("EXISTS (SELECT 1 FROM promotion_campaign_products");
  });

  it("protects campaign creation and pause operations by promotions.write", () => {
    expect(router).toContain('promotionCampaigns: permissionProcedure("promotions.read")');
    expect(router).toContain('promotionProducts: permissionProcedure("promotions.read")');
    expect(router).toContain('createPromotionCampaign: permissionProcedure("promotions.write")');
    expect(router).toContain('updatePromotionCampaign: permissionProcedure("promotions.write")');
    expect(router).toContain('deletePromotionCampaign: permissionProcedure("promotions.write")');
    expect(router).toContain('setPromotionCampaignActive: permissionProcedure("promotions.write")');
    expect(router).toContain("productIds: z.array(z.number().int().positive()).min(1).max(1000)");
  });

  it("supports campaign name, dates, SKU/name search and multi-product selection in admin", () => {
    expect(admin).toContain("Промоции на определени продукти");
    expect(admin).toContain("Цяла промоция / кампания");
    expect(admin).toContain('type="datetime-local"');
    expect(admin).toContain("Търсене по име или вътрешен код");
    expect(admin).toContain("trpc.admin.promotionProducts.useQuery");
    expect(admin).toContain("trpc.admin.promotionCategories.useQuery");
    expect(admin).toContain("Категория<select");
    expect(admin).toContain("Подкатегория");
    expect(admin).toContain("selectedSubcategoryId");
    expect(admin).toContain("findPromotionCategory");
    expect(admin).toContain("flattenPromotionDescendants");
    expect(admin).toContain("selectedIds");
    expect(admin).toContain("Маркирай всички показани");
    expect(admin).toContain("Размаркирай всички показани");
    expect(admin).toContain("promotionPreviewPrice");
    expect(admin).toContain("Текуща:");
    expect(admin).toContain("Промо:");
    expect(admin).toContain("Добавяне на много вътрешни кодове");
    expect(admin).toContain("Настройки по продукт");
    expect(admin).toContain("Създай промоция");
    expect(admin).toContain("Редактирай");
    expect(admin).toContain("Изтрий");
    expect(admin).toContain("Спри промоцията");
  });

  it("filters the picker by a selected category branch without changing product prices", () => {
    expect(router).toContain('promotionProducts: permissionProcedure("promotions.read").input');
    expect(router).toContain('promotionCategories: permissionProcedure("promotions.read")');
    expect(service).toContain("export async function getAdminPromotionProducts(categoryId?: number)");
    // Same branch rule as the products list (direct category or the canonical category path); parity is checked against the database in adminProductList.db.test.ts.
    expect(service).toContain("const inCategory = Array.from(await categoryProductIds(db, categoryId));");
  });
});
