import { publicMediaUrl } from "@/lib/media";
/** Catalogue workbench: supports focused category browsing and the dedicated complete product listing. */
import { Breadcrumbs, CategoryIcon, JsonLd, Layout, PageMeta, ProductCard } from "@/components/Storefront";
import { useLanguage } from "@/contexts/LanguageContext";
import { useCatalogue, useCataloguePage } from "@/hooks/useCatalogue";
import type { CatalogueCategory } from "@/hooks/useCatalogue";
import { categoryLabelsFromTokens, categoryPathTokens } from "@/lib/categoryHierarchy";
import { paginationItems } from "@/lib/pagination";
import { isPromotionFilter, withPromotionFilter } from "@shared/catalogueFilters";
import { ArrowRight, ChevronDown, Grid2X2, ListFilter, RotateCcw, Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useRoute, useSearch } from "wouter";
import "./manufacturerFilter.css";

const pathLink = (slug: string, labels: string[] = []) => `/category/${slug}${labels.length ? `?path=${categoryPathTokens(labels).join("~")}` : ""}`;

function CategoryHierarchy({ category, selectedPath, onSelect }: { category: CatalogueCategory; selectedPath: string; onSelect: (path: string[]) => void }) {
  const { language } = useLanguage();
  const en = language === "en";
  return (
    <section className="category-hierarchy-browser" aria-label={`${en ? "Subcategories in" : "Подкатегории в"} ${category.label}`}>
      <div className="category-hierarchy-heading">
        <div><p className="eyebrow">{en ? "Subcategories" : "Подкатегории"}</p><h2>{en ? "Choose a product type" : "Изберете вид продукт"}</h2></div>
        <button type="button" className={!selectedPath ? "is-active" : ""} onClick={() => onSelect([])}>{en ? "All in" : "Всички в"} {category.label}</button>
      </div>
      <div className="category-hierarchy-grid">
        {category.subcategories.map((node, index) => (
          <article key={node.label} className="category-hierarchy-card">
            <button type="button" className={selectedPath === node.label ? "is-active" : ""} onClick={() => onSelect([node.label])}>
              <span>0{index + 1}</span><b>{node.label}</b><ArrowRight size={16} />
            </button>
            {node.children?.length ? <div className="category-hierarchy-leaves">{node.children.map((child) => (
              <button type="button" key={child.label} className={selectedPath === `${node.label} › ${child.label}` ? "is-active" : ""} onClick={() => onSelect([node.label, child.label])}>{child.label}</button>
            ))}</div> : null}
          </article>
        ))}
      </div>
    </section>
  );
}

type SavedView = { sort: string; brands: string[]; inStock: boolean; enquiry: boolean; minPrice: string; maxPrice: string; query: string; scroll: number };
const savedViewKey = (path: string, search: string) => {
  const params = new URLSearchParams(search);
  params.delete("page");
  return `joan:catalogue-view:${path}?${params.toString()}`;
};
// sessionStorage can be unavailable (private mode, SSR) - the view is a convenience, never required.
const readSavedView = (key: string): SavedView | null => {
  try { return JSON.parse(window.sessionStorage.getItem(key) ?? "null"); } catch { return null; }
};
const writeSavedView = (key: string, view: SavedView | null) => {
  try { if (view) window.sessionStorage.setItem(key, JSON.stringify(view)); else window.sessionStorage.removeItem(key); } catch { /* ignore */ }
};

