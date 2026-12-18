import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(
  resolve(process.cwd(), "client/src/pages/Home.tsx"),
  "utf8"
);
const storefrontSource = readFileSync(
  resolve(process.cwd(), "client/src/components/Storefront.tsx"),
  "utf8"
);
const prefetchSource = readFileSync(
  resolve(process.cwd(), "client/src/ssr/prefetch.ts"),
  "utf8"
);
const htmlTemplate = readFileSync(
  resolve(process.cwd(), "client/index.html"),
  "utf8"
);

describe("homepage SEO audit regressions", () => {
  it("uses the same relevant construction-material keywords in title, description, and H1", () => {
    expect(homeSource).toContain(
      'title={en ? "Building materials" : "Строителни материали"}'
    );
    expect(homeSource).toContain(
      "ЖОАН в Силистра: строителни материали, продукти за дома и градината."
    );
    expect(homeSource).toContain(
      '<h1 className="sr-only">{en ? "Building materials" : "Строителни материали"}</h1>'
    );
    expect(prefetchSource).toContain("HOME_TITLE");
    expect(prefetchSource).toContain("HOME_DESCRIPTION");
  });

  it("keeps client-side canonical URLs free of tracking query parameters", () => {
    expect(storefrontSource).toContain(
      "canonicalUrl || `${window.location.origin}${window.location.pathname}`"
    );
  });

  it("provides non-empty descriptions for homepage category, brochure, social, and product images", () => {
    expect(homeSource).toContain(
      'alt={`${brochureTitle} — ${en ? "previous page" : "предишна страница"}`}'
    );
    expect(homeSource).toContain(
      "alt={`${category.label} — ${category.description}`}"
    );
    expect(storefrontSource).toContain(
      "alt={product.imageAlt || product.name}"
    );
    expect(storefrontSource).toContain('alt="Joan on Facebook"');
  });

  it("starts independent homepage SSR queries before awaiting metadata", () => {
    expect(prefetchSource).toContain(
      'const metadataPromise = prefetch.metadata(metadataInput)'
    );
    // The header search runs only once the visitor types, so SSR no longer queries an empty search.
    expect(prefetchSource).not.toContain("headerSearch");
  });

  it("keeps the homepage focused after removing the guide and company-statistic blocks", () => {
    expect(homeSource).not.toContain("<HomeCatalogueGuide />");
    expect(homeSource).not.toContain('className="project-bay"');
    expect(homeSource).not.toContain('className="page-frame company-split"');
    expect(htmlTemplate).toContain('rel="apple-touch-icon"');
  });

  it("moves the Joan video to About and keeps category cards unnumbered and colour-treated", () => {
    const aboutSource = readFileSync(
      resolve(process.cwd(), "client/src/pages/About.tsx"),
      "utf8"
    );
    const stylesheet = readFileSync(
      resolve(process.cwd(), "client/src/index.css"),
      "utf8"
    );
    expect(homeSource).not.toContain('className="hero-video"');
    expect(aboutSource).toContain('className="about-video"');
    expect(aboutSource).toContain(
      'src="/media/joan-hero-hd.mp4"'
    );
    expect(stylesheet).toContain(
      ".feature-category-card::before, .feature-category-card::after, .all-category-grid .feature-category-card::before, .all-category-grid .feature-category-card::after { content: none !important; }"
    );
    expect(stylesheet).toContain(
      "filter: saturate(1.95) brightness(1.42) contrast(1.02) !important;"
    );
    expect(stylesheet).toContain(
      "background: linear-gradient(0deg, rgba(16,28,27,.42), rgba(16,28,27,0) 78%) !important;"
    );
  });

  it("places the company split block immediately before the Joan Today section", () => {
    const aboutSource = readFileSync(
      resolve(process.cwd(), "client/src/pages/About.tsx"),
      "utf8"
    );
    const companyBlock = aboutSource.indexOf('className="about-hero"');
    const joanTodayBlock = aboutSource.indexOf(
      'eyebrow={en ? "Joan today" : "Жоан днес"}'
    );
    const factBand = aboutSource.indexOf('className="fact-band"');

    expect(companyBlock).toBeGreaterThan(factBand);
    expect(companyBlock).toBeLessThan(joanTodayBlock);
  });

  it("keeps the About copy in first person and removes redundant store captions", () => {
    const aboutSource = readFileSync(
      resolve(process.cwd(), "client/src/pages/About.tsx"),
      "utf8"
    );
    const stylesheet = readFileSync(
      resolve(process.cwd(), "client/src/index.css"),
      "utf8"
    );
    expect(aboutSource).toContain("Ние развиваме своя асортимент");
    expect(aboutSource).toContain("50 000+");
    expect(aboutSource).not.toContain("Магазинът отвътре");
    expect(aboutSource).not.toContain("Кадър от магазина и базата");
    expect(aboutSource).not.toContain("<figcaption>");
    expect(stylesheet).toContain(
      ".about-hero .eyebrow { margin: 0 0 .9rem; padding-top: .2rem; }"
    );
  });

  it("shows the brochure first, then 12 new catalogue products and 8 historically ordered best sellers", () => {
    expect(homeSource).toContain(
      'title={en ? "New in the catalogue" : "Нови в каталога"}'
    );
    expect(homeSource).toContain("featuredProducts.products.slice(0, 12)");
    expect(homeSource).toContain(
      'title={en ? "Best sellers" : "Най-продавани"}'
    );
    expect(homeSource).toContain("(bestSellersQuery.data ?? []).slice(0, 8)");
    expect(homeSource.indexOf('id="brochure"')).toBeLessThan(
      homeSource.indexOf('title={en ? "New in the catalogue" : "Нови в каталога"}')
    );
    expect(homeSource.indexOf('id="brochure"')).toBeLessThan(
      homeSource.indexOf('title={en ? "Best sellers" : "Най-продавани"}')
    );
  });

  it("uses click-open category flyouts and an animated, automatically rotating homepage banner", () => {
    const stylesheet = readFileSync(
      resolve(process.cwd(), "client/src/index.css"),
      "utf8"
    );
    expect(homeSource).not.toContain("<ServiceStrip />");
    expect(homeSource).not.toContain("ServiceStrip,");
    expect(homeSource).toContain(
      'className="homepage-entrance-cta homepage-entrance-cta-primary"'
    );
    expect(homeSource).toContain('href="#brochure"');
    expect(homeSource).toContain('href="/products?promotion=1"');
    expect(homeSource).toContain('id="current-offers"');
    expect(homeSource).toContain(
      "const [openCategorySlug, setOpenCategorySlug] = useState<string | null>(null);"
    );
    expect(homeSource).toContain(
      "const homepageCategoryPath = (slug: string, labels: string[] = []) =>"
    );
    expect(homeSource).toContain("href={homepageCategoryPath(category.slug, [");
    expect(homeSource).toContain(
      "aria-expanded={openCategorySlug === category.slug}"
    );
    expect(homeSource).toContain('className="homepage-category-flyout-all"');
    expect(homeSource).toContain(
      'className="homepage-banner-link homepage-banner-slide-in"'
    );
    expect(homeSource).toContain(
      "setActivePromoBanner(current => (current + 1) % promoBanners.length)"
    );
    expect(stylesheet).toContain("background: var(--home-menu-surface);");
    expect(stylesheet).toContain("grid-template-rows: auto auto;");
    expect(stylesheet).toContain("grid-row: 1 / span 2;");
    expect(stylesheet).toContain("height: clamp(340px, 34vw, 440px);");
    expect(stylesheet).toContain("min-height: 44px; padding: .45rem .8rem;");
    expect(stylesheet).toContain("@keyframes homepage-banner-enter");
    expect(stylesheet).not.toContain(
      ".homepage-category-item:hover .homepage-category-flyout"
    );
    expect(homeSource).not.toContain(
      'String(categories.length).padStart(2, "0")'
    );
    expect(homeSource).not.toContain("<b>{String(categories.length)");
  });

  it("points the bathroom promo banner at the live Баня category, not a placeholder product", () => {
    // legacy-2432-record was an unrelated, inactive product (fence mesh) and returned 404.
    expect(homeSource).not.toContain("/product/legacy-2432-record");
    expect(homeSource.match(/href: "\/category\/banya"/g)).toHaveLength(4);
  });
});
