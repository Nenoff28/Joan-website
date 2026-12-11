import { publicMediaUrl } from "@/lib/media";
import { QuantityInput } from "@/components/QuantityInput";
import { displayPrice } from "@/lib/price";
/**
 * DESIGN REMINDER — Red Workshop Modernism: dense, direct commerce hierarchy;
 * Joan Signal Red denotes action and selection only; neutral mineral surfaces keep products primary.
 */
import { Button } from "@/components/ui/button";
import { store, type Product } from "@/lib/storeData";
import { useLanguage } from "@/contexts/LanguageContext";
import { useFavorites } from "@/contexts/FavoritesContext";
import { useCart } from "@/contexts/CartContext";
import CookieConsent from "@/components/CookieConsent";
import { useCatalogue, useCataloguePage, useCatalogueProducts } from "@/hooks/useCatalogue";
import type { CatalogueCategory, ManagedProduct } from "@/hooks/useCatalogue";
import { stripSizeFromName } from "@shared/sizeVariants";
import { trpc } from "@/lib/trpc";
import { categoryPathTokens } from "@/lib/categoryHierarchy";
import { organizationStructuredData, productStructuredData, safeJsonLd } from "@/lib/structuredData";
import { Link, useLocation } from "wouter";
import {
  ArrowRight,
  ArrowUp,
  Bath,
  BrickWall,
  ChevronRight,
  Drill,
  HardHat,
  Heart,
  House,
  LampDesk,
  LockKeyhole,
  Mail,
  MapPin,
  Menu,
  MessageCircle,
  Minus,
  PackageCheck,
  PanelsTopLeft,
  PaintRoller,
  Phone,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  Trees,
  Truck,
  UserRound,
  Waves,
  X,
} from "lucide-react";
import { FormEvent, ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import "./productCardBrandLogo.css";

const lightWordmarkBrands = new Set(["Ceresit", "Cerva", "Elite", "FAYANS", "GRONE", "Legrand", "Makena", "SPIRIT", "Vormann", "York", "Zvezda"]);
const catalogueLogoRefinementBrands = new Set(["Bertani", "Cerva", "CetaForm", "Dupli-Color", "Effect", "Elite", "Makena", "Moment", "Motip", "Orient", "Payper", "Timmer", "Vents", "Yaparlar", "York", "Генковски", "ЖОАН"]);
const joanLogoUrl = "/media/joan-existing-logo_61725b9d.webp";

/** Prefix the "Промо" label only when the stored discount text (e.g. "-20%") does not already say it ("Промоция"). */
export function discountBadgeText(promoLabel: string, discount: string) {
  return /промо|promo/i.test(discount) ? discount : `${promoLabel} ${discount}`;
}

/** Manufacturer logo, or the JOAN logo for house-brand products that have no manufacturer record. */
export function brandLogoFor(product: Pick<Product, "brand" | "brandLogo">) {
  return product.brandLogo ?? ((product.brand || "ЖОАН") === "ЖОАН" ? joanLogoUrl : undefined);
}

const categoryIcons = {
  drill: Drill,
  trees: Trees,
  house: House,
  bath: Bath,
  lamp: LampDesk,
  "panels-top-left": PanelsTopLeft,
  waves: Waves,
  "lock-keyhole": LockKeyhole,
  "paint-roller": PaintRoller,
  "brick-wall": BrickWall,
  "hard-hat": HardHat,
};

function usePageTitle(title: string, description: string, canonicalUrl?: string, metaRobots?: string, ogImage?: string, ogImageAlt?: string) {
  useEffect(() => {
    const resolvedTitle = title.endsWith("| ЖОАН") || title === "ЖОАН" ? title : `${title} | ЖОАН`;
    const resolvedCanonical = canonicalUrl || `${window.location.origin}${window.location.pathname}`;
    document.title = resolvedTitle;
    const setMeta = (selector: string, attribute: "name" | "property", key: string, value: string) => {
      let tag = document.querySelector(selector) as HTMLMetaElement | null;
      if (!tag) { tag = document.createElement("meta"); tag.setAttribute(attribute, key); document.head.appendChild(tag); }
      tag.setAttribute("content", value);
    };
    setMeta('meta[name="description"]', "name", "description", description);
    setMeta('meta[name="robots"]', "name", "robots", metaRobots || "index,follow");
    setMeta('meta[property="og:title"]', "property", "og:title", resolvedTitle);
    setMeta('meta[property="og:description"]', "property", "og:description", description);
    setMeta('meta[property="og:url"]', "property", "og:url", resolvedCanonical);
    setMeta('meta[property="og:site_name"]', "property", "og:site_name", "ЖОАН");
    setMeta('meta[name="twitter:title"]', "name", "twitter:title", resolvedTitle);
    setMeta('meta[name="twitter:description"]', "name", "twitter:description", description);
    setMeta('meta[name="twitter:card"]', "name", "twitter:card", ogImage ? "summary_large_image" : "summary");
    const resolvedImage = ogImage || `${window.location.origin}/media/joan-existing-logo_61725b9d.webp`;
    setMeta('meta[property="og:image"]', "property", "og:image", resolvedImage);
    setMeta('meta[property="og:image:alt"]', "property", "og:image:alt", ogImageAlt || "Лого на строителен хипермаркет ЖОАН");
    setMeta('meta[name="twitter:image"]', "name", "twitter:image", resolvedImage);
    let canonicalTag = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (!canonicalTag) { canonicalTag = document.createElement("link"); canonicalTag.setAttribute("rel", "canonical"); document.head.appendChild(canonicalTag); }
    canonicalTag.setAttribute("href", resolvedCanonical);
  }, [title, description, canonicalUrl, metaRobots, ogImage, ogImageAlt]);
}

export function PageMeta({ title, description, canonicalUrl, metaRobots, ogImage, ogImageAlt }: { title: string; description: string; canonicalUrl?: string; metaRobots?: string; ogImage?: string; ogImageAlt?: string }) {
  usePageTitle(title, description, canonicalUrl, metaRobots, ogImage, ogImageAlt);
  return null;
}

function Wordmark() {
  const { language, t } = useLanguage();
  return (
    <Link href="/" className="brand-mark" aria-label={`ЖОАН — ${t("home")}`}>
      <img src="/media/joan-existing-logo_61725b9d.webp" alt={language === "en" ? "Joan building hypermarket logo" : "Лого на Строителен хипермаркет Жоан"} className="brand-real-logo" />
    </Link>
  );
}

function categoryPath(slug: string, labels: string[] = []) {
  const search = labels.length ? `?path=${categoryPathTokens(labels).join("~")}` : "";
  return `/category/${slug}${search}`;
}

function activeCategoryPath(location: string, slug: string) {
  const [pathname, locationSearch] = location.split("?");
  if (pathname !== `/category/${slug}`) return null;
  const search = locationSearch ?? (typeof window !== "undefined" ? window.location.search.replace(/^\?/, "") : "");
  const path = new URLSearchParams(search).get("path");
  return path ? path.split("~").filter(Boolean) : [];
}

function MegaCategoryTree({ category, onNavigate, activePath }: { category: CatalogueCategory; onNavigate: () => void; activePath: string[] | null }) {
  const { language } = useLanguage();
  const Icon = categoryIcons[category.icon];
  return <section className="mega-category-tree">
    <Link href={categoryPath(category.slug)} onClick={onNavigate} className={`mega-category-heading ${activePath ? "is-active" : ""}`} aria-current={activePath && activePath.length === 0 ? "page" : undefined}><Icon size={18} /><span>{category.label}</span><ChevronRight size={15} /></Link>
    <div className="mega-category-groups">{category.subcategories.map((group) => { const groupActive = activePath?.[0] === categoryPathTokens([group.label])[0]; return <details className={`mega-category-group ${groupActive ? "is-active" : ""}`} key={group.label} open={groupActive}>
      <summary><Link href={categoryPath(category.slug, [group.label])} onClick={(event) => { event.stopPropagation(); onNavigate(); }} className={groupActive ? "is-active" : ""} aria-current={groupActive ? "page" : undefined}>{group.label}</Link><Plus size={15} aria-hidden="true" /></summary>
      <div className="mega-category-disclosure"><div className="mega-category-leaves">{group.children?.length ? group.children.map((child) => { const childActive = groupActive && activePath?.[1] === categoryPathTokens([child.label])[0]; return <Link key={child.label} href={categoryPath(category.slug, [group.label, child.label])} onClick={onNavigate} className={childActive ? "is-active" : ""} aria-current={childActive ? "page" : undefined}>{child.label}</Link>; }) : <Link href={categoryPath(category.slug, [group.label])} onClick={onNavigate} className={groupActive ? "is-active" : ""} aria-current={groupActive ? "page" : undefined}>{language === "en" ? "Open" : "Отвори"} {group.label}</Link>}</div></div>
    </details>; })}</div>
  </section>;
}

function MobileCategoryTree({ category, onNavigate, activePath }: { category: CatalogueCategory; onNavigate: () => void; activePath: string[] | null }) {
  const { language } = useLanguage();
  const Icon = categoryIcons[category.icon];
  return <details className={`mobile-category-tree ${activePath ? "is-current" : ""}`} open={Boolean(activePath)}>
    <summary><Icon size={18} /><span>{category.label}</span><ChevronRight size={16} /></summary>
      <div className="mobile-category-tree-content"><Link href={categoryPath(category.slug)} onClick={onNavigate} className={`mobile-category-all ${activePath && activePath.length === 0 ? "is-active" : ""}`} aria-current={activePath && activePath.length === 0 ? "page" : undefined}>{language === "en" ? "All in" : "Всички в"} {category.label}</Link>
      {category.subcategories.map((group) => { const groupActive = activePath?.[0] === categoryPathTokens([group.label])[0]; return <details key={group.label} className={`mobile-category-branch ${groupActive ? "is-active" : ""}`} open={groupActive}><summary><Link href={categoryPath(category.slug, [group.label])} onClick={(event) => { event.stopPropagation(); onNavigate(); }} className={groupActive ? "is-active" : ""} aria-current={groupActive ? "page" : undefined}>{group.label}</Link><Plus size={15} aria-hidden="true" /></summary>
        <div className="mobile-category-disclosure"><div>{group.children?.length ? group.children.map((child) => { const childActive = groupActive && activePath?.[1] === categoryPathTokens([child.label])[0]; return <Link key={child.label} href={categoryPath(category.slug, [group.label, child.label])} onClick={onNavigate} className={childActive ? "is-active" : ""} aria-current={childActive ? "page" : undefined}>{child.label}</Link>; }) : <Link href={categoryPath(category.slug, [group.label])} onClick={onNavigate} className={groupActive ? "is-active" : ""} aria-current={groupActive ? "page" : undefined}>{language === "en" ? "Open" : "Отвори"} {group.label}</Link>}</div></div>
      </details>; })}
    </div>
  </details>;
}
function Header() {
  const { language, setLanguage, t } = useLanguage();
  const identity = trpc.staff.me.useQuery();
  const accountLabel = identity.data ? (language === "en" ? "Account" : "Профил") : t("account");
  const { count } = useFavorites();
  const { categories } = useCatalogue();
  const [location, setLocation] = useLocation();
  const [megaOpen, setMegaOpen] = useState(false);
  const [activeMegaCategory, setActiveMegaCategory] = useState("instrumenti");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const { items: cartItems, count: cartCount, addItem, removeItem, setQuantity, normalizeSlugs } = useCart();
  const { products: cartProducts } = useCatalogueProducts(cartItems.map((item) => item.slug));
  useEffect(() => normalizeSlugs(cartProducts.flatMap((product) => product.legacyPublicSlug ? [{ from: product.legacyPublicSlug, to: product.slug }] : [])), [cartProducts, normalizeSlugs]);
  const searchInput = useMemo(() => ({ page: 1, pageSize: 4, query: query.trim() || undefined, sort: "relevance" as const }), [query]);
  const searchResults = useCataloguePage(searchInput);
  const cartRows = cartItems.flatMap((line) => {
    const product = cartProducts.find((item) => item.slug === line.slug || item.legacyPublicSlug === line.slug);
    return product ? [{ product, quantity: line.quantity }] : [];
  });
  const cartTotal = cartRows.reduce((total, row) => total + (Number(row.product.price?.replace("€", "")) || 0) * row.quantity, 0);
  const cartCopy = language === "bg" ? { heading: "Вашата количка", empty: "Количката е празна.", browse: "Разгледайте продуктите", remove: "Премахни", review: "Преглед на цялата количка", count: "артикула", total: "Общо" } : { heading: "Your cart", empty: "Your cart is empty.", browse: "Browse products", remove: "Remove", review: "Review full cart", count: "items", total: "Total" };

  const routeCategorySlug = useMemo(
    () => categories.find((category) => activeCategoryPath(location, category.slug))?.slug ?? null,
    [categories, location],
  );
  const searchMatches = query.trim() ? searchResults.products : [];

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const term = query.trim();
    if (!term) {
      setLocation("/products");
      setSearchFocused(false);
      return;
    }
    setLocation(`/products?query=${encodeURIComponent(term)}`);
    setSearchFocused(false);
    setQuery("");
  }


  return (
    <header className="site-header">
      <div className="utility-rail">
        <div className="page-frame utility-inner">
          <Link href="/delivery" className="utility-delivery"><Truck size={14} /> {language === "bg" ? "Експресна доставка" : "Express delivery"}</Link>
          <div className="utility-actions">
            <a href="https://maps.app.goo.gl/fJW7QuQC9hL4jtqQ8" target="_blank" rel="noreferrer">{language === "bg" ? "Магазин" : "Store"}</a>
            <Link href="/contact">{t("contacts")}</Link>
            <a href={`tel:${store.phones[2].replace(/[^0-9+]/g, "")}`}><Phone size={13} /> {store.phones[2]}</a>
          </div>
        </div>
      </div>

      <div className="page-frame masthead">
        <Wordmark />
        <button type="button" className="catalogue-trigger masthead-catalogue-trigger" onClick={() => { if (window.matchMedia("(max-width: 760px)").matches) setMobileOpen(true); else setMegaOpen((open) => { if (!open && routeCategorySlug) setActiveMegaCategory(routeCategorySlug); return !open; }); }} aria-expanded={megaOpen || mobileOpen} aria-controls={mobileOpen ? "mobile-category-drawer" : "catalogue-mega-menu"} aria-label={t("allCategories")}>
          <Menu size={22} aria-hidden="true" />
        </button>
        <form className="search-wrap" onSubmit={submitSearch} role="search">
          <label htmlFor="site-search" className="sr-only">{t("searchLabel")}</label>
          <Search size={20} aria-hidden="true" />
          <input
            id="site-search"
            value={query}
            onFocus={() => setSearchFocused(true)}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchPlaceholder")}
            autoComplete="off"
          />
          <Button type="submit" className="search-submit">{t("search")}</Button>
          {searchFocused && query && (
            <div className="search-panel">
              <p className="eyebrow">{t("matching")}</p>
              {searchMatches.length ? searchMatches.map((product) => (
                <button
                  key={product.slug}
                  type="button"
                  className="search-match"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setLocation(`/product/${product.slug}`);
                    setQuery("");
                    setSearchFocused(false);
                  }}
                >
                  <img src={publicMediaUrl(product.image)} alt={product.imageAlt || product.name} />
                  <span><b>{product.brand}</b>{product.name}</span>
                  <ChevronRight size={16} />
                </button>
              )) : <p className="search-empty">{t("noMatches")}</p>}
            </div>
          )}
        </form>
        <div className="header-actions" aria-label={t("customerInfo")}>
          <div className="language-toggle" aria-label={t("language")}><button type="button" aria-label="Български" aria-pressed={language === "bg"} className={language === "bg" ? "is-active" : ""} onClick={() => setLanguage("bg")}><span className="flag-icon flag-bg" aria-hidden="true" /></button><button type="button" aria-label="English" aria-pressed={language === "en"} className={language === "en" ? "is-active" : ""} onClick={() => setLanguage("en")}><span className="flag-icon flag-en" aria-hidden="true" /></button></div>
          <Link href="/account" className="header-account" aria-label={accountLabel}><UserRound size={21} /><span>{accountLabel}</span></Link>
          <Link href="/favorites" className="header-favorites" aria-label={t("favorites")}><Heart size={21} /><span>{t("favorites")}</span>{count > 0 && <i>{count}</i>}</Link>
          <div className="header-cart-wrap"><button type="button" className="header-cart" onClick={() => setCartOpen((open) => !open)} aria-expanded={cartOpen} aria-controls="header-mini-cart"><ShoppingCart size={21} /><span>{t("cart")}</span>{cartCount > 0 && <i>{cartCount}</i>}</button>{cartOpen && <MiniCart id="header-mini-cart" rows={cartRows} total={cartTotal} copy={cartCopy} onClose={() => setCartOpen(false)} onIncrement={(slug) => addItem(slug)} onDecrement={(slug, quantity) => setQuantity(slug, quantity - 1)} onSetQuantity={setQuantity} onRemove={removeItem} />}</div>
        </div>
        <button type="button" className="mobile-cart-toggle" onClick={() => { toast.dismiss(); setCartOpen((open) => !open); }} aria-expanded={cartOpen} aria-controls="mobile-cart-sheet" aria-label={`${t("cart")}: ${cartCount}`}><ShoppingCart size={22} />{cartCount > 0 && <i>{cartCount}</i>}</button>
        {cartOpen && <div className="mobile-cart-sheet" onClick={(event) => { if (event.target === event.currentTarget) setCartOpen(false); }}><MiniCart id="mobile-cart-sheet" rows={cartRows} total={cartTotal} copy={cartCopy} onClose={() => setCartOpen(false)} onIncrement={(slug) => addItem(slug)} onDecrement={(slug, quantity) => setQuantity(slug, quantity - 1)} onSetQuantity={setQuantity} onRemove={removeItem} /></div>}
      </div>

      {megaOpen && (
        <div id="catalogue-mega-menu" className="mega-menu">
          <div className="page-frame mega-grid">
            <aside className="mega-intro">
              <span className="signal-line" />
              <p className="eyebrow">{t("catalogue")}</p>
              <h2>{t("chooseTask")}</h2>
              <p>{t("catalogueIntro")}</p>
              <Link href="/products" onClick={() => setMegaOpen(false)} className="text-link">{t("viewAllProducts")} <ArrowRight size={16} /></Link>
            </aside>
            <div className="mega-catalogue-workspace"><div className="mega-category-tabs" role="tablist" aria-label={t("categories")}>{categories.map((category) => {
              const Icon = categoryIcons[category.icon]; const isActive = category.slug === activeMegaCategory;
              return <button type="button" key={category.slug} role="tab" aria-selected={isActive} aria-controls="active-mega-category" className={isActive ? "is-active" : ""} onClick={() => setActiveMegaCategory(category.slug)}><Icon size={15} /><span>{category.label}</span></button>;
            })}</div><div id="active-mega-category" role="tabpanel" className="mega-categories">{(() => { const category = categories.find((item) => item.slug === activeMegaCategory) ?? categories[0]; return category ? <MegaCategoryTree category={category} activePath={activeCategoryPath(location, category.slug)} onNavigate={() => setMegaOpen(false)} /> : null; })()}</div></div>
          </div>
        </div>
      )}

      {mobileOpen && (
        <div id="mobile-category-drawer" className="mobile-drawer" role="dialog" aria-modal="true" aria-label={t("allCategories")}>
          <div className="mobile-drawer-head"><Wordmark /><div className="mobile-drawer-actions"><div className="language-toggle" aria-label={t("language")}><button type="button" aria-label="Български" aria-pressed={language === "bg"} className={language === "bg" ? "is-active" : ""} onClick={() => setLanguage("bg")}><span className="flag-icon flag-bg" aria-hidden="true" /></button><button type="button" aria-label="English" aria-pressed={language === "en"} className={language === "en" ? "is-active" : ""} onClick={() => setLanguage("en")}><span className="flag-icon flag-en" aria-hidden="true" /></button></div><button type="button" onClick={() => setMobileOpen(false)} aria-label={language === "en" ? "Close" : "Затвори"}><X size={24} /></button></div></div>
          <form className="mobile-search-wrap" onSubmit={(event) => { submitSearch(event); setMobileOpen(false); }} role="search"><label htmlFor="mobile-site-search" className="sr-only">{t("searchLabel")}</label><Search size={18} aria-hidden="true" /><input id="mobile-site-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("searchPlaceholder")} autoComplete="off" /><Button type="submit" className="search-submit">{t("search")}</Button></form>
          {query && <div className="mobile-search-results" aria-live="polite">{searchMatches.length ? searchMatches.map((product) => <button key={product.slug} type="button" onClick={() => { setLocation(`/product/${product.slug}`); setQuery(""); setSearchFocused(false); setMobileOpen(false); }}><img src={publicMediaUrl(product.image)} alt={product.imageAlt || product.name} /><span><b>{product.brand}</b>{product.name}</span><ChevronRight size={16} /></button>) : <p>{t("noMatches")}</p>}</div>}
          <MiniCart id="mobile-mini-cart" rows={cartRows} total={cartTotal} copy={cartCopy} onClose={() => setMobileOpen(false)} onIncrement={(slug) => addItem(slug)} onDecrement={(slug, quantity) => setQuantity(slug, quantity - 1)} onSetQuantity={setQuantity} onRemove={removeItem} />
          <div className="mobile-drawer-links">
            <Link href="/" onClick={() => setMobileOpen(false)}>{t("home")}</Link>
            <Link href="/about" onClick={() => setMobileOpen(false)}>{t("about")}</Link>
            <Link href="/delivery" onClick={() => setMobileOpen(false)}>{t("delivery")}</Link>
            <Link href="/contact" onClick={() => setMobileOpen(false)}>{t("contacts")}</Link>
            <Link href="/faq" onClick={() => setMobileOpen(false)} aria-label={language === "en" ? "Frequently asked questions" : "Често задавани въпроси"}>{language === "en" ? "FAQ" : "ЧЗВ"}</Link>
            <Link href="/favorites" onClick={() => setMobileOpen(false)}><Heart size={18} /> {t("favorites")}{count > 0 && ` (${count})`}</Link>
            <Link href="/checkout">{t("checkoutNav")}</Link>
          </div>
          <Link href="/products" onClick={() => setMobileOpen(false)} className="mobile-all-products">{t("viewAllProducts")} <ArrowRight size={17} /></Link>
          <p className="mobile-drawer-label">{t("categories")}</p>
          <div className="mobile-category-grid">{categories.map((category) => <MobileCategoryTree key={category.slug} category={category} activePath={activeCategoryPath(location, category.slug)} onNavigate={() => setMobileOpen(false)} />)}</div>
          <div className="mobile-contact"><Phone size={18} /><span><b>{t("help")}</b>{store.phones[2]}</span></div>
        </div>
      )}
      {/* Catalogue, product and favourites pages render their own <Breadcrumbs>; a second rail there duplicated the trail. */}
      {location !== "/" && !/^\/(products|category\/|product\/|favorites)/.test(location) && <div className="page-frame breadcrumb-rail"><Link href="/">{t("home")}</Link><ChevronRight size={14} /><span>{location.startsWith("/checkout") ? t("checkoutNav") : t("customerInfo")}</span></div>}
    </header>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-[#f7f7f4] text-[#1e262c]"><Header />{children}<Footer /><BackToTop /><CookieConsent /></div>;
}

