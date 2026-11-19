---
name: joan-safe-import
description: Безопасен запис на одобрено продуктово съдържание в базата на ЖОАН — backup, dry-run, единичен writer, checkpoint/resume, защита на цени/наличности/имена и вече обработени полета. Използвай преди и по време на всеки запис от AI екипа за съдържание.
---

# ЖОАН — безопасен запис

## Среди
| Target | База | Кога |
|---|---|---|
| `dryrun` (по подразбиране) | `joan_dryrun` — локален клон без клиентски данни (`bash scripts/catalog-content/setup-dryrun.sh`) | тестове |
| `local` | `joan_local` — локален snapshot на production от 2026-11-17 | само с изрично одобрение + backup |
Production (Manus TiDB) **не е достъпна** от тук и скриптът отказва всяка нелокална база. Пренасянето към production е отделна стъпка, която изисква отделно одобрение.

## Ред на работа
1. `corepack pnpm catalog import <batchId> --target dryrun` — dry-run: всичко в транзакция, после ROLLBACK. Нищо не се записва.
2. `... --target dryrun --apply` — реален запис в клона; после `corepack pnpm catalog qa <batchId> --target dryrun`.
3. Само след изрично одобрение от собственика за конкретния обхват:
   - backup: `"/c/Program Files/MySQL/MySQL Server 8.4/bin/mysqldump.exe" -uroot -h127.0.0.1 --single-transaction joan_local catalogue_products catalogue_product_ai_content catalogue_product_ai_backups > "$USERPROFILE/joan-mysql/backups/catalog-content-<дата>.sql"`
   - проверка, че файлът е > 1 MB и съдържа `INSERT INTO \`catalogue_products\``;
   - `corepack pnpm catalog import <batchId> --target local --apply --backup <файла>` (скриптът отказва без пресен backup).

## Гаранции, вградени в `importBatch` (`scripts/catalog-content/cli.ts`)
- Единствен writer: `GET_LOCK('joan-safe-import')`; втори процес спира веднага.
- Записва само продукти с `ok` във validation.json **и** `approve` в review.json.
- Непосредствено преди запис, в транзакция с `SELECT … FOR UPDATE`: повторно `classifyProduct` (публикуван, категория, Баня по основна и допълнителни категории, не е обработен/ръчно редактиран).
- Конфликт: ако някое поле се е променило след одита (snapshot в input.json) → skip.
- Пише само невалидните полета (`fieldProblems`); валидните остават. Features: запазват се старите редове `Модел`/`Вътрешен код`; празен масив → features не се пипат.
- Backup на старите 5 полета в `catalogue_product_ai_backups` (ползва се от съществуващия „Възстанови“ в `/admin/ai-content`, `restoreAiBackups`).
- След UPDATE проверява, че защитените колони са непроменени, иначе ROLLBACK: name, sku, slug, legacyPublicSlug, brand, categoryId, цени, discountLabel, availability, stockQuantity, imageUrl, galleryJson, imageAlt, цвят, isActive, isArchived, robots, canonical, legacyProductId. Категорийните връзки и EN преводите не се докосват.
- `confidence = ниска` → нищо не отива на сайта; записва се като `generated` чернова за ръчен преглед в `/admin/ai-content`.
- Маркира обработените с `aiStatus='published'`, `aiProvider='claude-code'` → одитът ги пропуска при следващо пускане.
- Checkpoint след всеки продукт: `.catalog-work/batches/<id>/import.json` и `.catalog-work/state.json`. Повторно пускане продължава от мястото на прекъсване.

## Забранено
Промяна на цени, наличности, имена, EAN/SKU, снимки, категории, slug, публикационен статус; директни SQL UPDATE извън скрипта; `publishApprovedAiContent()` без ids; опашката `ai_generation_jobs` (dev worker-ът ще я поеме и ще се провали без Forge); паралелни importer-и.

## Връщане назад
Админ → AI съдържание → „Възстанови“ (за продукт), или от backup файла (`mysql … joan_local < файл.sql` — само с одобрение).
