import { and, asc, count, desc, eq, exists, gt, inArray, isNull, like, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { isDeepStrictEqual } from "node:util";
import { aiContentSettings, aiGenerationBatches, aiGenerationDailyUsage, aiGenerationJobs, catalogueProductAiBackups, catalogueProductAiContent, catalogueCategories, catalogueProductCategoryLinks, catalogueProducts, promotionCampaignProducts, promotionCampaigns } from "../drizzle/schema";
import { isLegacyOption, protectedFeatureRows, restoreEditorialFeatures } from "../shared/catalogueProtectedFeatures";
import { getDb } from "./db";
import { legacyCategoryRootsByPublicSlug } from "./productCategoryAssignments";
import { alignInternalCodeFeatures, splitProductDescription } from "./technicalSpecifications";

export type AiContentStatus = "pending" | "generated" | "reviewed" | "published" | "error";
export type AiContentConfidence = "high" | "low";
export type AiAvailabilityFilter = "all" | "in_stock" | "not_in_stock";
export type AiVisibilityFilter = "all" | "visible" | "hidden";
export type AiContentSort = "confidence-low" | "name-asc" | "name-desc" | "stock-desc" | "stock-asc" | "updated-desc" | "updated-asc";

async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Базата данни временно не е достъпна." });
  return db;
}

type AiCategoryRow = Pick<typeof catalogueCategories.$inferSelect, "id" | "name" | "slug" | "legacyCategoryId" | "legacyParentCategoryId" | "parentId" | "sortOrder" | "isActive" | "isArchived">;

function categoryParentId(row: AiCategoryRow, rows: AiCategoryRow[]) {
  if (row.parentId != null) return row.parentId;
  const publicRoot = rows.find(candidate => candidate.legacyCategoryId == null && candidate.slug && (legacyCategoryRootsByPublicSlug[candidate.slug] ?? []).includes(row.legacyCategoryId ?? row.legacyParentCategoryId ?? -1));
  if (publicRoot) return publicRoot.id;
  if (row.legacyParentCategoryId == null) return null;
  const legacyParent = rows.find(candidate => candidate.legacyCategoryId === row.legacyParentCategoryId);
  if (legacyParent) return legacyParent.id;
  return null;
}

async function getCategoryRows(db: Awaited<ReturnType<typeof database>>) {
  return db.select({ id: catalogueCategories.id, name: catalogueCategories.name, slug: catalogueCategories.slug, legacyCategoryId: catalogueCategories.legacyCategoryId, legacyParentCategoryId: catalogueCategories.legacyParentCategoryId, parentId: catalogueCategories.parentId, sortOrder: catalogueCategories.sortOrder, isActive: catalogueCategories.isActive, isArchived: catalogueCategories.isArchived }).from(catalogueCategories).where(eq(catalogueCategories.isArchived, false));
}

function descendantCategoryIds(selectedId: number, rows: AiCategoryRow[]) {
  const ids = new Set<number>([selectedId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      const parentId = categoryParentId(row, rows);
      if (!ids.has(row.id) && parentId != null && ids.has(parentId)) {
        ids.add(row.id);
        changed = true;
      }
    }
  }
  return Array.from(ids);
}

function flattenCategoryOptions(rows: AiCategoryRow[], counts = new Map<number, number>()) {
  const children = new Map<number | null, AiCategoryRow[]>();
  for (const row of rows.filter(item => (item.isActive || item.legacyCategoryId != null) && !item.isArchived)) {
    const parentId = categoryParentId(row, rows);
    const current = children.get(parentId) ?? [];
    current.push(row);
    children.set(parentId, current);
  }
  const result: Array<{ id: number; name: string; count: number }> = [];
  const visit = (parentId: number | null, depth: number) => {
    const siblings = (children.get(parentId) ?? []).sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, "bg") || left.id - right.id);
    for (const row of siblings) {
      result.push({ id: row.id, name: `${depth ? `${"— ".repeat(depth)}` : ""}${row.name}`, count: counts.get(row.id) ?? 0 });
      visit(row.id, depth + 1);
    }
  };
  visit(null, 0);
  return result;
}

function parseSourceUrls(value: string | null) {
  if (!value) return [] as string[];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return value.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
  }
}

