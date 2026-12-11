import { publicMediaUrl } from "@/lib/media";
import { displayPrice } from "@/lib/price";
import { store } from "@/lib/storeData";
/** DESIGN REMINDER — Product truth comes first: complete image, price/inquiry state, manufacturer identity and useful catalogue alternatives. */
import { Breadcrumbs, brandLogoFor, discountBadgeText, JsonLd, Layout, PageMeta, ProductCard, SectionHeading, toastAddedToCart } from "@/components/Storefront";
import { useLanguage } from "@/contexts/LanguageContext";
import { useFavorites } from "@/contexts/FavoritesContext";
import { useCart } from "@/contexts/CartContext";
import { useCatalogue, useCatalogueProduct } from "@/hooks/useCatalogue";
import { QuantityInput } from "@/components/QuantityInput";
import { MAX_ITEM_QUANTITY } from "@shared/cart";
import { ChevronLeft, ChevronRight, Heart, Minus, Plus, Phone, ShieldCheck, ShoppingCart, Truck, X, ZoomIn } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Link, useLocation, useRoute } from "wouter";
import "./productLogoContrast.css";
import "./productTechnicalSpecs.css";
import "./productColorVariants.css";

const lightWordmarkBrands = new Set(["Ceresit", "Cerva", "FAYANS", "GRONE", "Legrand", "SPIRIT", "Vormann", "Zvezda"]);

