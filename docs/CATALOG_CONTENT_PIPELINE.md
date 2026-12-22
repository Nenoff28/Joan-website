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

## Режим sections — „За продукта“ + „Технически данни“ (2026-12-18)

Класифицира всеки публикуван артикул извън „Баня“ по **реалното съдържание на страницата**, независимо от AI статуса (`classifySections` в `rules.ts`, тестове `server/catalogSections.test.ts`): READY, RESTRUCTURE (данни в описанието, описание-списък, изречения в „Технически данни“, повторен текст), PARTIAL (няма структурирани данни), EMPTY (няма описание), RESEARCH (само името), REVIEW (размер в името ≠ описанието).

```
corepack pnpm catalog sections audit [--bath]                 # read-only → .catalog-work/sections/audit.json (--bath: само отчет)
corepack pnpm catalog sections batch --classes RESTRUCTURE --size 20 [--count N] [--research .catalog-work/sections/research]
→ joan-product-writer (режим sections) → output.json
corepack pnpm catalog sections validate <sNNNN>              # програмна проверка (нищо измислено/загубено, без списък, без дублиране)
→ joan-quality-reviewer (режим sections) → review.json
corepack pnpm catalog sections import <sNNNN>                # dry-run (rollback) → import.dryrun.json
corepack pnpm catalog sections import <sNNNN> --apply --backup <dump.sql>   # само с одобрение
corepack pnpm catalog sections rollback <sNNNN> [--apply]
corepack pnpm catalog sections report <sNNNN>                # report.md преди/след
```
- Записва **само** `description` и `featuresJson` (+ `aiDescription`/`aiFeatures`, ако има ред). SEO, цени, наличности, SKU, категории, снимки, публикуване, варианти — проверени непроменени след всеки UPDATE; legacy OpenCart опции и „Модел:“ редове се пренасят байт по байт.
- `GET_LOCK('joan-safe-import')`, `SELECT … FOR UPDATE`, snapshot (sha1 на целия ред) — ръчна редакция след партидата → пропуск. `backup.json` в партидата; първият оригинал остава и в `catalogue_product_ai_backups`. Rollback връща само стойности, които още са нашите.
- Повторен опит: продукт, неимпортиран в 2 партиди → „Отказани 2 пъти“ (ръчен преглед).
- Страницата вече не показва legacy опции/срокове за доставка в „Технически данни“ (`publicProductFeatures` → `isLegacyOption`).
- Dashboard: панел „За продукта и Технически данни“ (живо от joan_local, всеки артикул в точно един клас).

### Sections — корекции след QA (2026-12-18)
- Класификатор: противоречие марка в името/полето „Марка“ ↔ изрично посочен производител в описанието („- BOLTER“, „от X“, „марка X“) → REVIEW (МТХ = MTX; HERLI ≈ HERLY). Фирмено/рекламно представяне (≥40% от текста) → RESTRUCTURE. Всяка стойност с мерна единица само в описанието → RESTRUCTURE.
- Валидатор: стойност+единица се сравнява по величина (мм/см/м, мл/л, г/кг, W/kW…; 1000 мм = 1 м, 400 мл ≠ 400 кг); думи-стойности (материал, цвят) трябва да ги има в източника; изпусната стойност без причина в `dropped` → грешка; резултат, след който проблемът остава (RESTRUCTURE/REVIEW), → грешка.
- Одобрение: `validate` дава `contentHash` за всеки продукт; рецензентът го копира в `review.json`; импортът отказва при разлика.
- Импорт: `backup.json` пази точните стари `description`, `featuresJson`, `aiDescription`, `aiFeatures` и новите стойности; преди COMMIT се записва `pending`; при рестарт базата решава (= новото → imported, = старото → нов опит, друго → failed). Точно преди запис: публикуван, не е в Баня (вкл. допълнителни категории), непроменен, не е READY.
- Rollback връща точните стойности (продукт + AI), записва `rolled-back` в import.json (продуктът се връща в опашката), идемпотентен.
- accepted-unchanged само за EMPTY/RESEARCH/PARTIAL; пази `rowHash` — не се връща в опашката, докато продуктът не се промени.
- Изолиран тест: `SECTIONS_DB=joan_dryrun SECTIONS_WORK=<папка>`; `SECTIONS_CRASH_AFTER_COMMIT=<id>` симулира срив след COMMIT.
- Баня: `batch --include-bath` / `import --include-bath` само за проблемните (READY не се пипат).

## Работа на друг компютър (след клониране)

1. **Инсталация.** `corepack enable`, после `corepack pnpm install`. Всички команди се пускат от корена на проекта.
2. **База.**
   - Възстанови dump на `joan_local` в локален MySQL: `mysql -u root joan_local < joan_local-<дата>.sql`.
   - Копирай `.env.example` в `.env` и попълни `DATABASE_URL`. Това е потребителят за запис, който ползва само importer-ът.
   - Попълни и `CATALOG_READONLY_DATABASE_URL`. Това е отделен потребител само със `SELECT` (команда за създаването му има в `.env.example`), за одит, партиди и dashboard.
   - Скриптовете записват само в `joan_local` и отказват всяка друга база.
3. **Dashboard.**
   - Стартира се с `corepack pnpm catalog:dashboard` и се отваря на `http://127.0.0.1:3200`.
   - Портът се сменя с `CATALOG_DASHBOARD_PORT`, а адресът на магазина с `CATALOG_SHOP_URL` (по подразбиране `http://localhost:3000`).
   - Пускай го само за преглед и го спирай след това.
4. **Агентите.**
   - Шестте файла `.claude/agents/joan-*.md` са в Git и използват пътища, относителни спрямо корена на проекта. Claude Code ги зарежда автоматично, когато сесията е отворена в корена.
   - Ред на работа: одитор → писател → рецензент → (проучвател при липсващи данни) → importer → финален QA.
   - Пишещ в базата е само importer-ът, през `corepack pnpm -s catalog sections import`.
5. **Работните данни.**
   - `.catalog-work/` е git-ignored. Там са партидите `sections/sNNNN/` (с `backup.json` за точен rollback), `events.jsonl`, research фактите, `sections/manual-decisions.json` и backup-ите в `backups/`.
   - Пренася се само ръчно и по защитен канал: архив на цялата папка (например `tar czf catalog-work.tgz .catalog-work`) на криптиран диск или в лично хранилище.
   - Никога в Git, в публичен линк или в чат: dump-овете съдържат клиентски данни и поръчки.
   - Копирай папката, докато нищо не работи (няма активен import и dashboard-ът е спрян), за да са checkpoint файловете консистентни.
   - На новия компютър разархивирай в корена на проекта. Пусни dashboard-а и провери, че броят готови и оставащи съвпада с последния отчет.
   - Ако backup се прилага в друга база, `backup.json` важи само за същото състояние на данните. Затова първо възстанови dump-а, после пренеси `.catalog-work`.
