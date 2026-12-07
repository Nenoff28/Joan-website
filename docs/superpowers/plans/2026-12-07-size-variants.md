# Размери като варианти — план за изпълнение

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Продуктите, които се различават само по размер, се показват като една карта в списъците. На страницата на продукта има избор на размер.

**Architecture:**
- В `catalogue_products` се добавят две nullable колони: `variantGroup` и `variantLabel`. Попълват се от скрипт по одобрен CSV.
- Списъкът оставя само по един продукт от група. Това става в SQL, чрез `ROW_NUMBER()` в `IN`-подзаявка, с текущия ред на сортиране.
- Страницата на продукта показва братята от групата и навигира между slug-овете им, както прави изборът на цвят при боите.

**Tech Stack:** TypeScript, Drizzle ORM (MySQL/TiDB), tRPC, React + wouter, Vitest, `tsx` за скриптове.

**Spec:** `docs/superpowers/specs/2026-12-07-size-variants-design.md`

## Global Constraints

- Не се слива и не се трие нито един продукт. `id`, `slug`, `sku`, цена, наличност, снимки и характеристики не се пипат.
- Миграцията само добавя: `variantGroup varchar(160) NULL`, `variantLabel varchar(48) NULL` и индекс `products_variant_group_idx`.
- Групата е валидна само при ≥ 2 продукта с `isActive = true` и `isArchived = false`. Ако е по-малко, продуктът се държи точно както днес.
- Автоматично предложение има само в коренова категория „Работно облекло“.
- Скриптът пише само в редове, на които двете полета са `NULL`, и само по одобрен CSV. Записва rollback CSV.
- **Production:** никаква миграция и никакъв `--apply` без отделно изрично одобрение и backup.
- **Git:** никакъв commit или push без одобрение. В работното копие има чужди некомитнати промени в `Product.tsx`, `Storefront.tsx`, `CartContext.tsx`, `Checkout.tsx`, `index.css`, `routers.ts`, `QuantityInput.tsx` и `shared/cart.ts`. Те не се презаписват и не се revert-ват.
- Текстове:
  - БГ: „Размер“, „Размери“, „от“, „Избери размер“, „изчерпан“;
  - EN: „Size“, „Sizes“, „from“, „Choose size“, „out of stock“.

## Review Focus

1. **Група с един оставащ активен член** (останалите са архивирани или неактивни) трябва да изглежда като нормален продукт: без ред „Размери“, без избор на размер и с нормален бутон за количка. Тест: Task 3 и Task 4.
2. **Търсене по SKU на размер, който не е първи** (например `12363` = №42) трябва да показва картата на №42, не на №40. Тест: Task 4, проверка срещу базата.
3. **Пагинация при сортиране по цена и по име:** група не бива да се показва на две страници, нито да изчезва. Броят трябва да е равен на броя уникални ключове. Тест: Task 4, проверка срещу базата.
4. **Английско име без размер в него:** заглавието на картата е самото име, без празни интервали или висящи скоби. Тест: Task 1.
5. **Филтър „Само налични“:** група с поне един наличен размер се показва, а представителят е наличен размер. Тест: Task 4, проверка срещу базата.

---

### Task 1: Разпознаване и подредба на размери (`shared/sizeVariants.ts`)

**Files:**
- Create: `shared/sizeVariants.ts`
- Test: `server/sizeVariants.test.ts`

**Interfaces:**
- Produces:
  - `parseSizeVariant(name: string): { baseName: string; sizeLabel: string } | null`
  - `compareSizeLabels(a: string, b: string): number`
  - `sizeGroupKey(brand: string | null, baseName: string): string` → `toLatinSlug(`${brand ?? ""} ${baseName}`).slice(0, 160)`
  - `proposeSizeVariantGroups(rows: SizeCandidateRow[]): { groups: ProposedRow[]; conflicts: ProposedRow[] }`, където:
    - `SizeCandidateRow = { id: number; slug: string; sku: string | null; brand: string | null; name: string; rootCategoryName: string; priceEur: string | null; availability: string }`
    - `ProposedRow = SizeCandidateRow & { proposedGroup: string; proposedLabel: string }`
  - `stripSizeFromName(name: string, sizeLabel: string | null | undefined): string` връща `name`, ако не открие размера.