function formatLegacyFeatures(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(item => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        const label = typeof record.name === "string" ? record.name : typeof record.label === "string" ? record.label : "";
        const content = typeof record.value === "string" ? record.value : typeof record.description === "string" ? record.description : "";
        return label && content ? `${label}: ${content}` : label || content;
      }
      return "";
    }).filter(Boolean).join("\n");
  } catch {
    return value;
  }
  return value;
}

function mapRow(row: { product: typeof catalogueProducts.$inferSelect; category: typeof catalogueCategories.$inferSelect; ai: typeof catalogueProductAiContent.$inferSelect | null; backup: typeof catalogueProductAiBackups.$inferSelect | null }) {
  return {
    productId: row.product.id,
    name: row.product.name,
    slug: row.product.slug,
    sku: row.product.sku,
    brand: row.product.brand,
    imageUrl: row.product.imageUrl,
    categoryName: row.category.name,
    oldDescription: row.product.description,
    oldFeatures: formatLegacyFeatures(row.product.featuresJson),
    oldSeoTitle: row.product.legacyMetaTitleBg,
    oldSeoDescription: row.product.legacyMetaDescriptionBg,
    oldKeywords: row.product.legacySeoKeywordBg,
    isActive: row.product.isActive,
    isArchived: row.product.isArchived,
    availability: row.product.availability,
    stockQuantity: row.product.stockQuantity,
    aiStatus: row.ai?.aiStatus ?? "pending",
    aiProvider: row.ai?.aiProvider ?? null,
    aiModel: row.ai?.aiModel ?? null,
    aiDescription: row.ai?.aiDescription ?? null,
    aiFeatures: row.ai?.aiFeatures ?? null,
    aiSeoTitle: row.ai?.aiSeoTitle ?? null,
    aiSeoDescription: row.ai?.aiSeoDescription ?? null,
    aiKeywords: row.ai?.aiKeywords ?? null,
    aiSourceUrls: parseSourceUrls(row.ai?.aiSourceUrls ?? null),
    aiConfidence: row.ai?.aiConfidence ?? null,
    aiError: row.ai?.aiError ?? null,
    aiGeneratedAt: row.ai?.aiGeneratedAt ?? null,
    aiInputTokens: row.ai?.aiInputTokens ?? null,
    aiOutputTokens: row.ai?.aiOutputTokens ?? null,
    aiSearchCount: row.ai?.aiSearchCount ?? 0,
    canRestore: Boolean(row.backup && !row.backup.restoredAt),
  };
}

