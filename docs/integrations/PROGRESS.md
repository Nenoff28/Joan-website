# JOAN интеграции — Progress (Speedy / Econt / Zeron)

> Входна точка за нов чат. Без пароли и токени. Обновява се след всяка стъпка.
> Последна актуализация: 2026-12-15

## Среда

| | |
|---|---|
| Worktree | `C:\Users\user\Desktop\redisgn\Joan-website-integrations` |
| Branch | `feature/joan-integrations` (от `main` = `57ac546`) |
| Порт | 3100 (свободен при проверката; 3000 = основният dev сървър) |
| База | `joan_integrations_test` (MySQL 127.0.0.1:3306, нов потребител `joan_integrations` само за нея; пароли само в `.env`) |
| Други checkout-и | `Joan-website` (feat/admin-redesign, има staged промени за staff-username-login), `Joan-website-catalog` (catalog-ai-team) — **не се пипат** |

## Етапи

| Етап | Статус |
|---|---|
| 0 Анализ и подготовка | **готов**: worktree, тестова база, сайт и админ на `http://localhost:3100` проверени |
| 1 Speedy | в ход — план `docs/superpowers/plans/2026-12-15-speedy-shipping-stage1.md`. **Готови Задачи 1–5**: права и guard за режим; 6 таблици + миграция (приложена в тестовата база); модели, `ShippingProvider`, `planParcels`; Speedy клиент с журнал; Speedy провайдър (населени места, офиси/автомати, услуги, цена, валидация) — реално тествани. **Следва Задача 6** (подписани оферти + `order_shipping` в `createOrderRequest`), после 7 (товарителници), 8 (tRPC), 9–11 (UI), 12 (одит) |
| 2 Econt | не е започнат |
| 3 Zeron | не е започнат (документацията е частична) |
| 4–6 | не са започнати |

## Блокери / нужни решения

1. ~~Тестова база~~ — решено 2026-12-15 (root без парола по `docs/DATABASE.md`; създадени само нова база и нов потребител; права на съществуващи потребители не са променяни; `joan_local` само е четена).
2. ~~Speedy credentials~~ — записани в `.env` (gitignored) на 2026-12-15; автентикацията е проверена с реално четящо извикване.
3. **Миграции:** staged работата по `staff-username-login` в основния checkout ползва миграция `0036`. Моята първа миграция ще има същия номер — при обединяване се пренумерира (преди merge, с одобрение).

## Решения

- Не се създава отделно приложение: всичко е в съществуващия сайт, tRPC и админ панел.
- Съществуващият `server/couriers/*` (офиси + ориентировъчна цена) се разширява, не се пренаписва.
- Старите `SPEEDY_USERNAME/PASSWORD` (реален акаунт 968304) **не се ползват** в интеграционната среда; новите са `SPEEDY_API_*`.
- Без нови зависимости, без промяна на `package.json` (catalog агентът го променя).

## Последни успешни тестове

- 2026-12-15: пълен `vitest run`: 107 файла / 497 теста зелени, 3 файла пропуснати (вкл. `speedy.live.test.ts` без `SPEEDY_LIVE_TESTS=1`); `tsc --noEmit` чист (MOCK/юнит).
- 2026-12-15: РЕАЛНО Speedy: `SPEEDY_LIVE_TESTS=1 vitest run server/speedy.live.test.ts` → 9/9 (виж `test-results.md`).
- 2026-12-15: РЕАЛНО Speedy API (тестов потребител): `client/contract` 200, `client` 200, `services` 200 → услуги 505, 515, 202, 302, 306, 308, 310, 312, **412/413 PALLET ONE BG**, 704, 707.

## Среда: бележки

- Копието на базата: целият каталог (11 024 артикула), без лични данни — таблиците с клиенти, поръчки и запитвания са само със структура; копиран е единствен тестов администратор.
- Сървър: `node node_modules/tsx/dist/cli.mjs watch server/index.ts` от worktree-а (порт 3100 от `.env`).
- Смоук проверка: `PLAYWRIGHT_CHANNEL=msedge node scripts/integrations-smoke.mjs` (инсталираният Playwright Chromium не е съвместим с версията на пакета).
- Качените брошури (`client/public/media/uploads`, извън Git) са копирани от основния checkout.