`toLatinSlug` е в `scripts/lib/product-slug.mjs`. Препиши логиката му в TS в този файл, без да импортираш `.mjs` от `shared/`, и добави тест, че двете дават еднакъв резултат за 3 примера.

- [ ] **Step 1: Напиши failing тестовете** в `server/sizeVariants.test.ts`:

```ts
expect(parseSizeVariant("Обувка STRONG WINTERS3 №40 6039")).toEqual({ baseName: "Обувка STRONG WINTERS3 6039", sizeLabel: "40" });
expect(parseSizeVariant("Обувка STRONG WINTERS3 № 47 6039")?.sizeLabel).toBe("47");
expect(parseSizeVariant("Елек FLASH черно/бордо (M)")).toEqual({ baseName: "Елек FLASH черно/бордо", sizeLabel: "M" });
expect(parseSizeVariant("Полугащеризон и яке STAN - S")).toEqual({ baseName: "Полугащеризон и яке STAN", sizeLabel: "S" });
expect(parseSizeVariant("Елек SPEEDY камуфлаж (2XL)")?.sizeLabel).toBe("2XL");
expect(parseSizeVariant("Панталон ROYAL (52)")?.sizeLabel).toBe("52");
// не са размери („Колело №60 1105“ се разпознава тук, но се отрязва по категория в proposeSizeVariantGroups):
expect(parseSizeVariant("Спрей CAR S-600 бял гланц")).toBeNull();
expect(parseSizeVariant("Мотофреза GARDENIA GD 17 M MEGA")).toBeNull();
// подредба
expect(["XL","S","3XL","M","XS","2XL","L"].sort(compareSizeLabels)).toEqual(["XS","S","M","L","XL","2XL","3XL"]);
expect(["XXL","2XL"].sort(compareSizeLabels)[0]).toBe("XXL"); // XXL ≡ 2XL; при равенство — localeCompare
expect(["46","40","43"].sort(compareSizeLabels)).toEqual(["40","43","46"]);
expect(["M","42"].sort(compareSizeLabels)).toEqual(["42","M"]); // числата преди буквите
// strip
expect(stripSizeFromName("Обувка STRONG WINTERS3 №42 6039", "42")).toBe("Обувка STRONG WINTERS3 6039");
expect(stripSizeFromName("Boot STRONG WINTERS3 6039", "42")).toBe("Boot STRONG WINTERS3 6039"); // Review Focus 4
```

За `proposeSizeVariantGroups`:
- 8-те реда STRONG №40–47 („Работно облекло“, марка `Stenso`) дават 1 група с 8 члена и етикети `40`…`47`.
- „Колело №60 1105“ и „Колело №60 1103“ в „Врати, Обков, Крепежи“ не дават група.
- „Саксия звънец голяма L“ и „Саксия звънец голяма M“ в „Градина“ не дават група.
- Два реда с еднакъв ключ и еднакъв размер → `conflicts` съдържа и двата, а `groups` не съдържа нито един от тази група.
- Група с 1 член → не се предлага.

Регулярни изрази (решение на плана):
- №: `/\s№\s?(\d{2})(?=\s|$)/`
- буква в скоби: `/\s\((XS|S|M|L|XL|XXL|XXXL|[2-5]XL)\)\s*$/i`
- буква след ` - `: `/\s-\s(XS|S|M|L|XL|XXL|XXXL|[2-5]XL)\s*$/`
- число в скоби: `/\s\((\d{2})\)\s*$/`

Прилагат се в този ред и се взема първото съвпадение. Буквите се приемат само в края на името; затова „Спрей CAR S-600“ и „GD 17 M MEGA“ не съвпадат.

- [ ] **Step 2:** `corepack pnpm exec vitest run server/sizeVariants.test.ts` → FAIL (модулът липсва).
- [ ] **Step 3:** Имплементирай функциите в `shared/sizeVariants.ts`.
  - `baseName` е името без съвпадението, с нормализирани интервали.
  - Ранг на буквите: XS=0, S=1, M=2, L=3, XL=4, XXL=2XL=5, XXXL=3XL=6, 4XL=7, 5XL=8.
- [ ] **Step 4:** Същата команда → PASS.
- [ ] **Step 5: Checkpoint.** Без commit; commit-ите са след одобрение.

### Task 2: Колони, миграция и админ полета

