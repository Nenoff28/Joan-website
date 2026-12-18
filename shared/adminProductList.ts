/** Admin product list filtering and sorting, run on the server so the browser receives one page instead of the whole catalogue. */
export const adminProductSorts = ["updated-desc", "name-asc", "name-desc", "category-asc", "category-desc", "price-asc", "price-desc", "availability-asc", "availability-desc", "publication-asc", "publication-desc", "quality-asc", "quality-desc", "stock-desc", "stock-asc"] as const;
export type AdminProductSort = (typeof adminProductSorts)[number];
export type AdminAvailability = "in_stock" | "on_request" | "out_of_stock";
export type AdminPublicationFilter = "all" | "published" | "hidden" | "archived";

export type AdminListRow = {
  id: number;
  name: string;
  brand: string | null;
  sku: string | null;
  priceCents: number | null;
  availability: AdminAvailability;
  stockQuantity: number | null;
  isActive: boolean;
  isArchived: boolean;
  categoryName: string;
  updatedAt: number;
  /** Published and missing code, price or characteristics (productQualityIssues). */
  needsReview: boolean;
  /** Has a discount label or an old price, as the overview promotions list counts it. */
  hasDiscount: boolean;
};

export type AdminListFilters = {
  search?: string;
  brand?: string;
  /** Ids in the chosen category, directly or through a subcategory link; undefined = no category filter. */
  categoryProductIds?: ReadonlySet<number>;
  availability?: AdminAvailability | "all";
  publication?: AdminPublicationFilter;
  qualityOnly?: boolean;
};

export function filterAdminRows(rows: readonly AdminListRow[], filters: AdminListFilters) {
  const search = filters.search?.trim().toLocaleLowerCase("bg") ?? "";
  const publication = filters.publication ?? "all";
  return rows.filter((row) =>
    (!search || `${row.name} ${row.brand ?? ""} ${row.sku ?? ""}`.toLocaleLowerCase("bg").includes(search))
    && (!filters.brand || row.brand === filters.brand)
    && (!filters.categoryProductIds || filters.categoryProductIds.has(row.id))
    && (!filters.availability || filters.availability === "all" || row.availability === filters.availability)
    && (publication === "all"
      || (publication === "published" && row.isActive && !row.isArchived)
      || (publication === "hidden" && !row.isActive && !row.isArchived)
      || (publication === "archived" && row.isArchived))
    && (!filters.qualityOnly || row.needsReview));
}

const availabilityRank: Record<AdminAvailability, number> = { in_stock: 0, on_request: 1, out_of_stock: 2 };
const publicationRank = (row: AdminListRow) => row.isArchived ? 2 : row.isActive ? 0 : 1;
const byName = (a: AdminListRow, b: AdminListRow) => a.name.localeCompare(b.name, "bg");

export function sortAdminRows(rows: readonly AdminListRow[], sort: AdminProductSort) {
  const compare: Record<AdminProductSort, (a: AdminListRow, b: AdminListRow) => number> = {
    "updated-desc": (a, b) => b.updatedAt - a.updatedAt,
    "name-asc": byName,
    "name-desc": (a, b) => b.name.localeCompare(a.name, "bg"),
    "category-asc": (a, b) => a.categoryName.localeCompare(b.categoryName, "bg") || byName(a, b),
    "category-desc": (a, b) => b.categoryName.localeCompare(a.categoryName, "bg") || byName(a, b),
    "price-asc": (a, b) => (a.priceCents ?? 0) - (b.priceCents ?? 0) || byName(a, b),
    "price-desc": (a, b) => (b.priceCents ?? 0) - (a.priceCents ?? 0) || byName(a, b),
    "availability-asc": (a, b) => availabilityRank[a.availability] - availabilityRank[b.availability] || byName(a, b),
    "availability-desc": (a, b) => availabilityRank[b.availability] - availabilityRank[a.availability] || byName(a, b),
    "publication-asc": (a, b) => publicationRank(a) - publicationRank(b) || byName(a, b),
    "publication-desc": (a, b) => publicationRank(b) - publicationRank(a) || byName(a, b),
    "quality-asc": (a, b) => Number(!a.needsReview) - Number(!b.needsReview) || byName(a, b),
    "quality-desc": (a, b) => Number(!b.needsReview) - Number(!a.needsReview) || byName(a, b),
    "stock-desc": (a, b) => (b.stockQuantity ?? 0) - (a.stockQuantity ?? 0) || byName(a, b),
    "stock-asc": (a, b) => (a.stockQuantity ?? 0) - (b.stockQuantity ?? 0) || byName(a, b),
  };
  // Ties fall back to id, so a product never shows on two pages or on none.
  return [...rows].sort((a, b) => compare[sort](a, b) || (sort === "updated-desc" ? b.id - a.id : a.id - b.id));
}

/** Dashboard counts over every active product, plus the ids of the newest few to show in each queue. */
export function operationsOverview(rows: readonly AdminListRow[]) {
  const active = sortAdminRows(rows.filter((row) => row.isActive), "updated-desc");
  const review = active.filter((row) => row.needsReview);
  const stock = active.filter((row) => row.availability !== "out_of_stock" && (row.stockQuantity ?? 0) <= 2);
  const promotions = active.filter((row) => row.hasDiscount);
  const ids = (list: AdminListRow[], size: number) => list.slice(0, size).map((row) => row.id);
  return {
    metrics: { activeProducts: active.length, promotions: promotions.length, catalogueIssues: review.length, missingPrice: review.filter((row) => row.priceCents === null).length, stockAttention: stock.length },
    qualityIds: ids(review, 12),
    inventoryIds: ids(stock, 12),
    promotionIds: ids(promotions, 24),
  };
}

/** Splits bulk ids so no single SQL statement carries more than `size` of them (packet size and lock time stay small on shared hosting). */
export function inBatches<T>(items: readonly T[], size = 1000): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}