export async function getAdminAiContent(input?: { status?: AiContentStatus; confidence?: AiContentConfidence; query?: string; categoryId?: number; availability?: AiAvailabilityFilter; visibility?: AiVisibilityFilter; sort?: AiContentSort; page?: number; pageSize?: number }) {
  const db = await database();
  const page = input?.page ?? 1;
  const pageSize = input?.pageSize ?? 50;
  const categoryRows = input?.categoryId ? await getCategoryRows(db) : [];
  const categoryIds = input?.categoryId ? descendantCategoryIds(input.categoryId, categoryRows) : [];
  const conditions = [eq(catalogueProducts.isArchived, false), eq(catalogueCategories.isArchived, false)];
  if (input?.status) conditions.push(eq(catalogueProductAiContent.aiStatus, input.status));
  if (input?.confidence) conditions.push(eq(catalogueProductAiContent.aiConfidence, input.confidence));
  if (input?.categoryId) conditions.push(or(
    inArray(catalogueProducts.categoryId, categoryIds),
    exists(db.select({ one: sql`1` }).from(catalogueProductCategoryLinks).where(and(eq(catalogueProductCategoryLinks.productId, catalogueProducts.id), inArray(catalogueProductCategoryLinks.categoryId, categoryIds)))),
  )!);
  if (input?.availability === "in_stock") conditions.push(gt(catalogueProducts.stockQuantity, 0));
  if (input?.availability === "not_in_stock") conditions.push(lte(catalogueProducts.stockQuantity, 0));
  if (input?.visibility === "visible") conditions.push(eq(catalogueProducts.isActive, true));
  if (input?.visibility === "hidden") conditions.push(eq(catalogueProducts.isActive, false));
  const query = input?.query?.trim();
  if (query) conditions.push(or(like(catalogueProducts.name, `%${query}%`), like(catalogueProducts.sku, `%${query}%`), like(catalogueProducts.brand, `%${query}%`))!);
  const ordering: SQL[] = input?.sort === "name-asc"
    ? [asc(catalogueProducts.name), asc(catalogueProducts.id)]
    : input?.sort === "name-desc"
      ? [desc(catalogueProducts.name), asc(catalogueProducts.id)]
      : input?.sort === "stock-desc"
        ? [desc(catalogueProducts.stockQuantity), asc(catalogueProducts.name), asc(catalogueProducts.id)]
        : input?.sort === "stock-asc"
          ? [asc(catalogueProducts.stockQuantity), asc(catalogueProducts.name), asc(catalogueProducts.id)]
          : input?.sort === "updated-desc"
            ? [desc(catalogueProductAiContent.updatedAt), asc(catalogueProducts.name), asc(catalogueProducts.id)]
            : input?.sort === "updated-asc"
              ? [asc(catalogueProductAiContent.updatedAt), asc(catalogueProducts.name), asc(catalogueProducts.id)]
              : [desc(sql`CASE WHEN ${catalogueProductAiContent.aiConfidence} = 'low' THEN 1 ELSE 0 END`), asc(catalogueProducts.name), asc(catalogueProducts.id)];

  const [rows, totals, statusCounts] = await Promise.all([
    db.select({ product: catalogueProducts, category: catalogueCategories, ai: catalogueProductAiContent, backup: catalogueProductAiBackups })
      .from(catalogueProducts)
      .innerJoin(catalogueCategories, eq(catalogueProducts.categoryId, catalogueCategories.id))
      .leftJoin(catalogueProductAiContent, eq(catalogueProductAiContent.productId, catalogueProducts.id))
      .leftJoin(catalogueProductAiBackups, eq(catalogueProductAiBackups.productId, catalogueProducts.id))
      .where(and(...conditions))
      .orderBy(...ordering)
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: count() })
      .from(catalogueProducts)
      .innerJoin(catalogueCategories, eq(catalogueProducts.categoryId, catalogueCategories.id))
      .leftJoin(catalogueProductAiContent, eq(catalogueProductAiContent.productId, catalogueProducts.id))
      .where(and(...conditions)),
    db.select({ status: catalogueProductAiContent.aiStatus, total: count() })
      .from(catalogueProducts)
      .innerJoin(catalogueCategories, eq(catalogueProducts.categoryId, catalogueCategories.id))
      .leftJoin(catalogueProductAiContent, eq(catalogueProductAiContent.productId, catalogueProducts.id))
      .where(and(eq(catalogueProducts.isArchived, false), eq(catalogueCategories.isArchived, false)))
      .groupBy(catalogueProductAiContent.aiStatus),
  ]);

  const counts: Record<AiContentStatus, number> = { pending: 0, generated: 0, reviewed: 0, published: 0, error: 0 };
  for (const item of statusCounts) counts[(item.status ?? "pending") as AiContentStatus] = Number(item.total ?? 0);
  return { items: rows.map(mapRow), total: Number(totals[0]?.total ?? 0), page, pageSize, counts };
}

