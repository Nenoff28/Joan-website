/** URL-derived catalogue filters work identically in the browser and SSR. */
export function isPromotionFilter(search: string): boolean {
  return new URLSearchParams(search).get("promotion") === "1";
}

export function withPromotionFilter(
  path: string,
  search: string,
  enabled: boolean
): string {
  const params = new URLSearchParams(search);
  if (enabled) params.set("promotion", "1");
  else params.delete("promotion");
  const query = params.toString();
  return `${path}${query ? `?${query}` : ""}`;
}

export type CatalogueSort = "relevance" | "price-asc" | "price-desc" | "name-asc" | "name-desc";
export type CatalogueUrlFilters = { brands: string[]; inStock: boolean; enquiry: boolean; minPrice: string; maxPrice: string; sort: CatalogueSort; query: string };

const catalogueSorts: readonly CatalogueSort[] = ["relevance", "price-asc", "price-desc", "name-asc", "name-desc"];
const priceOrEmpty = (value: string | null) => value && /^\d+(?:[.,]\d*)?$/.test(value) ? value : "";

/** Listing filters live in the URL so Back, reload and a shared link all restore them. */
export function readCatalogueFilters(search: string): CatalogueUrlFilters {
  const params = new URLSearchParams(search);
  const sort = params.get("sort") as CatalogueSort | null;
  return {
    brands: params.getAll("brand").filter(Boolean),
    inStock: params.get("inStock") === "1",
    enquiry: params.get("enquiry") === "1",
    minPrice: priceOrEmpty(params.get("minPrice")),
    maxPrice: priceOrEmpty(params.get("maxPrice")),
    sort: sort && catalogueSorts.includes(sort) ? sort : "relevance",
    query: params.get("query") ?? "",
  };
}

/** Returns the query string (without "?") with `patch` applied; any filter change goes back to page 1. */
export function withCatalogueFilters(search: string, patch: Partial<CatalogueUrlFilters>): string {
  const params = new URLSearchParams(search);
  params.delete("page");
  if (patch.brands) { params.delete("brand"); for (const brand of patch.brands) params.append("brand", brand); }
  for (const key of ["inStock", "enquiry"] as const) if (patch[key] !== undefined) { if (patch[key]) params.set(key, "1"); else params.delete(key); }
  for (const key of ["minPrice", "maxPrice", "query"] as const) if (patch[key] !== undefined) { if (patch[key]) params.set(key, patch[key]!); else params.delete(key); }
  if (patch.sort !== undefined) { if (patch.sort === "relevance") params.delete("sort"); else params.set("sort", patch.sort); }
  return params.toString();
}