**Files:**
- Modify: `drizzle/schema.ts:174-210` (колони и индекс в `catalogueProducts`)
- Create: `drizzle/0035_*.sql` и meta файловете, генерирани от `drizzle-kit generate`
- Modify: `shared/productValidation.ts` (полета и правило „двете заедно“)
- Modify: `server/catalogueService.ts` (`ProductPayload` и всяко място, където `colorName` се записва в `createAdminProduct`/`updateAdminProduct`)
- Modify: `client/src/pages/Admin.tsx` (form type ~ред 89/116, init ~1040, payload ~1082, поле след `colorName` ~1310, празна форма ~3454)
- Test: `server/sizeVariants.test.ts` (validation)

**Interfaces:**
- Produces: в `catalogueProducts.$inferSelect` → `variantGroup: string | null`, `variantLabel: string | null`. В `ProductPayload` → `variantGroup?: string | null; variantLabel?: string | null`.

- [ ] **Step 1: Failing тест за валидацията.** Ползвай съществуващата product schema от `shared/productValidation.ts`:
  - `{variantGroup: "stenso-strong", variantLabel: "42"}` → валиден;
  - `{variantGroup: "stenso-strong", variantLabel: null}` → грешка „Попълнете и размера, и групата.“;
  - `{variantGroup: "Stenso Strong"}` → грешка „Групата може да съдържа само малки латински букви, цифри и тире.“;
  - `variantLabel` с 49 знака → грешка.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Добави колоните в schema и полетата във валидацията (trim; празен низ → `null`). Изпълни `corepack pnpm exec drizzle-kit generate`. Провери, че генерираният SQL съдържа само два `ADD` и един `CREATE INDEX`.
- [ ] **Step 4:** Изпълни `corepack pnpm exec drizzle-kit migrate`. Преди това провери, че `.env` сочи към локалния `joan_local` на `127.0.0.1`; ако не сочи, спри. Проверка: `SHOW COLUMNS FROM catalogue_products LIKE 'variant%'` → 2 реда.
- [ ] **Step 5:** Добави в админа:
  - поле „Група размери“ (placeholder `stenso-strong-winters3-6039`);
  - поле „Размер“ (placeholder `42`), до цвета;
  - payload, init и празна форма.
- [ ] **Step 6:** Пусни `corepack pnpm exec vitest run server/sizeVariants.test.ts` и `corepack pnpm check` → PASS.

### Task 3: Скрипт за предложение и запис на групите

**Files:**
- Create: `scripts/size-variant-groups.mts`

**Interfaces:**
- Consumes: `proposeSizeVariantGroups`, `SizeCandidateRow` от Task 1; колоните от Task 2.

Поведение:
- **Без флагове (dry-run):**
  - Чете активните, неархивирани продукти с коренова категория. Връзката е през родителите в `catalogue_categories`; виж `rootCategories`/`effectiveParentId` в `catalogueService.ts`.
  - Пише два файла в `.catalog-work/size-variants/`:
    - `proposal-<YYYYMMDD-HHmm>.csv` с колони `id,slug,sku,category,brand,name,proposedGroup,proposedLabel,priceEur,availability`;
    - `conflicts-<…>.csv`.
  - Отпечатва брой групи, брой продукти и брой конфликти. Не пише в базата.
- **`--apply --file <csv>`:**
  - В една транзакция изпълнява `UPDATE catalogue_products SET variantGroup=?, variantLabel=? WHERE id=? AND variantGroup IS NULL AND variantLabel IS NULL`.
  - Пише `rollback-<…>.csv` (`id,variantGroup,variantLabel`, предишните стойности, т.е. `NULL`).
  - Отпечатва колко реда е обновил и колко е пропуснал.
- **`--rollback --file <rollback csv>`:** връща стойностите.
- Връзка с базата като в `scripts/reconcile-product-seo-slugs.mjs` (`dotenv/config`, `mysql2/promise`, `DATABASE_URL`).
- Ако `DATABASE_URL` не е за `127.0.0.1`/`localhost` и няма флаг `--production-approved`, скриптът спира с грешка.