export async function saveAdminAiContent(input: {
  productId: number;
  aiProvider?: string | null;
  aiModel?: string | null;
  aiStatus: AiContentStatus;
  aiDescription?: string | null;
  aiFeatures?: string | null;
  aiSeoTitle?: string | null;
  aiSeoDescription?: string | null;
  aiKeywords?: string | null;
  aiSourceUrls?: string[];
  aiConfidence?: AiContentConfidence | null;
  aiError?: string | null;
  aiGeneratedAt?: string | null;
  aiInputTokens?: number | null;
  aiOutputTokens?: number | null;
  aiSearchCount?: number | null;
}) {
  const db = await database();
  const [product] = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).where(eq(catalogueProducts.id, input.productId)).limit(1);
  if (!product) throw new TRPCError({ code: "NOT_FOUND", message: "Продуктът не е намерен." });
  const values: typeof catalogueProductAiContent.$inferInsert = {
    productId: input.productId,
    aiStatus: input.aiStatus,
    aiDescription: input.aiDescription?.trim() || null,
    aiFeatures: input.aiFeatures?.trim() || null,
    aiSeoTitle: input.aiSeoTitle?.trim() || null,
    aiSeoDescription: input.aiSeoDescription?.trim() || null,
    aiKeywords: input.aiKeywords?.trim() || null,
    aiConfidence: input.aiConfidence ?? null,
    aiError: input.aiError?.trim() || null,
    ...(input.aiSourceUrls !== undefined ? { aiSourceUrls: JSON.stringify(input.aiSourceUrls) } : {}),
    ...(input.aiGeneratedAt !== undefined ? { aiGeneratedAt: input.aiGeneratedAt ? new Date(input.aiGeneratedAt) : null } : {}),
    ...(input.aiProvider !== undefined ? { aiProvider: input.aiProvider?.trim() || null } : {}),
    ...(input.aiModel !== undefined ? { aiModel: input.aiModel?.trim() || null } : {}),
    ...(input.aiInputTokens !== undefined ? { aiInputTokens: input.aiInputTokens ?? null } : {}),
    ...(input.aiOutputTokens !== undefined ? { aiOutputTokens: input.aiOutputTokens ?? null } : {}),
    ...(input.aiSearchCount !== undefined ? { aiSearchCount: input.aiSearchCount ?? 0 } : {}),
  };
  await db.insert(catalogueProductAiContent).values(values).onDuplicateKeyUpdate({ set: values });
  return { success: true } as const;
}

export async function reviewAdminAiContent(productId: number, action: "approve" | "reject") {
  const db = await database();
  const [product] = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).where(eq(catalogueProducts.id, productId)).limit(1);
  if (!product) throw new TRPCError({ code: "NOT_FOUND", message: "Продуктът не е намерен." });
  const nextStatus = action === "approve" ? "reviewed" as const : "pending" as const;
  await db.insert(catalogueProductAiContent).values({ productId, aiStatus: nextStatus, aiError: null }).onDuplicateKeyUpdate({ set: { aiStatus: nextStatus, aiError: null } });
  return { success: true, aiStatus: nextStatus } as const;
}