type MiniCartProps = { id: string; rows: { product: StorefrontProduct; quantity: number }[]; total: number; copy: { heading: string; empty: string; browse: string; remove: string; review: string; count: string; total: string }; onClose: () => void; onIncrement: (slug: string) => void; onDecrement: (slug: string, quantity: number) => void; onSetQuantity: (slug: string, quantity: number) => void; onRemove: (slug: string) => void };
function MiniCart({ id, rows, total, copy, onClose, onIncrement, onDecrement, onSetQuantity, onRemove }: MiniCartProps) {
  const { language } = useLanguage();
  const ask = language === "en" ? "Enquiry" : "Запитване";
  return <section id={id} className="mini-cart" aria-label={copy.heading}><div className="mini-cart-heading"><div><p className="eyebrow">{copy.heading}</p><h2>{(() => { const items = rows.reduce((sum, row) => sum + row.quantity, 0); return `${items} ${items === 1 ? (language === "en" ? "item" : "артикул") : copy.count}`; })()}</h2></div><button type="button" onClick={onClose} aria-label={language === "en" ? "Close cart" : "Затвори количката"}><X size={17} /></button></div>{rows.length ? <><div className="mini-cart-items">{rows.map(({ product, quantity }) => <article key={product.slug} className="mini-cart-item"><img src={publicMediaUrl(product.image)} alt={product.imageAlt || product.name} /><div><p className="product-brand">{product.brand}</p><b>{product.name}</b>{product.sku?.trim() && <small className="mini-cart-product-code">{language === "bg" ? "Модел" : "Model"}: {product.sku}</small>}<span>{displayPrice(product.price) ?? ask}</span><div className="mini-cart-quantity"><button type="button" onClick={() => onDecrement(product.slug, quantity)} aria-label={`${language === "en" ? "Decrease quantity for" : "Намали количеството на"} ${product.name}`}><Minus size={14} /></button><QuantityInput value={quantity} onChange={(q) => onSetQuantity(product.slug, q)} label={`${language === "en" ? "Quantity" : "Количество"} ${product.name}`} /><button type="button" onClick={() => onIncrement(product.slug)} aria-label={`${language === "en" ? "Increase quantity for" : "Увеличи количеството на"} ${product.name}`}><Plus size={14} /></button><button type="button" className="mini-cart-remove" onClick={() => onRemove(product.slug)} aria-label={`${copy.remove}: ${product.name}`}><Trash2 size={14} /></button></div></div></article>)}</div><div className="mini-cart-total"><span>{copy.total}</span><strong>{total ? displayPrice(`${total.toFixed(2)}€`) : ask}</strong></div><Link href="/checkout" className="mini-cart-checkout" onClick={onClose}>{copy.review}<ArrowRight size={16} /></Link></> : <div className="mini-cart-empty"><ShoppingCart size={22} /><p>{copy.empty}</p><Link href="/products" onClick={onClose}>{copy.browse} <ArrowRight size={15} /></Link></div>}</section>;
}

