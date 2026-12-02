---
name: joan-selection
description: Правила на ЖОАН кои продукти се обработват от AI екипа за съдържание — публикуване, видимост, изключване на „Баня“, вече обработени и невалидни полета. Използвай при одит на каталога или изграждане на опашка.
---

# ЖОАН — правила за избор на продукти

Кодът е истината: `scripts/catalog-content/rules.ts` (`classifyProduct`, `fieldProblems`, `bathCategoryIds`), тестове в `server/catalogContentPipeline.test.ts`. Ако тези правила и кодът се разминат, спри и докладвай.

## Реален механизъм за публикуване (проверен в `server/catalogueService.ts`, `getProductBySlug`)
Продукт е видим за клиентите само когато едновременно:
- `catalogue_products.isActive = 1` (админът „публикува/скрива“ чрез `setAdminProductsActive`);
- `catalogue_products.isArchived = 0` (архивирането винаги прави и `isActive = 0`);
- основната категория `categoryId` е `isActive = 1` и `isArchived = 0`.
Няма отделен статус „чернова“: непубликуван = `isActive = 0`. Присъствие в базата ≠ публикуван.

## Изключване на „Баня“ (тотално)
- Корен: `catalogue_categories.slug = 'banya'` (id 4) + legacy корен `legacyCategoryId = 95` (картата `legacyCategoryRootsByPublicSlug`).
- Цялото дърво се изчислява с `categoryParentId` (legacy верига + нативни `parentId`) — 37 категории към 2026-11-19.
- Изключва се продукт, чиято основна категория **или който и да е ред** в `catalogue_product_category_links` е в дървото.
- Категории с „баня“ в името извън дървото (напр. „Лири за баня“ в Отопление) също се пропускат, докато собственикът не реши.

## Вече обработени / защитени
- `catalogue_product_ai_content.aiStatus = 'published'` → напълно обработен, пропуска се.
- `generated` / `reviewed` → чакаща чернова на човек, не се пипа.
- Ред в `admin_activities` с `action='product.updated'` → ръчно редактиран, пропуска се.
- Продукт, чиито 5 полета са валидни → пропуска се.

## Невалидно поле (`fieldProblems`)
| Поле | Невалидно, когато |
|---|---|
| description | празно, = името, < 60 знака, фраза без информация |
| features | няма нищо освен `Модел`/`Вътрешен код`/`Категория` |
| seo_title | празно, > 60, съдържа ЖОАН/JOAN, HTML |
| seo_description | празно, > 200, = името/заглавието, < 50 знака, HTML |
| keywords | празно, > 255 |
Валидно поле никога не се презаписва — importer-ът пише само невалидните.

## Команда
`corepack pnpm catalog audit --target local` (само четене чрез SELECT-only потребител `joan_readonly`) → `.catalog-work/audit/summary.json`, `queue.jsonl`, `skipped.csv`.
При съмнение за публикационния статус — пропусни продукта.