function CataloguePage({ showAll = false }: { showAll?: boolean }) {
  const { language } = useLanguage();
  const en = language === "en";
  const [, params] = useRoute("/category/:slug");
  const [, setLocation] = useLocation();
  const search = useSearch();
  const requestedPage = useMemo(() => {
    const value = Number(new URLSearchParams(search).get("page"));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
  }, [search]);
  const urlQuery = useMemo(() => new URLSearchParams(search).get("query") ?? "", [search]);
  const promotion = isPromotionFilter(search);
  const { categories } = useCatalogue();
  const category = categories.find((item) => item.slug === params?.slug) ?? categories[0];
  const selectedPathTokens = useMemo(() => showAll ? [] : new URLSearchParams(search).get("path")?.split("~").filter(Boolean) ?? [], [search, showAll]);
  const selectedPath = useMemo(() => showAll ? [] : categoryLabelsFromTokens(category?.subcategories ?? [], selectedPathTokens), [category?.subcategories, selectedPathTokens, showAll]);
  const selectedPathLabel = selectedPath.join(" › ");
  const [sort, setSort] = useState("relevance");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedBrands, setSelectedBrands] = useState<string[]>([]);
  const [manufacturerQuery, setManufacturerQuery] = useState("");
  const [query, setQuery] = useState(urlQuery);
  const [inStock, setInStock] = useState(false);
  const [enquiry, setEnquiry] = useState(false);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [page, setPage] = useState(requestedPage);
  const [pageInput, setPageInput] = useState("");
  const resetFilters = () => { setSelectedBrands([]); setManufacturerQuery(""); setQuery(""); setInStock(false); setEnquiry(false); setMinPrice(""); setMaxPrice(""); setSort("relevance"); setPage(1); };
  const setPromotionFilter = (enabled: boolean) => {
    setPage(1);
    setLocation(withPromotionFilter(showAll ? "/products" : `/category/${category.slug}`, search, enabled));
  };
  const clearFilters = () => { resetFilters(); if (promotion) setPromotionFilter(false); };

  // Remember filters, sort and scroll per listing so the browser Back button returns to the same view.
  const viewKey = savedViewKey(showAll ? "/products" : `/category/${category?.slug}`, search);
  const viewKeyRef = useRef(viewKey);
  const lastViewKey = useRef<string | null>(null);
  const scrollRef = useRef(0);
  const pendingScroll = useRef(0);
  const firstSave = useRef(true);
  useEffect(() => {
    if (lastViewKey.current === viewKey) { setPage(requestedPage); return; } // only the page number changed: keep the current filters
    resetFilters(); setFiltersOpen(false); setPage(requestedPage);
    viewKeyRef.current = viewKey;
    lastViewKey.current = viewKey;
    scrollRef.current = 0;
    const saved = readSavedView(viewKey);
    pendingScroll.current = saved?.scroll ?? 0;
    if (!saved) return;
    setSort(saved.sort); setSelectedBrands(saved.brands); setInStock(saved.inStock); setEnquiry(saved.enquiry);
    setMinPrice(saved.minPrice); setMaxPrice(saved.maxPrice);
    if (!urlQuery) setQuery(saved.query);
  }, [category?.slug, selectedPathLabel, requestedPage, showAll, viewKey]);
  const persistView = () => {
    const defaults = sort === "relevance" && !selectedBrands.length && !inStock && !enquiry && !minPrice && !maxPrice && !query;
    writeSavedView(viewKeyRef.current, defaults && scrollRef.current < 50 ? null : { sort, brands: selectedBrands, inStock, enquiry, minPrice, maxPrice, query: urlQuery ? "" : query, scroll: scrollRef.current });
  };
  const persistViewRef = useRef(persistView);
  persistViewRef.current = persistView;
  useEffect(() => {
    if (firstSave.current) { firstSave.current = false; return; }
    persistViewRef.current();
  }, [sort, selectedBrands, inStock, enquiry, minPrice, maxPrice, query]);
  useEffect(() => {
    let timer: number | undefined;
    const onScroll = () => { if (window.location.pathname !== viewKeyRef.current.slice("joan:catalogue-view:".length).split("?")[0]) return; scrollRef.current = window.scrollY; window.clearTimeout(timer); timer = window.setTimeout(() => persistViewRef.current(), 150); };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); window.clearTimeout(timer); };
  }, []);
  const firstUrlQuery = useRef(true);
  useEffect(() => { if (firstUrlQuery.current) { firstUrlQuery.current = false; if (!urlQuery) return; } setQuery(urlQuery); }, [urlQuery]);
  // Reset to page 1 only when the promotion filter actually changes; on first render this used to override ?page=N.
  const lastPromotion = useRef(promotion);
  useEffect(() => { if (lastPromotion.current !== promotion) { lastPromotion.current = promotion; setPage(1); } }, [promotion]);
  useEffect(() => {
    if (showAll || !category || selectedPath.length === 0) return;
    const canonicalPath = categoryPathTokens(selectedPath).join("~");
    if (selectedPathTokens.join("~") !== canonicalPath) setLocation(withPromotionFilter(`/category/${category.slug}`, `path=${canonicalPath}`, promotion), { replace: true });
  }, [category, promotion, selectedPath, selectedPathTokens, setLocation, showAll]);

  const pageSize = 48;
  const catalogueInput = useMemo(() => ({
    page,
    pageSize,
    categorySlug: showAll ? undefined : category?.slug,
    path: selectedPathTokens.length ? selectedPathTokens : undefined,
    query: query || undefined,
    brands: selectedBrands.length ? selectedBrands : undefined,
    availability: [inStock ? "in_stock" : null, enquiry ? "on_request" : null].filter((value): value is "in_stock" | "on_request" => Boolean(value)),
    promotion: promotion || undefined,
    minPrice: minPrice ? Number(minPrice) : undefined,
    maxPrice: maxPrice ? Number(maxPrice) : undefined,
    sort: sort as "relevance" | "price-asc" | "price-desc" | "name-asc" | "name-desc",
  }), [category?.slug, enquiry, inStock, maxPrice, minPrice, page, pageSize, promotion, query, selectedBrands, selectedPathLabel, showAll, sort]);
  const cataloguePage = useCataloguePage(catalogueInput);
  useEffect(() => {
    if (!cataloguePage.data || !pendingScroll.current) return;
    const top = pendingScroll.current;
    pendingScroll.current = 0;
    // Delay past App's ScrollToTop, which also resets scroll on every navigation.
    window.setTimeout(() => window.scrollTo({ top, behavior: "instant" }), 150);
  }, [cataloguePage.data]);
  const brands = cataloguePage.brands;
  const normalizedManufacturerQuery = manufacturerQuery.trim().toLocaleLowerCase("bg-BG");
  const matchingBrands = brands.filter((brand) => !normalizedManufacturerQuery || brand.toLocaleLowerCase("bg-BG").includes(normalizedManufacturerQuery));
  const toggleBrand = (brand: string) => { setSelectedBrands((current) => current.includes(brand) ? current.filter((item) => item !== brand) : [...current, brand]); setPage(1); };
  const totalPages = Math.max(1, Math.ceil(cataloguePage.total / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visiblePages = useMemo(() => paginationItems(totalPages, currentPage), [currentPage, totalPages]);
  const pageProducts = cataloguePage.products;
  const goToPage = (target: number) => {
    const next = Math.max(1, Math.min(totalPages, Math.floor(target) || 1));
    setPage(next);
    setPageInput("");
    const nextSearch = new URLSearchParams(search);
    if (next > 1) nextSearch.set("page", String(next)); else nextSearch.delete("page");
    const nextPath = showAll ? "/products" : `/category/${category.slug}`;
    setLocation(nextSearch.toString() ? `${nextPath}?${nextSearch.toString()}` : nextPath, { replace: true });
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  };
  useEffect(() => { if (cataloguePage.data && page > totalPages) setPage(totalPages); }, [cataloguePage.data, page, totalPages]);
  const navigateToCatalogue = (href: string) => { setPage(1); setFiltersOpen(false); setLocation(href); };
  const selectSubcategory = (path: string[]) => navigateToCatalogue(withPromotionFilter(`/category/${category.slug}`, path.length ? `path=${categoryPathTokens(path).join("~")}` : "", promotion));
  const promotionsTitle = en ? "Promotional products" : "Продукти на промоция";
  const promotionsDescription = en ? "Browse all promotional products. Filter by manufacturer, availability and price." : "Разгледайте всички продукти на промоция. Филтрирайте по производител, наличност и цена.";
  const title = showAll ? (promotion ? promotionsTitle : en ? "All products" : "Всички продукти") : category.label;
  const description = showAll ? (promotion ? promotionsDescription : en ? "Joan’s full catalogue — filter by manufacturer, availability, price and name." : "Пълният каталог на Жоан — филтрирайте по производител, наличност, цена и име.") : category.description;
  const listingTitle = promotion ? promotionsTitle : selectedPathLabel ? `${en ? "Products in" : "Продукти в"} ${selectedPathLabel}` : showAll ? (en ? "All available products" : "Всички налични продукти") : `${en ? "Products in" : "Продукти в"} ${category.label}`;

  return (
    <Layout>
      <PageMeta title={title} description={description} canonicalUrl={typeof window === "undefined" ? undefined : `${window.location.origin}${showAll ? `${promotion ? "/products?promotion=1" : "/products"}${page > 1 ? `${promotion ? "&" : "?"}page=${page}` : ""}` : `/category/${category.slug}`}`} metaRobots="index,follow" />
      <JsonLd />
      <main>
        <div className="page-frame category-shell">
          <Breadcrumbs items={showAll ? [{ label: title }] : [{ label: category.label }]} />
          {showAll ? (
            <section className="all-products-hero">
              <p className="eyebrow">{promotion ? (en ? "Promotions" : "Промоции") : en ? "Full catalogue" : "Пълен каталог"}</p><h1>{title}</h1><p>{promotion ? promotionsDescription : en ? "Browse all published products or go to a specific category and subcategory." : "Разгледайте всички публикувани артикули или преминете към конкретна категория и подкатегория."}</p>
              <div>{categories.map((item) => <Link key={item.slug} href={`/category/${item.slug}${promotion ? "?promotion=1" : ""}`}><CategoryIcon icon={item.icon} size={16} /> {item.label}</Link>)}</div>
            </section>
          ) : (
            <>
              <section className="category-hero">
                <img src={publicMediaUrl(category.image)} alt={`${category.label} — ${category.description}`} /><div className="category-hero-overlay" />
                <div className="category-hero-content">
                  <p className="eyebrow">{en ? "Joan catalogue" : "Каталог Жоан"}</p><h1>{category.label}</h1><p>{category.description}</p>
                  {selectedPathLabel && <div className="category-hero-path"><span>{selectedPath.join(" / ")}</span><button type="button" onClick={() => selectSubcategory([])}>{en ? "All in" : "Всички в"} {category.label}</button></div>}
                </div>
              </section>
              {!selectedPathLabel && <CategoryHierarchy category={category} selectedPath={selectedPathLabel} onSelect={selectSubcategory} />}
            </>
          )}
          <div className="category-content-row">
            <aside className={`filter-panel ${filtersOpen ? "is-open" : ""}`} aria-label={en ? "Filters" : "Филтри"}>
              <div className="filter-heading"><b>{en ? "Filters" : "Филтри"}</b><button type="button" onClick={() => setFiltersOpen(false)}>{en ? "Close" : "Затвори"}</button></div>
              <label className="filter-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={showAll ? (en ? "Search all products" : "Търсете във всички продукти") : (en ? "Search this category" : "Търсете в категорията")} /></label>
              <details open><summary>{en ? "Offers" : "Предложения"} <ChevronDown size={16} /></summary><div className="filter-options"><label><input type="checkbox" checked={promotion} onChange={(event) => setPromotionFilter(event.target.checked)} /> <span>{en ? "Promotion" : "Промоция"}</span></label></div></details>
              <details className="manufacturer-filter">
                <summary>{en ? "Manufacturer" : "Производител"}{selectedBrands.length ? <b>{selectedBrands.length}</b> : null} <ChevronDown size={16} /></summary>
                <div className="manufacturer-filter-content">
                  <label className="manufacturer-filter-search"><Search size={14} /><span className="sr-only">{en ? "Search manufacturer" : "Търсене на производител"}</span><input value={manufacturerQuery} onChange={(event) => setManufacturerQuery(event.target.value)} placeholder={en ? "Search manufacturer" : "Търсене на производител"} /></label>
                  <div className="manufacturer-filter-actions">{selectedBrands.length ? <button type="button" onClick={() => { setSelectedBrands([]); setPage(1); }}>{en ? "Clear selected" : "Изчисти избраните"}</button> : <span>{en ? "Select one or more" : "Изберете един или повече"}</span>}</div>
                  <div className="filter-options manufacturer-filter-options">{matchingBrands.map((brand) => <label key={brand}><input type="checkbox" value={brand} checked={selectedBrands.includes(brand)} onChange={() => toggleBrand(brand)} /> <span>{brand}</span></label>)}</div>
                  {matchingBrands.length === 0 && normalizedManufacturerQuery ? <p className="manufacturer-empty">{en ? "No manufacturer found." : "Няма намерен производител."}</p> : null}
                </div>
              </details>
              <details open><summary>{en ? "Availability" : "Наличност"} <ChevronDown size={16} /></summary><div className="filter-options muted-options"><label><input type="checkbox" checked={inStock} onChange={(event) => setInStock(event.target.checked)} /> <span>{en ? "In stock" : "На склад"}</span></label><label><input type="checkbox" checked={enquiry} onChange={(event) => setEnquiry(event.target.checked)} /> <span>{en ? "On request" : "По запитване"}</span></label></div></details>
              <details open><summary>{en ? "Price (€)" : "Цена (€)"} <ChevronDown size={16} /></summary><div className="filter-price-range"><input value={minPrice} min="0" onChange={(event) => setMinPrice(event.target.value)} type="number" inputMode="decimal" placeholder={en ? "From" : "От"} /><input value={maxPrice} min="0" onChange={(event) => setMaxPrice(event.target.value)} type="number" inputMode="decimal" placeholder={en ? "To" : "До"} /></div></details>
              <button type="button" className="filter-reset" onClick={clearFilters}><RotateCcw size={14} /> {en ? "Clear filters" : "Изчисти филтрите"}</button>
            </aside>
            <section className={`listing-content ${selectedPathLabel ? "is-selected-subcategory" : ""}`}>
              {!selectedPathLabel && !showAll && <div className="listing-heading"><div><p className="eyebrow">{showAll ? (en ? "Full catalogue" : "Пълен каталог") : (en ? "Selected products" : "Подбрани продукти")}</p><h2>{listingTitle}</h2><p>{en ? "Search, filter and sort catalogue products by manufacturer, availability and price." : "Търсете, филтрирайте и подредете каталожните артикули по производител, наличност и цена."}</p></div><button type="button" className="mobile-filter" onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={18} /> {en ? "Filters" : "Филтри"}</button></div>}
              <div className="listing-tools">
                {selectedPathLabel && <button type="button" className="mobile-filter selected-path-filter" onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={18} /> {en ? "Filters" : "Филтри"}</button>}
                <span><Grid2X2 size={17} /> <b>{cataloguePage.total}</b> {en ? "products" : "продукта"}</span>
                <label>{en ? "Sort" : "Сортиране"} <select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}><option value="relevance">{en ? "Relevance" : "По актуалност"}</option><option value="price-asc">{en ? "Price: low to high" : "Цена: ниска към висока"}</option><option value="price-desc">{en ? "Price: high to low" : "Цена: висока към ниска"}</option><option value="name-asc">{en ? "Name: A – Z" : "Име: А – Я"}</option><option value="name-desc">{en ? "Name: Z – A" : "Име: Я – А"}</option></select></label>
              </div>
              {cataloguePage.isLoading ? <div className="empty-products"><ListFilter size={26} /><h3>{en ? "Loading products…" : "Зареждане на продукти…"}</h3><p>{en ? "Loading results only for the selected category." : "Извличаме само резултатите за избраната категория."}</p></div> : pageProducts.length ? (
                <div className="catalogue-workbench"><div className="product-grid listing-grid">{pageProducts.map((product) => <ProductCard key={product.slug} product={product} />)}</div>{totalPages > 1 && <nav className="catalogue-pagination" aria-label={en ? "Product pages" : "Страници с продукти"}><button type="button" className="pagination-step" disabled={currentPage === 1} onClick={() => goToPage(currentPage - 1)}>{en ? "Previous" : "Предишна"}</button><div className="pagination-page-list" aria-label={en ? "Page numbers" : "Номера на страници"}>{visiblePages.map((item, index) => item === "ellipsis" ? <span key={`ellipsis-${index}`} className="pagination-ellipsis" aria-hidden="true">…</span> : <button type="button" key={item} className={`pagination-page-number ${item === currentPage ? "is-current" : ""}`} onClick={() => goToPage(item)} aria-current={item === currentPage ? "page" : undefined} aria-label={`${en ? "Page" : "Страница"} ${item}`}>{item}</button>)}</div><form className="pagination-jump" onSubmit={(event) => { event.preventDefault(); goToPage(Number(pageInput)); }}><label htmlFor="catalogue-page-jump">{en ? "Go to page" : "Към страница"}</label><input id="catalogue-page-jump" type="number" inputMode="numeric" min="1" max={totalPages} value={pageInput} onChange={(event) => setPageInput(event.target.value)} placeholder={String(totalPages)} /><button type="submit">{en ? "Go" : "Към"}</button></form><span className="pagination-status">{en ? "Page" : "Страница"} <b>{currentPage}</b> {en ? "of" : "от"} {totalPages}</span><button type="button" className="pagination-step" disabled={currentPage === totalPages} onClick={() => goToPage(currentPage + 1)}>{en ? "Next" : "Следваща"}</button></nav>}</div>
              ) : <div className="empty-products"><ListFilter size={26} /><h3>{en ? "No products for the selected filter." : "Няма продукти за избрания филтър."}</h3><p>{en ? "Clear active filters, change the search, or return to a higher category." : "Изчистете активните филтри, променете търсенето или се върнете към по-горна категория."}</p><button type="button" className="filter-reset" onClick={clearFilters}><RotateCcw size={14} /> {en ? "Show all" : "Покажи всички"}</button></div>}
              <div className="catalogue-note"><CategoryIcon icon={showAll ? "drill" : category.icon} size={25} /><p><b>Каталожни резултати.</b> {showAll ? "Изберете категория от горното меню за подробна подкатегорийна структура." : "Използвайте подкатегориите по-горе, за да стесните задача и тип продукт."}</p></div>
            </section>
          </div>
        </div>
      </main>
    </Layout>
  );
}

export default function Category() { return <CataloguePage />; }
export function AllProducts() { return <CataloguePage showAll />; }