export default function Product() {
  const { language, t } = useLanguage();
  const { isFavorite, toggleFavorite } = useFavorites();
  const { addItem } = useCart();
  const [, params] = useRoute("/product/:slug");
  const [, setLocation] = useLocation();
  const { categories } = useCatalogue();
  const { product, related, isLoading } = useCatalogueProduct(params?.slug);
  const category = categories.find((item) => item.slug === product?.category);
  const [quantity, setQuantity] = useState(1);
  const [selectedImage, setSelectedImage] = useState(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const [relatedStart, setRelatedStart] = useState(0);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [failedBrandLogo, setFailedBrandLogo] = useState<string>();
  const activeImage = product?.gallery[selectedImage] ?? product?.image;
  const favorite = product ? isFavorite(product.slug) : false;
  const priceLabel = product?.oldPrice ? t("promotionalPrice") : language === "bg" ? "Цена" : "Price";
  const isOutOfStock = product?.availabilityCode === "out_of_stock";
  const availabilityLabel = !product ? "" : language === "en" ? product.availabilityCode === "in_stock" ? "In stock" : product.availabilityCode === "out_of_stock" ? "Out of stock" : "On request" : product.availability;

  useEffect(() => {
    setSelectedImage(0);
    setIsZoomed(false);
    setRelatedStart(0);
    setColorPickerOpen(false);
    setFailedBrandLogo(undefined);
  }, [product?.slug]);
  useEffect(() => {
    if (product && params?.slug && product.slug !== params.slug) setLocation(`/product/${product.slug}`, { replace: true });
  }, [params?.slug, product?.slug, setLocation]);

  if (!product) return <Layout><PageMeta title={language === "en" ? "Product" : "Продукт"} description={language === "en" ? "View a product from Joan's catalogue." : "Преглед на продукт от каталога на Жоан."} /><main className="product-page"><div className="page-frame"><section className="empty-products"><h1>{isLoading ? (language === "en" ? "Loading product…" : "Зареждане на продукта…") : (language === "en" ? "Product not found." : "Продуктът не е намерен.")}</h1><p>{isLoading ? (language === "en" ? "We are retrieving only the selected product." : "Извличаме само избрания продукт.") : (language === "en" ? "The item may be discontinued or the address may be invalid." : "Артикулът може да е спрян или адресът да е невалиден.")}</p><Link href="/products" className="filter-reset">{language === "en" ? "All products" : "Към всички продукти"}</Link></section></div></main></Layout>;

  const carouselSize = Math.min(4, related.length);
  const carouselProducts = carouselSize ? Array.from({ length: carouselSize }, (_, offset) => related[(relatedStart + offset) % related.length]) : [];
  const rotateRecommendations = (direction: 1 | -1) => setRelatedStart((current) => related.length ? (current + direction + related.length) % related.length : 0);
  const productBrand = product.brand || "ЖОАН";
  const brandLogo = brandLogoFor(product);
  const technicalSpecs = product.technicalSpecs?.length ? product.technicalSpecs : product.features.map((value) => ({ label: t("characteristic"), value }));
  const colorVariants = product.colorVariants?.filter((variant) => variant.slug && variant.label) ?? [];
  const currentColor = colorVariants.find((variant) => variant.isCurrent) ?? colorVariants[0];
  const manualColorName = product.colorName?.trim() || "";
  const sizeVariants = product.sizeVariants?.filter((variant) => variant.slug && variant.label) ?? [];
  const variantDisplayLabel = (variant: typeof colorVariants[number]) => variant.sizeLabel ? `${variant.label} · ${variant.sizeLabel}` : variant.label;
  const outOfStockLabel = language === "en" ? "Out of stock" : "Изчерпан";
  const colorSwatch = (label: string, manualRgb?: string | null) => {
    if (manualRgb && /^#[0-9A-Fa-f]{6}$/.test(manualRgb)) return manualRgb;
    const value = label.toLocaleLowerCase("bg-BG");
    if (value.includes("бял")) return "#f7f7f3";
    if (value.includes("черн")) return "#1f2325";
    if (value.includes("черв")) return "#c92f2f";
    if (value.includes("син")) return "#3d6fa8";
    if (value.includes("зелен") || value.includes("резеда") || value.includes("мента")) return "#6f9a63";
    if (value.includes("жълт")) return "#e7b83c";
    if (value.includes("оранж")) return "#e56b35";
    if (value.includes("лилав") || value.includes("вишн")) return "#8b365f";
    if (value.includes("сив")) return "#b9bdc1";
    if (value.includes("каф") || value.includes("какао") || value.includes("кафе")) return "#76533d";
    if (value.includes("роз")) return "#d8899e";
    return "#b8a58d";
  };

  return <Layout>
    <PageMeta title={product.metaTitle || product.name} description={product.metaDescription || product.description} canonicalUrl={typeof window === "undefined" ? undefined : `${window.location.origin}/product/${product.slug}`} metaRobots={product.metaRobots || "index,follow"} ogImage={product.image} ogImageAlt={product.imageAlt || product.name} />
    <JsonLd product={product} />
    <main className="product-page">
      <div className="page-frame">
        <Breadcrumbs items={[{ label: category?.label || (language === "en" ? "Catalogue" : "Каталог"), href: `/category/${product.category}` }, { label: product.name }]} />
        <section className="product-detail">
          <div className="product-gallery" style={{ background: "#ffffff" }}>
            <div className="gallery-accent">{product.discount ? discountBadgeText(t("promo"), product.discount) : availabilityLabel}</div>
            <button type="button" className="gallery-stage" onClick={() => setIsZoomed(true)} aria-label={language === "en" ? "Zoom product image" : "Приближете снимката на продукта"}><img src={publicMediaUrl(activeImage)} alt={product.imageAlt || product.name} /><span><ZoomIn size={16} /> {language === "en" ? "Zoom" : "Приближи"}</span></button>
            <div className="gallery-thumbs" aria-label={language === "en" ? "Product gallery" : "Галерия на продукта"}>{product.gallery.map((image, index) => <button type="button" key={`${image}-${index}`} onClick={() => setSelectedImage(index)} className={selectedImage === index ? "is-active" : ""} aria-label={language === "en" ? `Image ${index + 1} of ${product.gallery.length}` : `Снимка ${index + 1} от ${product.gallery.length}`} aria-pressed={selectedImage === index}><img src={publicMediaUrl(image)} alt={`${product.name} — ${language === "en" ? `image ${index + 1}` : `снимка ${index + 1}`}`} /><span>{String(index + 1).padStart(2, "0")}</span></button>)}</div>
          </div>
          <div className="product-detail-info">
            <div className={`product-brand-logo-wrap${lightWordmarkBrands.has(productBrand) ? " is-light-wordmark" : ""}`}>{brandLogo && failedBrandLogo !== brandLogo ? <img className="product-brand-logo" src={publicMediaUrl(brandLogo)} alt="" onError={() => setFailedBrandLogo(brandLogo)} /> : <p className="product-brand">{productBrand}</p>}<span className="sr-only">{language === "en" ? `Brand: ${productBrand}` : `Марка: ${productBrand}`}</span></div>
            <h1>{product.name}</h1>
            <div className={`detail-status detail-status-${product.availabilityCode ?? "on_request"}`}><span />{availabilityLabel}</div>
            {product.sku?.trim() && <div className="product-spec-pills"><span>{language === "en" ? "Model" : "Модел"}: {product.sku}</span></div>}
            {colorVariants.length > 1 && <div className="product-color-variants">
              <label htmlFor="product-color-picker">{language === "en" ? "Color" : "Цвят"}</label>
              <div className="product-color-picker">
                <button id="product-color-picker" type="button" className="product-color-picker-trigger" aria-haspopup="listbox" aria-expanded={colorPickerOpen} onClick={() => setColorPickerOpen((open) => !open)}>
                  <span className="product-color-picker-value"><i className="product-color-swatch" style={{ backgroundColor: colorSwatch(currentColor?.label ?? "", currentColor?.colorRgb) }} /> <span>{currentColor && variantDisplayLabel(currentColor)}</span>{currentColor?.isOutOfStock && <small className="product-color-stock is-out-of-stock">{outOfStockLabel}</small>}</span>
                  <ChevronRight className={`product-color-picker-chevron${colorPickerOpen ? " is-open" : ""}`} size={18} />
                </button>
                {colorPickerOpen && <div className="product-color-picker-menu" role="listbox" aria-label={language === "en" ? "Available colors" : "Налични цветове"}>
                  {colorVariants.map((variant) => <button key={variant.slug} type="button" role="option" aria-selected={variant.isCurrent} aria-label={`${variantDisplayLabel(variant)}${variant.isOutOfStock ? ` — ${outOfStockLabel}` : ""}`} className={`product-color-picker-option${variant.isCurrent ? " is-current" : ""}${variant.isOutOfStock ? " is-out-of-stock" : ""}`} onClick={() => { setColorPickerOpen(false); if (!variant.isCurrent) setLocation(`/product/${variant.slug}`, { replace: true }); }}>
                    <i className="product-color-swatch" style={{ backgroundColor: colorSwatch(variant.label, variant.colorRgb) }} /> <span>{variantDisplayLabel(variant)}</span>{variant.isOutOfStock && <small className="product-color-stock">{outOfStockLabel}</small>}
                  </button>)}
                </div>}
              </div>
            </div>}
            {manualColorName && colorVariants.length <= 1 && <div className="product-color-variants product-single-color" aria-label={language === "en" ? "Product color" : "Цвят на продукта"}>
              <label>{language === "en" ? "Color" : "Цвят"}</label>
              <div className="product-single-color-value"><i className="product-color-swatch" style={{ backgroundColor: colorSwatch(manualColorName, product.colorRgb) }} /> <span>{manualColorName}</span></div>
            </div>}
            {sizeVariants.length > 1 && <div className="product-color-variants product-size-variants">
              <span id="product-size-label" className="product-size-title">{language === "en" ? "Size" : "Размер"}</span>
              <div className="product-size-options" role="radiogroup" aria-labelledby="product-size-label" onKeyDown={(event) => {
                const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
                options[(options.indexOf(document.activeElement as HTMLButtonElement) + step + options.length) % options.length]?.focus();
              }}>
                {sizeVariants.map((variant) => <button key={variant.slug} type="button" role="radio" aria-checked={variant.isCurrent} tabIndex={variant.isCurrent ? 0 : -1} aria-label={`${variant.label}${variant.isOutOfStock ? ` — ${outOfStockLabel.toLocaleLowerCase(language === "en" ? "en" : "bg-BG")}` : ""}`} className={`product-size-option${variant.isCurrent ? " is-current" : ""}${variant.isOutOfStock ? " is-out-of-stock" : ""}`} onClick={() => { if (!variant.isCurrent) setLocation(`/product/${variant.slug}`, { replace: true }); }}>{variant.label}</button>)}
              </div>
            </div>}
            <div className="operational-spec-strip"><span><b>{t("availableInfo")}</b>{availabilityLabel}</span><span><b>{t("category")}</b>{category?.label}</span><span><b>{t("delivery")}</b>{t("deliveryAfterConfirmation")}</span></div>
            <div className="detail-price-box">{product.price ? <div><p>{priceLabel}</p><strong>{displayPrice(product.price)}</strong>{product.oldPrice && <span>{displayPrice(product.oldPrice)}</span>}</div> : <div><p>{t("priceAvailability")}</p><strong className="ask-price">{t("enquiry")}</strong><span>{t("teamWillConfirm")}</span></div>}</div>
            <div className="buy-controls">{!isOutOfStock && <div className="quantity-control"><button type="button" onClick={() => setQuantity(Math.max(1, quantity - 1))} aria-label={language === "en" ? "Decrease quantity" : "Намали количеството"}><Minus size={16} /></button><QuantityInput value={quantity} onChange={setQuantity} label={language === "en" ? "Quantity" : "Количество"} /><button type="button" onClick={() => setQuantity(Math.min(quantity + 1, MAX_ITEM_QUANTITY))} aria-label={language === "en" ? "Increase quantity" : "Увеличи количеството"}><Plus size={16} /></button></div>}{product.price && !isOutOfStock ? <button type="button" className="inquiry-button" onClick={() => { addItem(product.slug, quantity); toastAddedToCart(language, () => setLocation("/checkout")); }}><ShoppingCart size={18} /> {language === "en" ? "Add to cart" : "Добави в количката"}</button> : <Link href="/contact" className="inquiry-button">{t("productEnquiry")} <ChevronRight size={18} /></Link>}<button type="button" className={`secondary-icon ${favorite ? "is-favorite" : ""}`} aria-label={t("favorites")} aria-pressed={favorite} onClick={() => { toggleFavorite(product.slug); toast(favorite ? t("removedFromFavorites") : t("addedToFavorites")); }}><Heart size={19} fill={favorite ? "currentColor" : "none"} /></button></div>
            <div className="detail-assurances"><p><Truck size={18} /><span><b>{t("deliveryAfterConfirmation")}</b>{t("deliveryDetails")}</span></p><p><ShieldCheck size={18} /><span><b>{t("exactTeamInfo")}</b>{t("exactTeamInfoDetail")}</span></p></div>
          </div>
        </section>
        <section className={`product-information${product.description ? "" : " product-information-specs-only"}`}>{product.description ? <div><p className="eyebrow">{t("description")}</p><h2>{t("aboutProduct")}</h2><p>{product.description}</p></div> : null}<div className="spec-table"><p className="eyebrow">{t("availableInfo")}</p><h2>{t("technicalData")}</h2>{technicalSpecs.map((specification, index) => <div className={`specification-row ${index % 2 === 0 ? "is-muted" : ""}`} key={`${specification.label}-${specification.value}`}><span>{specification.label}</span><b>{specification.value}</b></div>)}<div className="specification-row"><span>{t("category")}</span><Link href={`/category/${product.category}`}>{category?.label}</Link></div></div></section>

        <div className="mobile-buy-bar" aria-label={language === "en" ? "Quick purchase" : "Бърза покупка"}>{product.price && !isOutOfStock ? <><strong>{displayPrice(product.price)}</strong><button type="button" onClick={() => { addItem(product.slug, quantity); toastAddedToCart(language, () => setLocation("/checkout")); }}><ShoppingCart size={18} /> {language === "en" ? "Add" : "Добави"}</button></> : <Link href="/contact" className="mobile-buy-enquiry">{t("productEnquiry")}</Link>}<a href={`tel:${store.phones[2].replace(/[^0-9+]/g, "")}`} aria-label={language === "en" ? `Call ${store.phones[2]}` : `Обадете се на ${store.phones[2]}`}><Phone size={18} /></a></div>
        <section className="related-section"><SectionHeading eyebrow={t("catalogue")} title={t("recommendations")} text={t("recommendationsText")} /><div className="related-carousel"><div className="related-carousel-track" aria-live="polite">{carouselProducts.map((item) => <ProductCard key={item.slug} product={item} compact />)}</div>{related.length > 4 && <div className="related-carousel-controls"><button type="button" onClick={() => rotateRecommendations(-1)} aria-label={language === "en" ? "Show previous recommendations" : "Покажи предишни препоръчани продукти"}><ChevronLeft size={18} /></button><span>{language === "en" ? `Showing ${relatedStart + 1}–${Math.min(relatedStart + 4, related.length)} of ${related.length}` : `Показани ${relatedStart + 1}–${Math.min(relatedStart + 4, related.length)} от ${related.length}`}</span><button type="button" onClick={() => rotateRecommendations(1)} aria-label={language === "en" ? "Show next recommendations" : "Покажи следващи препоръчани продукти"}><ChevronRight size={18} /></button></div>}</div></section>
      </div>
      {isZoomed && <div className="image-zoom-modal" role="dialog" aria-modal="true" aria-label={language === "en" ? "Zoomed product view" : "Приближен изглед на продукта"} onClick={() => setIsZoomed(false)}><button type="button" className="image-zoom-close" onClick={() => setIsZoomed(false)} aria-label={language === "en" ? "Close zoomed view" : "Затвори приближения изглед"}><X size={20} /></button><img src={publicMediaUrl(activeImage)} alt={product.imageAlt || product.name} onClick={(event) => event.stopPropagation()} /></div>}
    </main>
  </Layout>;
}