function BackToTop() {
  const { language } = useLanguage();
  const [visible, setVisible] = useState(false);
  const label = language === "en" ? "Back to top" : "Към началото";

  useEffect(() => {
    const updateVisibility = () => setVisible(window.scrollY > 420);
    updateVisibility();
    window.addEventListener("scroll", updateVisibility, { passive: true });
    return () => window.removeEventListener("scroll", updateVisibility);
  }, []);

  if (!visible) return null;

  return <button type="button" className="back-to-top" aria-label={label} title={label} onClick={() => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}><ArrowUp size={18} /><span>{label}</span></button>;
}

function Footer() {
  const { language, t } = useLanguage();
  return (
    <footer className="site-footer">
      <div className="page-frame footer-main">
        <div className="footer-brand">
          <Wordmark />
          <a className="footer-contact-line" href={`tel:${store.phones[2].replace(/[^0-9+]/g, "")}`}><Phone size={16} /> {store.phones[2]}</a>
          <a className="footer-contact-line" href={`mailto:${store.email}`} style={{ paddingBottom: "0px", paddingTop: "5px" }}><Mail size={16} style={{ paddingBottom: "0px", paddingTop: "5px" }} /> {store.email}</a>
          <a className="footer-contact-line footer-map-link" href="https://maps.app.goo.gl/fJW7QuQC9hL4jtqQ8" target="_blank" rel="noreferrer" style={{ borderColor: "#ffffff", borderStyle: "none" }}><MapPin size={16} style={{ borderColor: "#ffffff", borderStyle: "none" }} /> {language === "en" ? "Silistra, 22 Tutrakan St." : store.address}</a>
          <dl className="footer-hours" aria-label={language === "en" ? "Store opening hours" : "Работно време на магазина"}>
            {store.hours.map(([day, hour]) => (
              <div key={day}><dt>{language === "en" ? day.replace("Понеделник – Петък", "Mon – Fri").replace("Събота", "Sat").replace("Неделя", "Sun") : day}</dt><dd>{hour}</dd></div>
            ))}
          </dl>
          <div className="footer-social-row" aria-label={language === "en" ? "Social media" : "Социални мрежи"}><a className="footer-facebook" href="https://www.facebook.com/www.joan.bg" target="_blank" rel="noreferrer" aria-label="Joan on Facebook" title="Joan on Facebook"><img src="/media/joan-facebook-alpha-transparent_00d72f60.png" alt="Joan on Facebook" /></a><span className="footer-social-placeholder" role="img" aria-label={language === "en" ? "Joan on Instagram — profile coming soon" : "Instagram на ЖОАН — профилът предстои"} title={language === "en" ? "Instagram — coming soon" : "Instagram — скоро"}><img src="/media/joan-instagram-alpha-transparent_ad89717c.png" alt="Instagram" /></span><span className="footer-social-placeholder" role="img" aria-label={language === "en" ? "Joan on TikTok — profile coming soon" : "TikTok на ЖОАН — профилът предстои"} title={language === "en" ? "TikTok — coming soon" : "TikTok — скоро"}><img src="/media/joan-tiktok-replacement-transparent_e8932721.png" alt="TikTok" /></span></div>
        </div>
        <nav className="footer-column" aria-labelledby="footer-customers-title">
          <h3 id="footer-customers-title">{language === "en" ? "For customers" : "За клиенти"}</h3>
          <Link href="/terms">{language === "en" ? "Terms and conditions" : "Общи условия"}</Link>
          <Link href="/faq">{language === "en" ? "Frequently asked questions" : "Често задавани въпроси"}</Link>
          <Link href="/delivery">{language === "en" ? "Delivery and payment" : "Доставка и плащане"}</Link>
          <Link href="/returns">{language === "en" ? "Return an order" : "Връщане на поръчка"}</Link>
          <Link href="/privacy">{language === "en" ? "Personal data" : "Лични данни"}</Link>
        </nav>
        <nav className="footer-column" aria-labelledby="footer-joan-title">
          <h3 id="footer-joan-title">Жоан</h3>
          <Link href="/about">{language === "en" ? "About us" : "За нас"}</Link>
          <Link href="/contact">{language === "en" ? "Contact" : "Контакти"}</Link>
        </nav>
        <nav className="footer-column" aria-labelledby="footer-information-title">
          <h3 id="footer-information-title">{language === "en" ? "General information" : "Обща информация"}</h3>
          <a href="/#brochure">{language === "en" ? "Brochure" : "Брошура"}</a>
          <button type="button" className="footer-link-button" onClick={() => window.dispatchEvent(new Event("joan:cookie-settings"))}>{language === "en" ? "Cookies" : "Бисквитки"}</button>
        </nav>
      </div>
      <div className="footer-bottom" style={{color: '#cecfcf'}}><div className="page-frame" style={{color: '#cecfcf'}}><span style={{color: '#cecfcf'}}>© {new Date().getFullYear()} ЖОАН. {language === "en" ? "All rights reserved." : "Всички права запазени."}</span></div></div>
    </footer>
  );
}

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  const { t } = useLanguage();
  // shortcut: relative item URLs (no canonical origin on the client); confirm in Google's Rich Results Test after deploy.
  const trail = [{ label: t("home"), href: "/" }, ...items];
  const breadcrumbLd = { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: trail.map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.label, ...(item.href ? { item: item.href } : {}) })) };
  return <nav className="breadcrumbs" aria-label={t("catalogue")}><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbLd) }} /><Link href="/">{t("home")}</Link>{items.map((item) => <span key={item.label}><ChevronRight size={14} />{item.href ? <Link href={item.href}>{item.label}</Link> : <b>{item.label}</b>}</span>)}</nav>;
}