export async function reviewAdminAiContentBatch(productIds: number[], action: "approve" | "reject") {
  const db = await database();
  const ids = Array.from(new Set(productIds)).slice(0, 10_000);
  if (!ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Изберете поне един продукт за преглед." });
  const nextStatus = action === "approve" ? "reviewed" as const : "pending" as const;
  const eligibleStatuses = action === "approve" ? ["generated", "reviewed"] as const : ["generated", "reviewed", "error"] as const;
  const rows = await db.select({ productId: catalogueProductAiContent.productId }).from(catalogueProductAiContent).where(and(inArray(catalogueProductAiContent.productId, ids), inArray(catalogueProductAiContent.aiStatus, eligibleStatuses)));
  const eligible = rows.map(row => row.productId);
  const eligibleSet = new Set(eligible);
  const skipped = ids.filter(id => !eligibleSet.has(id));
  if (eligible.length) await db.update(catalogueProductAiContent).set({ aiStatus: nextStatus, aiError: null }).where(inArray(catalogueProductAiContent.productId, eligible));
  return { success: true, aiStatus: nextStatus, reviewed: eligible.length, skipped } as const;
}

export function canonicalizeAiFeatures(value: string | null, sku: string | null | undefined) {
  const normalizedLines = alignInternalCodeFeatures((value ?? "").split(/\\n|\r?\n/).map(item => item.trim()).filter(Boolean), sku);
  const technicalSpecs = splitProductDescription("", normalizedLines).technicalSpecs
    .filter(specification => !/^категория$|^category$/i.test(specification.label.trim()));
  return technicalSpecs.length
    ? technicalSpecs.map(specification => `${specification.label}: ${specification.value}`)
    : normalizedLines;
}

function aiFeaturesToJson(value: string | null, sku: string | null | undefined) {
  return JSON.stringify(canonicalizeAiFeatures(value, sku));
}

const AI_EDITABLE_PRODUCT_COLUMNS = new Set(["description", "featuresJson", "legacyMetaTitleBg", "legacyMetaDescriptionBg", "legacySeoKeywordBg", "updatedAt"]);

export async function publishApprovedAiContent(productIds?: number[]) {
  const db = await database();
  const ids = productIds?.length ? Array.from(new Set(productIds)).slice(0, 10_000) : null;
  let published = 0;
  const skipped: number[] = [];
  await db.transaction(async tx => {
    const rows = await tx.select({ product: catalogueProducts, ai: catalogueProductAiContent })
      .from(catalogueProducts)
      .innerJoin(catalogueProductAiContent, eq(catalogueProductAiContent.productId, catalogueProducts.id))
      .where(ids ? and(inArray(catalogueProducts.id, ids), eq(catalogueProductAiContent.aiStatus, "reviewed")) : eq(catalogueProductAiContent.aiStatus, "reviewed"))
      .orderBy(asc(catalogueProducts.id)).for("update");
    if (ids) {
      const found = new Set(rows.map(row => row.product.id));
      for (const id of ids) if (!found.has(id)) skipped.push(id);
    }
    for (const row of rows) {
      const canonicalFeatures = canonicalizeAiFeatures(row.ai.aiFeatures, row.product.sku).filter(feature => !isLegacyOption(feature));
      const publishValidationErrors = validateAiPayload({
        description: row.ai.aiDescription ?? "",
        features: canonicalFeatures,
        seo_title: row.ai.aiSeoTitle ?? "",
        seo_description: row.ai.aiSeoDescription ?? "",
        keywords: row.ai.aiKeywords ?? "",
        source_urls: [],
        confidence: row.ai.aiConfidence === "high" ? "висока" : row.ai.aiConfidence === "low" ? "ниска" : "",
      });
      if (publishValidationErrors.length) {
        const message = `Публикуването е спряно: ${publishValidationErrors.join("; ")}`;
        await tx.update(catalogueProductAiContent).set({ aiStatus: "error", aiError: message }).where(eq(catalogueProductAiContent.productId, row.product.id));
        skipped.push(row.product.id);
        continue;
      }
      const protectedFeatures = protectedFeatureRows(row.product.featuresJson);
      const commercialLinks = async () => {
        const categories = await tx.select().from(catalogueProductCategoryLinks).where(eq(catalogueProductCategoryLinks.productId, row.product.id)).orderBy(asc(catalogueProductCategoryLinks.id)).for("update");
        const promotions = await tx.select().from(promotionCampaignProducts).where(eq(promotionCampaignProducts.productId, row.product.id)).orderBy(asc(promotionCampaignProducts.id)).for("update");
        const campaigns = await tx.select().from(promotionCampaigns).innerJoin(promotionCampaignProducts, eq(promotionCampaignProducts.campaignId, promotionCampaigns.id))
          .where(eq(promotionCampaignProducts.productId, row.product.id)).orderBy(asc(promotionCampaigns.id)).for("update");
        return { categories, promotions, campaigns };
      };
      const linksBefore = await commercialLinks();
      const [existingBackup] = await tx.select().from(catalogueProductAiBackups).where(eq(catalogueProductAiBackups.productId, row.product.id)).limit(1).for("update");
      if (!existingBackup || existingBackup.restoredAt) {
        const backupValues = { productId: row.product.id, description: row.product.description, featuresJson: row.product.featuresJson, seoTitle: row.product.legacyMetaTitleBg, seoDescription: row.product.legacyMetaDescriptionBg, keywords: row.product.legacySeoKeywordBg, restoredAt: null };
        if (existingBackup) await tx.update(catalogueProductAiBackups).set(backupValues).where(eq(catalogueProductAiBackups.productId, row.product.id));
        else await tx.insert(catalogueProductAiBackups).values(backupValues);
      }
      await tx.update(catalogueProducts).set({ description: row.ai.aiDescription ?? row.product.description, featuresJson: JSON.stringify([...protectedFeatures, ...canonicalFeatures]), legacyMetaTitleBg: row.ai.aiSeoTitle, legacyMetaDescriptionBg: row.ai.aiSeoDescription, legacySeoKeywordBg: row.ai.aiKeywords }).where(eq(catalogueProducts.id, row.product.id));
      await tx.update(catalogueProductAiContent).set({ aiStatus: "published", aiError: null }).where(eq(catalogueProductAiContent.productId, row.product.id));
      const [after] = await tx.select().from(catalogueProducts).where(eq(catalogueProducts.id, row.product.id)).limit(1);
      if (!after || Object.entries(row.product).some(([key, value]) =>
          !AI_EDITABLE_PRODUCT_COLUMNS.has(key) && !isDeepStrictEqual(value, after[key as keyof typeof after])) ||
          !isDeepStrictEqual(protectedFeatures, protectedFeatureRows(after.featuresJson)) ||
          !isDeepStrictEqual(linksBefore, await commercialLinks())) {
        throw new Error(`Променени защитени данни на продукт ${row.product.id}.`);
      }
      published += 1;
    }
  });
  return { published, skipped } as const;
}

export async function restoreAiBackups(productIds: number[]) {
  const db = await database();
  const ids = Array.from(new Set(productIds)).slice(0, 10_000);
  if (!ids.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Изберете поне един продукт." });
  let restored = 0;
  const skipped: number[] = [];
  await db.transaction(async tx => {
    const rows = await tx.select({ product: catalogueProducts, backup: catalogueProductAiBackups })
      .from(catalogueProducts)
      .innerJoin(catalogueProductAiBackups, eq(catalogueProductAiBackups.productId, catalogueProducts.id))
      .where(and(inArray(catalogueProducts.id, ids), isNull(catalogueProductAiBackups.restoredAt)))
      .orderBy(asc(catalogueProducts.id)).for("update");
    const found = new Set(rows.map(row => row.product.id));
    for (const id of ids) if (!found.has(id)) skipped.push(id);
    for (const row of rows) {
      await tx.update(catalogueProducts).set({ description: row.backup.description, featuresJson: restoreEditorialFeatures(row.product.featuresJson, row.backup.featuresJson), legacyMetaTitleBg: row.backup.seoTitle, legacyMetaDescriptionBg: row.backup.seoDescription, legacySeoKeywordBg: row.backup.keywords }).where(eq(catalogueProducts.id, row.product.id));
      await tx.update(catalogueProductAiBackups).set({ restoredAt: new Date() }).where(eq(catalogueProductAiBackups.productId, row.product.id));
      await tx.update(catalogueProductAiContent).set({ aiStatus: "reviewed" }).where(eq(catalogueProductAiContent.productId, row.product.id));
      restored += 1;
    }
  });
  return { restored, skipped } as const;
}

function textField(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

export function validateAiPayload(payload: Record<string, unknown>, options: { requireSourceUrls?: boolean } = {}): string[] {
  const errors: string[] = [];
  const features = payload.features;
  const sourceUrls = payload.source_urls;
  const description = textField(payload.description);
  if (!description) errors.push("description трябва да е непразен текст");
  const descriptionPairs = description.match(/(?:^|\s)[А-ЯA-Z][^:\n]{2,72}:\s*/g) ?? [];
  if (/технически\s+данни|основни\s+характеристики|характеристики\s*:/i.test(description) || descriptionPairs.length >= 2) {
    errors.push("description трябва да е отделен текст, без технически списък");
  }
  if (typeof payload.seo_title !== "string" || payload.seo_title.trim().length > 60) errors.push("seo_title трябва да е до 60 знака");
  if (typeof payload.seo_description !== "string" || payload.seo_description.trim().length > 200) errors.push("seo_description трябва да е до 200 знака");
  if (typeof payload.keywords !== "string" || payload.keywords.trim().length > 255) errors.push("keywords трябва да е до 255 знака");
  if (!Array.isArray(features) || features.some(item => typeof item !== "string" || !item.trim())) errors.push("features трябва да е масив от низове; празен масив е допустим");
  if (typeof payload.confidence !== "string" || !["висока", "ниска"].includes(payload.confidence.trim().toLowerCase())) errors.push('confidence трябва да е „висока“ или „ниска“');
  if (!Array.isArray(sourceUrls) || (options.requireSourceUrls && sourceUrls.length === 0) || sourceUrls.some(item => typeof item !== "string" || !/^https?:\/\//i.test(item))) errors.push("source_urls трябва да съдържа поне един валиден URL");
  const searchableText = [payload.description, payload.seo_title, payload.seo_description, payload.keywords, ...(Array.isArray(features) ? features : [])].filter((value): value is string => typeof value === "string").join(" ").toLowerCase();
  if (/няма информация|не е налично|не е налична|няма данни|неизвестно/.test(searchableText)) errors.push("съдържанието не трябва да съдържа фрази без информационна стойност");
  return errors;
}
export async function getAdminAiCategories(input?: { status?: AiContentStatus; confidence?: AiContentConfidence; query?: string; availability?: AiAvailabilityFilter; visibility?: AiVisibilityFilter }) {
  const db = await database();
  const rows = await getCategoryRows(db);
  const productIds = await getAdminAiProductIds(input);
  const counts = new Map<number, number>();
  if (productIds.length) {
    const primaryRows = await db.select({ productId: catalogueProducts.id, categoryId: catalogueProducts.categoryId }).from(catalogueProducts).where(inArray(catalogueProducts.id, productIds));
    const linkedRows = await db.select({ productId: catalogueProductCategoryLinks.productId, categoryId: catalogueProductCategoryLinks.categoryId }).from(catalogueProductCategoryLinks).where(inArray(catalogueProductCategoryLinks.productId, productIds));
    const assignments = new Map<number, number[]>();
    for (const row of primaryRows) assignments.set(row.productId, [...(assignments.get(row.productId) ?? []), row.categoryId]);
    for (const row of linkedRows) assignments.set(row.productId, [...(assignments.get(row.productId) ?? []), row.categoryId]);
    for (const productCategoryIds of Array.from(assignments.values())) {
      const countedForProduct = new Set<number>();
      for (const assignedId of productCategoryIds) {
        let currentId: number | null = assignedId;
        while (currentId != null && !countedForProduct.has(currentId)) {
          countedForProduct.add(currentId);
          currentId = categoryParentId(rows.find(row => row.id === currentId)!, rows);
        }
      }
      for (const categoryId of Array.from(countedForProduct)) counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
    }
  }
  return flattenCategoryOptions(rows, counts);
}

export async function getAdminAiProductIds(input?: { status?: AiContentStatus; confidence?: AiContentConfidence; query?: string; categoryId?: number; availability?: AiAvailabilityFilter; visibility?: AiVisibilityFilter }) {
  const db = await database();
  const categoryRows = input?.categoryId ? await getCategoryRows(db) : [];
  const categoryIds = input?.categoryId ? descendantCategoryIds(input.categoryId, categoryRows) : [];
  const conditions = [eq(catalogueProducts.isArchived, false), eq(catalogueCategories.isArchived, false)];
  if (input?.status) conditions.push(eq(catalogueProductAiContent.aiStatus, input.status));
  if (input?.confidence) conditions.push(eq(catalogueProductAiContent.aiConfidence, input.confidence));
  if (input?.categoryId) conditions.push(or(
    inArray(catalogueProducts.categoryId, categoryIds),
    exists(db.select({ one: sql`1` }).from(catalogueProductCategoryLinks).where(and(eq(catalogueProductCategoryLinks.productId, catalogueProducts.id), inArray(catalogueProductCategoryLinks.categoryId, categoryIds)))),
  )!);
  if (input?.availability === "in_stock") conditions.push(gt(catalogueProducts.stockQuantity, 0));
  if (input?.availability === "not_in_stock") conditions.push(lte(catalogueProducts.stockQuantity, 0));
  if (input?.visibility === "visible") conditions.push(eq(catalogueProducts.isActive, true));
  if (input?.visibility === "hidden") conditions.push(eq(catalogueProducts.isActive, false));
  const query = input?.query?.trim();
  if (query) conditions.push(or(like(catalogueProducts.name, `%${query}%`), like(catalogueProducts.sku, `%${query}%`), like(catalogueProducts.brand, `%${query}%`))!);
  const rows = await db.select({ id: catalogueProducts.id }).from(catalogueProducts).innerJoin(catalogueCategories, eq(catalogueProducts.categoryId, catalogueCategories.id)).leftJoin(catalogueProductAiContent, eq(catalogueProductAiContent.productId, catalogueProducts.id)).where(and(...conditions)).orderBy(asc(catalogueProducts.name), asc(catalogueProducts.id));
  return rows.map(row => row.id);
}
