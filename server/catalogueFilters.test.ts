import { describe, expect, it } from "vitest";
import { readCatalogueFilters, withCatalogueFilters } from "../shared/catalogueFilters";

describe("catalogue filters in the URL", () => {
  it("round-trips manufacturers whose names contain spaces, commas or ampersands", () => {
    const search = withCatalogueFilters("", { brands: ["Бултекс 99", "A&B, C"] });
    expect(readCatalogueFilters(search).brands).toEqual(["Бултекс 99", "A&B, C"]);
  });

  it("writes switches as 1 and leaves the default sort out", () => {
    const params = new URLSearchParams(withCatalogueFilters("", { inStock: true, enquiry: true, sort: "relevance", minPrice: "20", maxPrice: "80" }));
    expect(params.get("inStock")).toBe("1");
    expect(params.get("enquiry")).toBe("1");
    expect(params.has("sort")).toBe(false);
    expect(params.get("minPrice")).toBe("20");
    expect(params.get("maxPrice")).toBe("80");
  });

  it("keeps the category path and promotion but returns to page 1", () => {
    const params = new URLSearchParams(withCatalogueFilters("page=3&path=obuvki&promotion=1", { inStock: true }));
    expect(params.get("path")).toBe("obuvki");
    expect(params.get("promotion")).toBe("1");
    expect(params.has("page")).toBe(false);
  });

  it("removes a filter that is cleared", () => {
    const search = withCatalogueFilters("brand=Bsafe&inStock=1&query=обувка", { brands: [], inStock: false, query: "" });
    expect(search).toBe("");
  });

  it("ignores invalid values typed into the address", () => {
    const filters = readCatalogueFilters("sort=bad&minPrice=abc&maxPrice=-5&inStock=yes");
    expect(filters.sort).toBe("relevance");
    expect(filters.minPrice).toBe("");
    expect(filters.maxPrice).toBe("");
    expect(filters.inStock).toBe(false);
  });

  it("reads an empty address as no filters", () => {
    expect(readCatalogueFilters("")).toEqual({ brands: [], inStock: false, enquiry: false, minPrice: "", maxPrice: "", sort: "relevance", query: "" });
  });
});
