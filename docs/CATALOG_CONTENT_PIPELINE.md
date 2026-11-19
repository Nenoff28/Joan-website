# AI екип за продуктово съдържание (каталог)

Генерира description, features, seo_title, seo_description и keywords за **публикувани продукти извън „Баня“** с липсващи или невалидни полета. Създаден на 2026-11-19, клон `catalog-ai-team`.

## Части

| Роля | Файл | Модел | Достъп |
|---|---|---|---|
| Одитор | `.claude/agents/joan-catalog-auditor.md` | haiku | само четене (MySQL `joan_readonly`, SELECT) |
| Генератор ×3 | `.claude/agents/joan-product-writer.md` | sonnet | Read/Write само в своята партида; без Bash и база |
| Рецензент | `.claude/agents/joan-quality-reviewer.md` | sonnet | Read/Write само `review.json` |
| Importer (единствен writer) | `.claude/agents/joan-safe-importer.md` | sonnet | Bash → `catalog import` |
| Финален QA | `.claude/agents/joan-final-qa.md` | sonnet | само четене + браузър |

Skills: `.claude/skills/joan-selection`, `joan-product-content` (от `ai_content_settings.systemPrompt`), `joan-validation`, `joan-safe-import`.
Код: `scripts/catalog-content/rules.ts` (правила, тествани в `server/catalogContentPipeline.test.ts`), `cli.ts` (команди), `setup-dryrun.sh` (тестова база).
Работни файлове: `.catalog-work/` (git-ignored): `audit/`, `batches/<id>/{input,output,validation,review,import}.json`, `state.json`.

## Цикъл (координаторът — основната сесия)

```
corepack pnpm catalog audit --target local          # опашка
corepack pnpm catalog batch --size 25 --count 3     # 3 партиди за 3 генератора
→ 3× joan-product-writer паралелно (по една партида)
corepack pnpm catalog validate <id>                 # програмна проверка
→ joan-quality-reviewer                             # review.json
corepack pnpm catalog import <id> --target dryrun   # dry-run (rollback)
corepack pnpm catalog import <id> --target <t> --apply [--backup файл]   # само с одобрение
corepack pnpm catalog qa <id> --target <t> --http http://localhost:<порт>
corepack pnpm catalog status
```
Отхвърлените се връщат в опашката при следващ `batch` (до 3 опита). Прекъсване → пусни същите команди отново; checkpoint-ите пропускат готовото. Нови публикувани продукти → нов `audit` ги добавя; обработените (`aiProvider='claude-code'`, `published`) се пропускат.

Агентите от `.claude/agents` се зареждат в сесия, отворена в `C:\Users\user\Desktop\redisgn\Joan-website`. В друга сесия координаторът пуска general-purpose subagent с указание да прочете файла на агента.

## Безопасност
- Скриптът отказва всяка нелокална база. Production (Manus TiDB) не е достъпна от тук; пренасянето към production е отделна, неизградена стъпка.
- Запис само на невалидни полета; защитените колони се проверяват след всеки UPDATE; backup в `catalogue_product_ai_backups` (бутон „Възстанови“ в `/admin/ai-content`).
- Ниска увереност → само чернова (`generated`) в `/admin/ai-content`, не отива на сайта.
- `joan_dryrun` е клон без клиентски/поръчкови данни; `bash scripts/catalog-content/setup-dryrun.sh` го пресъздава.
- Сървър срещу клона: `DATABASE_URL=…/joan_dryrun PORT=3100 tsx server/index.ts`.
