// DATABASE test against joan_integrations_test, read-only. Run with INTEGRATIONS_DB_TESTS=1.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAdminOperations, getAdminProductIds, getAdminProductPage, getAdminProducts, getAdminPromotionProducts } from "./catalogueService";
import { productQualityIssues } from "@shared/productQuality";
import { holdDbTestLock } from "./dbTestIsolation";

const enabled = process.env.INTEGRATIONS_DB_TESTS === "1" && /joan_integrations_test/.test(process.env.DATABASE_URL ?? "");
const suite = enabled ? describe : describe.skip;

suite("server-paged admin product list matches the full list it replaces", () => {
  // Registered first: takes the lock before setup and, as the first afterAll, releases it last.
  let releaseLock: (() => Promise<void>) | undefined;
  beforeAll(async () => { releaseLock = await holdDbTestLock("catalogue-visibility"); }, 320_000);
  afterAll(async () => { await releaseLock?.(); });
  it("returns the same counts, brands, category matches and first page as the full list", async () => {
    const all = await getAdminProducts();
    const page = await getAdminProductPage({ page: 1, pageSize: 50 });
    expect(page.total).toBe(all.length);
    expect(page.products).toHaveLength(Math.min(50, all.length));
    expect(page.reviewCount).toBe(all.filter((product) => product.isActive && productQualityIssues(product).length > 0).length);
    expect(page.hiddenCount).toBe(all.filter((product) => !product.isActive && !product.isArchived).length);
    expect(page.brands.length).toBe(new Set(all.map((product) => product.brand?.trim()).filter(Boolean)).size);
    const newest = [...all].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() || b.id - a.id).slice(0, 50);
    expect(page.products.map((product) => product.id)).toEqual(newest.map((product) => product.id));
    expect(page.products[0]).toEqual(newest[0]);

    const categoryId = all[0].categoryId;
    const inCategory = await getAdminProductIds({ categoryId });
    expect(inCategory.length).toBe(all.filter((product) => product.categoryId === categoryId || product.subcategoryIds.includes(categoryId)).length);
  }, 60_000);

  it("never shows a product on two pages", async () => {
    const pages = await Promise.all([1, 2, 3].map((page) => getAdminProductPage({ page, pageSize: 50, sort: "stock-asc" })));
    const ids = pages.flatMap((result) => result.products.map((product) => product.id));
    expect(new Set(ids).size).toBe(ids.length);
  }, 60_000);

  it("computes the overview from light rows with the same numbers and queues as the full list", async () => {
    const all = await getAdminProducts();
    const active = all.filter((product) => product.isActive).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() || b.id - a.id);
    const review = active.filter((product) => productQualityIssues(product).length > 0);
    const stock = active.filter((product) => product.availabilityCode !== "out_of_stock" && (product.stockQuantity ?? 0) <= 2);
    const promos = active.filter((product) => Boolean(product.discount || product.oldPrice));
    const operations = await getAdminOperations();
    expect(operations.metrics).toMatchObject({ activeProducts: active.length, promotions: promos.length, catalogueIssues: review.length, missingPrice: review.filter((product) => !product.price).length, stockAttention: stock.length });
    expect(operations.qualityQueue.map((product) => product.id)).toEqual(review.slice(0, 12).map((product) => product.id));
    expect(operations.qualityQueue[0]?.issues).toEqual(productQualityIssues(review[0]));
    expect(operations.inventoryQueue.map((product) => product.id)).toEqual(stock.slice(0, 12).map((product) => product.id));
    expect(operations.promotions.map((product) => product.id)).toEqual(promos.slice(0, 24).map((product) => product.id));
  }, 60_000);

  it("gives the promotion pickers the same active, priced products and fields, also per category", async () => {
    const all = await getAdminProducts();
    const fields = (product: { id: number; name: string; sku?: string; image: string; price?: string; oldPrice?: string; discount?: string; isActive: boolean; availability: string; availabilityCode?: string }) => ({ id: product.id, name: product.name, sku: product.sku, image: product.image, price: product.price, oldPrice: product.oldPrice, discount: product.discount, isActive: product.isActive, availability: product.availability, availabilityCode: product.availabilityCode });
    const expected = all.filter((product) => product.isActive && product.price).map(fields).sort((a, b) => a.id - b.id);
    const light = await getAdminPromotionProducts();
    expect(light.map(fields).sort((a, b) => a.id - b.id)).toEqual(expected);
    // A direct category and a parent reached only through the category links.
    const linkedParent = all.flatMap((product) => product.subcategoryIds).find((id) => !all.some((product) => product.categoryId === id));
    for (const categoryId of [all[0].categoryId, linkedParent].filter((id): id is number => Boolean(id))) {
      const inCategory = await getAdminPromotionProducts(categoryId);
      const expectedIds = all.filter((product) => product.isActive && product.price && (product.categoryId === categoryId || product.subcategoryIds.includes(categoryId))).map((product) => product.id).sort((a, b) => a - b);
      expect(expectedIds.length).toBeGreaterThan(0);
      expect(inCategory.map((product) => product.id).sort((a, b) => a - b)).toEqual(expectedIds);
      const page = await getAdminProductPage({ categoryId, publication: "published", pageSize: 100, page: 1, sort: "updated-desc" });
      expect(page.total).toBe(all.filter((product) => product.isActive && (product.categoryId === categoryId || product.subcategoryIds.includes(categoryId))).length);
    }
    expect(linkedParent).toBeDefined();
    expect(JSON.stringify(light).length).toBeLessThan(JSON.stringify(all).length / 5);
  }, 60_000);
});