export function SectionHeading({ eyebrow, title, text, action }: { eyebrow?: string; title: string; text?: string; action?: ReactNode }) {
  return <div className="section-heading"><div>{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h2>{title}</h2>{text && <p>{text}</p>}</div>{action}</div>;
}

type StorefrontProduct = Product & { sku?: string | null; sizeSummary?: ManagedProduct["sizeSummary"] };

function sizeRangeLabel(labels: string[]) {
  return labels.length > 4 ? `${labels[0]}–${labels[labels.length - 1]}` : labels.join(", ");
}

export function toastAddedToCart(language: string, goToCart: () => void) {
  toast(language === "en" ? "Item added to cart." : "Артикулът е добавен в количката.", { action: { label: language === "en" ? "View cart" : "Към количката", onClick: goToCart } });
}

export function ProductCard({ product, compact = false }: { product: StorefrontProduct; compact?: boolean }) {
  const { language, t } = useLanguage();
  const { isFavorite, toggleFavorite } = useFavorites();
  const { addItem } = useCart();
  const [, setLocation] = useLocation();
  const [failedBrandLogo, setFailedBrandLogo] = useState(false);
  const favorite = isFavorite(product.slug);
  const sizes = product.sizeSummary;
  const availabilityCode = sizes?.anyInStock ? "in_stock" : product.availabilityCode;
  // The group representative is ranked out-of-stock-last, so it is out of stock only when no listed size is available.
  const isOutOfStock = product.availabilityCode === "out_of_stock";
  const title = sizes ? stripSizeFromName(product.name, sizes.label) : product.name;
  const productBrand = product.brand || "ЖОАН";
  const brandLogo = brandLogoFor(product);
  const needsLogoRefinement = !compact && catalogueLogoRefinementBrands.has(productBrand);
  function handleFavorite() {
    toggleFavorite(product.slug);
    toast(favorite ? t("removedFromFavorites") : t("addedToFavorites"));
  }
  return (
    <article className={`product-card ${compact ? "product-card-compact" : ""}${needsLogoRefinement ? " has-refined-catalogue-logo" : ""}`}>
      <div className="product-image-box">
        {product.discount && <span className="discount-tag">{discountBadgeText(t("promo"), product.discount)}</span>}
        <button type="button" aria-label={`${t("favorites")}: ${product.name}`} aria-pressed={favorite} className={`product-icon-button ${favorite ? "is-favorite" : ""}`} onClick={handleFavorite}><Heart size={18} fill={favorite ? "currentColor" : "none"} /></button>
        <Link href={`/product/${product.slug}`}><img src={publicMediaUrl(product.image)} alt={product.imageAlt || product.name} loading="lazy" decoding="async" /></Link>
      </div>
      <div className="product-card-body">
        <p className={`product-brand product-card-brand${lightWordmarkBrands.has(productBrand) ? " is-light-wordmark" : ""}`}>{brandLogo && !failedBrandLogo ? <img className="product-card-brand-logo" src={publicMediaUrl(brandLogo)} alt="" onError={() => setFailedBrandLogo(true)} /> : <span>{productBrand}</span>}<span className="sr-only">{language === "en" ? `Brand: ${productBrand}` : `Марка: ${productBrand}`}</span></p>
        <Link href={`/product/${product.slug}`} className="product-title">{title}</Link>
        {sizes ? <small className="product-card-code product-card-sizes">{language === "en" ? "Sizes" : "Размери"}: {sizeRangeLabel(sizes.labels)}</small> : product.sku?.trim() && <small className="product-card-code">{language === "en" ? "Model" : "Модел"}: {product.sku}</small>}
        {!compact && <p className="product-features">{product.features.filter((feature) => !sizes || !/^(размер|size)\s*[:—-]/i.test(feature)).slice(0, 2).join(" · ")}</p>}
        <div className="product-buy-row">
          <div className="product-price">
            {sizes && sizes.minPrice !== null && sizes.minPrice !== sizes.maxPrice ? <><small>{language === "en" ? "from" : "от"}</small><b>{displayPrice(`${sizes.minPrice.toFixed(2)}€`)}</b></> : product.price ? <><span className="old-price">{displayPrice(product.oldPrice)}</span><b>{displayPrice(product.price)}</b></> : <b className="ask-price">{t("enquiry")}</b>}
          </div>
          {sizes && product.price && !isOutOfStock ? /* size-group-cart */ <Link href={`/product/${product.slug}`} className="cart-square" aria-label={`${language === "en" ? "Choose size" : "Избери размер"}: ${title}`}><ShoppingCart size={19} /></Link> /* /size-group-cart */ : product.price && !isOutOfStock ? <button type="button" className="cart-square" aria-label={`${t("cart")}: ${product.name}`} onClick={() => { addItem(product.slug); toastAddedToCart(language, () => setLocation("/checkout")); }}><ShoppingCart size={19} /></button> : <button type="button" className="cart-square" aria-label={`${t("enquiry")}: ${product.name}`} onClick={() => { setLocation("/contact"); toast(t("productEnquiry")); }}><MessageCircle size={19} /></button>}
        </div>
        <div className={`availability availability-${availabilityCode ?? "on_request"}`}><span />{language === "en" ? availabilityCode === "in_stock" ? "In stock" : availabilityCode === "out_of_stock" ? "Out of stock" : "On request" : availabilityCode !== product.availabilityCode ? "На склад" : product.availability || t("checkAvailability")}</div>
      </div>
    </article>
  );
}

export function ServiceStrip() {
  const { language, t } = useLanguage();
  return <section className="service-strip" aria-label={t("business")}><div className="page-frame service-grid"><div><Truck /><span><b>{languageText(t, "Експресна доставка", "Express delivery")}</b><small>{languageText(t, "След потвърждение от оператор", "After operator confirmation")}</small></span></div><div><PackageCheck /><span><b>{languageText(t, "20 000+ артикула на склад", "20,000+ items in stock")}</b><small>{languageText(t, "Според публикуваната информация на Жоан", "According to Joan’s published information")}</small></span></div><div><MapPin /><span><b>{languageText(t, "Магазин в Силистра", "Store in Silistra")}</b><small>{languageText(t, "ул. Тутракан №22", "22 Tutrakan St.")}</small></span></div><div><Phone /><span><b>{t("help")}</b><small>{store.phones[2]}</small></span></div></div></section>;
}

function languageText(t: (key: "language") => string, bg: string, en: string) { return t("language") === "Language" ? en : bg; }

export function CategoryIcon({ icon, size = 22 }: { icon: keyof typeof categoryIcons; size?: number }) {
  const Icon = categoryIcons[icon];
  return <Icon size={size} />;
}

export function JsonLd({ product }: { product?: Product }) {
  const data = product ? productStructuredData(product) : organizationStructuredData();
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(data) }} />;
}