- [ ] **Step 1:** Пусни dry-run локално: `corepack pnpm exec tsx scripts/size-variant-groups.mts`. Очаквано: STRONG WINTERS3 е една група с 8 реда; няма редове извън „Работно облекло“.
- [ ] **Step 2: STOP.** Покажи на потребителя броя групи, 10 примера и файла с конфликти. Чакай одобрение на CSV-то.
- [ ] **Step 3:** След одобрение: `corepack pnpm exec tsx scripts/size-variant-groups.mts --apply --file <одобрения csv>` (само локално). Проверка: `SELECT COUNT(*) FROM catalogue_products WHERE variantGroup IS NOT NULL` е равно на броя редове в CSV-то.
- [ ] **Step 4:** Rollback тест локално. Направи `--rollback`, провери, че броят е 0, после направи `--apply` отново.

### Task 4: Списъци — една карта на група

**Files:**
- Modify: `server/catalogueService.ts:677-703` (`getPublicCataloguePageUncached`) и `publicProduct` (нов опционален параметър)
- Modify: `client/src/hooks/useCatalogue.ts:25-37` (тип `ManagedProduct`)
- Modify: `client/src/components/Storefront.tsx:398-433` (`ProductCard`)
- Test: `server/sizeVariants.test.ts` (source-string проверки, както в `productColorVariants.test.ts`)

**Interfaces:**
- Consumes: `compareSizeLabels`, `stripSizeFromName` (Task 1); колоните (Task 2).
- Produces: публичният продукт получава `sizeSummary?: { count: number; labels: string[]; minPrice: number | null; maxPrice: number | null; anyInStock: boolean; label: string | null }`, където `label` е `variantLabel` на представителя. Полето се задава само при `count ≥ 2`.

Алгоритъм (решение на плана):
- `groupKey = sql\`COALESCE(${catalogueProducts.variantGroup}, CONCAT('#', ${catalogueProducts.id}))\``.
- Представителите са ред със следния вид:

  ```
  inArray(catalogueProducts.id,
    db.select({ id: ranked.id }).from(
      db.select({ id: catalogueProducts.id, rn: sql`ROW_NUMBER() OVER (PARTITION BY ${groupKey} ORDER BY ${sql.join(order, sql`, `)})`.as("rn") })
        .from(<същите joins като основната заявка, включително catalogueProductCategoryLinks при withPath>)
        .where(<същите условия, включително path условията при withPath>)
        .as("ranked")
    ).where(eq(ranked.rn, 1)))
  ```
- Това условие се добавя към `selectProducts` и към `countPromise` в двата клона (`withPath` и без него). Броят остава `count()` / `countDistinct(id)` и вече брои групи. `brandRows` не се променя.
- След `rows` се пуска втора заявка: членовете (`isActive = true`, `isArchived = false`) за `variantGroup IN (<групите на страницата>)` → `sizeSummary`.
  - `labels` е уникален и подреден с `compareSizeLabels`.
  - `minPrice`/`maxPrice` са от `priceEur`. Shortcut: не отчита промо кампаниите на другите размери; ако потрябва, да се надгради с `activePromotionsByProductIds`.
- `ProductCard` при `product.sizeSummary`:
  - заглавие `stripSizeFromName(product.name, product.sizeSummary.label)`;
  - вместо реда „Модел“ се показва `<small className="product-card-sizes">Размери: {labels.length > 4 ? \`${first}–${last}\` : labels.join(", ")}</small>`;
  - при `minPrice !== maxPrice` пред цената стои „от“;
  - наличността е „На склад“ при `anyInStock`;
  - бутонът за количка е `<Link href={/product/slug} className="cart-square" aria-label="Избери размер: <заглавие>">` с иконата `ShoppingCart`, без `addItem`.
- Без `sizeSummary` картата е непроменена.

- [ ] **Step 1: Failing source тест.**
  - `catalogueService.ts` съдържа `ROW_NUMBER() OVER (PARTITION BY` и `sizeSummary`.
  - `Storefront.tsx` съдържа `product.sizeSummary` и `stripSizeFromName`.
  - В `Storefront.tsx` клонът със `sizeSummary` не съдържа `addItem(`. Провери с regex върху отрязъка между `sizeSummary ?` и следващото `:`, или като маркираш клона с коментар `/* size-group-cart */`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Имплементирай сървъра и картата.
