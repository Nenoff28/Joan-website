# Integrations

Само имена на променливи, без стойности.

| Интеграция | Env променливи | Къде в кода | Локално |
|---|---|---|---|
| MySQL/TiDB | `DATABASE_URL` | `server/db.ts`, `drizzle.config.ts` | ✅ локална MySQL 8.4 |
| Файлово хранилище | `LOCAL_UPLOAD_DIR` (задължителна в production: папка извън `dist/`, иначе качването е спряно), `LOCAL_MEDIA_ROOT` (по избор) | `server/storage.ts`, `_core/storageProxy.ts` | ✔ локален диск |
| Analytics (след cookie consent) | `VITE_ANALYTICS_ENDPOINT`, `VITE_ANALYTICS_WEBSITE_ID` | `CookieConsent.tsx` | изключено |
| Google вход за клиенти | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (задължителна в production; без нея входът е изключен) | `server/googleCustomerAuth.ts`, `docs/google-login-setup.md` | изключено |
| Клиентски сесии | `JOAN_CUSTOMER_SESSION_SECRET` (fallback `JWT_SECRET`) | `server/customerAccounts.ts` | ✅ локален random secret |
| SEO | `CANONICAL_ORIGIN`, `SITE_NAME` | `_core/vite.ts`, `_core/production.ts` | `http://localhost:3000` |
| Еконт (офиси + цена) | `ECONT_API_URL`, `ECONT_USERNAME`, `ECONT_PASSWORD` | `server/couriers/econt.ts` | ✅ работи с интеграционния потребител (e-Econt > Профил > Интеграция за онлайн магазини); тест: `https://demo.econt.com/ee/services`, `iasp-dev` |
| Speedy (офиси, цена, товарителници, етикет, проследяване) | `SPEEDY_API_BASE_URL`, `SPEEDY_API_USERNAME`, `SPEEDY_API_PASSWORD`, `SPEEDY_MODE`, `INTEGRATIONS_ENV` (виж `docs/integrations/ENVIRONMENT.md`) | `server/couriers/speedy/*`, `server/shipments.ts`, админ „Интеграции“ | ✅ тестов потребител; реален режим е забранен локално. Старите `SPEEDY_USERNAME`/`SPEEDY_PASSWORD` и адаптерът `server/couriers/speedy.ts` са премахнати (заменени; MySpeedy входът не е API достъп) |
| Тегло за цена | `SHIPPING_DEFAULT_WEIGHT_KG` (по подразбиране 2) | `server/couriers/shippingService.ts` | 2 кг |

**Няма:** онлайн плащания, Еконт товарителници (Етап 2; Еконт остава само офиси + ориентировъчна цена), email SMTP, ERP/Zeron синхронизация, cron задачи.

**Премахнати на 2026-12-07:** Manus OAuth, Forge storage/LLM/известия/карти, Manus dev инструментите и Netlify. Остава само `scripts/generate-english-catalogue-translations.mjs`, който още изисква Forge ключове: по решение на собственика (2026-12-07) остава засега, но не работи, докато не се премести към друг доставчик.


## Куриери: карта с офиси (2026-11-18)

- В поръчката: „До офис на Спиди или Еконт“ → карта (MapLibre GL + OpenFreeMap, без ключ), търсене, филтър, списък; при избор — цена от куриера за 2 кг.
- tRPC: `shipping.offices` (кеш 24 ч, 5 мин при грешка), `shipping.quote` (кеш 15 мин, 30/мин на посетител).
- Изборът се записва в адреса на заявката: `Офис Еконт: <име> (<код>) — <адрес>; ориентировъчна доставка 6,70 €`.
- Куриер без потребител/парола не се показва; ако няма нито един — „Изборът на офис временно не е наличен.“
- **Живият сайт:** същите променливи трябва да се зададат в настройките на хостинга; CSP разрешава `https://tiles.openfreemap.org` и `worker-src blob:`.
- Дизайн: `docs/superpowers/specs/2026-11-18-courier-office-map-design.md`.
