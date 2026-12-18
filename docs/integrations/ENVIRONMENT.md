# Environment variables и среди (само имена, без стойности)

Интеграциите със Speedy, Econt и Zeron се разработват **директно в основния checkout** (без отделни Git worktree). Тестова и реална среда се различават само по конфигурация, не по код.

## Файлове

| Файл | В Git? | Предназначение |
|---|---|---|
| `.env.example` | да | шаблон: имена и безопасни placeholder-и, без стойности |
| `.env` | не | обичайната локална среда (`joan_local`, порт 3000) |
| `.env.integration-test` | не | изолирана тестова среда: база `joan_integrations_test`, тестов Speedy потребител. Ползва се с `DOTENV_CONFIG_PATH` |
| хостинг (SuperHosting) | не | реалните стойности се въвеждат само там, в панела на хостинга |

`.gitignore` покрива `.env` и всяко `.env.*`, освен `.env.example`. Нищо от тези променливи не започва с `VITE_`, т.е. не стига до браузъра; credentials се четат само на сървъра.

## Променливи

| Променлива | Предназначение |
|---|---|
| `DATABASE_URL` | база; интеграционните DB тестове работят само ако името е `joan_integrations_test` |
| `JOAN_CUSTOMER_SESSION_SECRET` / `JWT_SECRET` | подписват и офертите за доставка (поне 16 символа) |
| `INTEGRATIONS_ENV` | `local-test` (по подразбиране): реалният режим се отказва от сървъра. `production`: само на хостинга |
| `SPEEDY_API_BASE_URL` | `https://api.speedy.bg/v1` (един и същ адрес за тест и реален режим) |
| `SPEEDY_API_USERNAME` / `SPEEDY_API_PASSWORD` | локално: тестов потребител; на хостинга: реалният акаунт |
| `SPEEDY_MODE` | `test` или `live`; определя се от credentials, не от адреса |
| `ECONT_API_URL`, `ECONT_USERNAME`, `ECONT_PASSWORD` | Econt (карта с офиси сега; Етап 2 — пълна интеграция). Локално: demo среда |
| `ZERON_*` | Етап 3, след получаване на документация |
| `SHIPPING_DEFAULT_WEIGHT_KG` | тегло за ориентировъчна цена, когато липсват логистични данни |

Старите `SPEEDY_USERNAME` / `SPEEDY_PASSWORD` (преди интеграцията) вече **не се четат** от кода и могат да се махнат от `.env`.

## Работа в основния проект

- Обичайна разработка: `pnpm dev` (порт 3000, `.env`). Интеграцията е изключена, докато админът не я включи в Админ → Интеграции и не са зададени `SPEEDY_API_*`.
- Проверка срещу тестовата среда (отделен порт, да не пречи на основния сървър):
  `DOTENV_CONFIG_PATH=.env.integration-test PORT=3200 CANONICAL_ORIGIN=http://localhost:3200 npx tsx server/index.ts`
- DB тестове: `DOTENV_CONFIG_PATH=.env.integration-test INTEGRATIONS_DB_TESTS=1 npx vitest run --no-file-parallelism server/orderShipping.db.test.ts server/shipments.db.test.ts server/orderShippingAdmin.db.test.ts`
- Browser e2e: `DOTENV_CONFIG_PATH=.env.integration-test PLAYWRIGHT_CHANNEL=msedge node scripts/integrations-e2e.mjs http://localhost:3200`
- Миграциите са общи за всички (`drizzle/`); нова миграция се генерира с `drizzle-kit generate` след промяна в `drizzle/schema.ts`, номерът се взема автоматично.

## Преминаване към реални данни (когато сайтът е готов)

1. На хостинга: `INTEGRATIONS_ENV=production`, реални `SPEEDY_API_USERNAME/PASSWORD`, `ECONT_*`, `ZERON_*`.
2. Прилагане на миграциите върху производствената база (с резервно копие).
3. Админ → Интеграции: превключване на режим „live“ (до този момент сървърът го отказва).