- [ ] **Step 4:** Run → PASS; `corepack pnpm check` → PASS.
- [ ] **Step 5: Проверка срещу локалната база** (Review Focus 2, 3, 5). Пусни dev сървъра (`corepack pnpm dev`) и запиши реалния порт. С еднократен скрипт в scratchpad (не в repo-то) извикай `GET /api/trpc/catalogue.page?input=…` за `categorySlug` на „Работно облекло“, `pageSize: 48`, за всички страници при `sort` ∈ {default, price-asc, name-asc}. Провери, че:
  - `total` е равно на `SELECT COUNT(DISTINCT COALESCE(variantGroup, CONCAT('#', p.id)))` със същите условия;
  - обединението на slug-овете от всички страници няма дубликати и съдържа точно `total` елемента;
  - никоя група не се среща два пъти.

  Ако схемата на input-а е различна, виж я в `publicCataloguePageSchema` в `server/routers.ts`.

  Също:
  - `query: "12363"` → един продукт със slug-а на №42;
  - `availability: ["in_stock"]` → картата на STRONG има наличен представител.

### Task 5: Страница на продукта — избор на размер

**Files:**
- Modify: `server/catalogueService.ts:739-772` (`getPublicProductBySlugUncached`, `publicProduct`)
- Modify: `client/src/hooks/useCatalogue.ts` (тип)
- Modify: `client/src/pages/Product.tsx` (блок след цветовете, ред ~118; `h1` ред 98 остава с пълното име)
- Modify: `client/src/pages/productColorVariants.css` (стилове `.product-size-variants`)
- Test: `server/sizeVariants.test.ts`

**Interfaces:**
- Produces: `sizeVariants?: Array<{ slug: string; label: string; isCurrent: boolean; isOutOfStock: boolean }>`. Задава се само при ≥ 2 члена и е подреден с `compareSizeLabels`.

Поведение:
- Членовете са `variantGroup = row.product.variantGroup AND isActive = true AND isArchived = false`.
- `isOutOfStock` се смята като в `colorVariants` (ред 767).
- `relatedRows` изключва членовете на групата: `ne(variantGroup, X)` или `variantGroup IS NULL`.
- UI:
  - `<div className="product-size-variants" role="radiogroup" aria-label="Размер">` с етикет „Размер“;
  - за всеки размер `<button type="button" role="radio" aria-checked={isCurrent} aria-label={\`${label}${isOutOfStock ? " — изчерпан" : ""}\`} className={...is-current / is-out-of-stock} onClick={() => !isCurrent && setLocation(\`/product/${slug}\`)}>`.
  - Стрелки ляво/дясно местят фокуса между бутоните.
  - Изчерпаните са с приглушен и зачертан етикет.
  - Бутоните са поне 44×44px; видим `:focus-visible` в съществуващия червен акцент.

- [ ] **Step 1: Failing source тест.** `Product.tsx` съдържа `product-size-variants`, `role="radiogroup"`, `role="radio"`, `aria-checked`, ``setLocation(`/product/${variant.slug}`)`` в size блока. `catalogueService.ts` съдържа `sizeVariants`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Имплементирай.
- [ ] **Step 4:** Run → PASS; `corepack pnpm check` → PASS.
- [ ] **Step 5:** Ръчна проверка в браузъра (Review Focus 1). Временно архивирай локално 7 от 8-те STRONG продукта. Направи го само в локалната база и в транзакция, която се rollback-ва, или ги върни веднага със същия UPDATE. Очаквано: оставащият продукт е без избор на размер и без ред „Размери“ в списъка.

### Task 6: Пълна проверка и предаване за преглед

- [ ] **Step 1:** `corepack pnpm test` → всички тестове минават. Ако има неуспешни, сравни със състоянието преди промените: `git stash` не се ползва, защото има чужди промени. Пусни теста на чиста версия на файла чрез `git show HEAD:<file>` и докладвай.
- [ ] **Step 2:** `corepack pnpm check` и `corepack pnpm build` → без грешки.
- [ ] **Step 3: Браузър.** Built-in browser, desktop и 375px:
  - категория „Работно облекло“ (една карта STRONG, „Размери: 40–47“);
  - търсене „STRONG“;
  - страницата на №40 → избор на 42 → URL на №42 → „Добави в количката“ → в количката е №42;
  - продукт без група (без промяна);
  - боя с цветове (без промяна).
- [ ] **Step 4:** `git status`. Само очакваните файлове са променени, а `.env` и `.catalog-work/` не са staged.
- [ ] **Step 5: STOP.** Отчет към потребителя по формата от `CLAUDE.md`. Отделно поискай одобрение за:
  - commit;
  - миграцията в production;
  - `--apply` в production, след backup.
