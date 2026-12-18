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

## Оптимизиран работен процес (v2)

- **Един писач** на партида от 20 продукта (`catalog batch --sample 20 --size 20 --writers 1`), Sonnet за писане и за рецензия.
- **Компактни пакети:** писачът чете само `writer.json`, рецензентът само `review-packet.json` (source + генерирано). Без зареждане на проекта.
- **Програмна проверка първо** (`catalog validate <batch>`): числа/латиница спрямо source, клишета, етикети, дължини, дубликати, търговски текст, съвети към купувача. AI рецензия само за програмно минали продукти — но **всеки** продукт се проверява индивидуално (без извадка).
- **Причини за отказ** с етикет `[generator|thin_data|technical|input]` в `review.json`; повторен опит само за отхвърлените (`previousRejection`), без регенериране на обработени.
- **Ниска увереност** → `generated` чернова в админа, никога автоматично публикуване.
- **Шаблонно SEO** („… на топ цена в Joan.bg“) се счита за невалидно при допустим продукт; ръчни редакции и Баня (вкл. „Лири за баня“) не се пипат.
- **Прехвърляне към живия сайт:** `catalog export --target dryrun --out <папка>` → `patch-preview.sql` (отчет за конфликти + ROLLBACK, безопасна репетиция), `patch.sql` (записва само 5-те разрешени колони при съвпадение на очакваните стари стойности; COMMIT се добавя ръчно), `patch.json`. Изпълнява се само след изрично одобрение от човек с достъп до продукционната база. Никога `admin.databaseImport`/импорт на цялата база.
- **Тестови бази:** `joan_dryrun`, `joan_synctest` (`scripts/catalog-content/setup-dryrun.sh [име]`, отказва `joan_local`).
- **Токени** (различна цена): input, cache-write, cache-read, output не са равностойни; мери се със скрипт върху subagent JSONL (само числа).

## Наблюдение в реално време (dashboard)

- `corepack pnpm catalog:dashboard` → http://127.0.0.1:3200 (само GET, слуша само на 127.0.0.1; чете `.catalog-work` и SELECT-only slug-ове от `joan_dryrun`; няма endpoint за запис).
- Показва кой агент работи (`catalog activity --agent <име> --batch b0006 --product <id> --step "<стъпка>"`; без `--agent` го изчиства), продукта, оригинал и ново съдържание, проверките, причините за отхвърляне и напредъка на партидите. Опреснява се на 2 секунди.
- Връзката „страницата в магазина“ отваря продукта на dry-run сървъра (:3100). QA в браузъра се прави само в един раздел от един агент.

### Автоматично отчитане (events)
- Всяка команда `audit|batch|validate|import|qa|export` сама пише `run_start`/`run_end` в `.catalog-work/events.jsonl`; `import` добавя `product_start`/`product_end` (име, артикул, номер от общо). Без AI заявки.
- Подагентите `joan-*` се отчитат от хук `SubagentStart/SubagentStop` (`.claude/settings.json` → `scripts/catalog-content/hook.mjs`); хукът не променя нищо друго и никога не блокира.
- Dashboard-ът изчислява реалното състояние от събитията: ако процесът е умрял без `run_end` → „ПРЕКЪСНАТО“, не „Работи“; агент без край над 15 мин → прекъснат. Етапът на партидата (генериране/валидация/рецензия/импорт) се извежда от наличните файлове.
- `CATALOG_DEMO_DELAY_MS=1500` забавя импорта само за наблюдение.
- Нови правила: „с/в“ пред с,з/в,ф (правопис), противоречиви размери име↔описание (`sourceConflicts`; такива продукти не влизат в партида).

### ID на партиди и съгласуваност (v3)
- `catalog batch` ражда `b0001…` (реални); `catalog batch --test` ражда `t0001…` (тестови). Номерът е над всички папки **и** всички партиди, споменати в `state.json` — никога не се преизползва; папка, която вече съществува, не се презаписва. Ръчно преименуване не е нужно.
- `catalog check` — само четене: съгласуваност на `state.json` с `input/writer/output/validation/review.json` (batchId, състав на партидата, чужди продукти, решения на рецензента, които state не знае). `catalog check --repair` само синхронизира state с файлове, които вече съществуват (осиротели папки след прекъсване, записани решения); не пипа импортирани продукти и не презаписва резултати. `batch` прави същото автоматично преди създаване.
- Състоянието се записва след всяка създадена партида (контролна точка).

### Отчитане на агентите (hook, без AI)
- `hook.mjs` → `agent-report.mjs`. При старт на `joan-product-writer`/`joan-quality-reviewer` партидата се приписва **само** ако е точно една чакаща (писач: `writer.json` без `output.json`; рецензент: `review-packet.json` без `review.json`). Иначе се показва агентът без партида и бележка. Текущият продукт на агент, който обработва цяла партида, не е известен и не се показва.
- При край: `generation_result` (брой, ниска увереност) или `review_result` (одобрени/чернови/отхвърлени + име, артикул, причина) от `output.json`/`review.json`; ако файлът не е записан след старта на агента → `agent_stop ok:false` (грешка в dashboard). Агент без край над 15 мин → „ПРЕКЪСНАТО“.
- Dashboard показва и партидите `t…`. `CATALOG_WORK_DIR` пренасочва dashboard/hook към копие на данните (само за демонстрации).
