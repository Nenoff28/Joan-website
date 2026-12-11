# „Назад“ от продукт към каталога — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Едно „Назад“ от продуктова страница връща в каталога със същите филтри и на същото място в списъка.

**Architecture:** Смяната на номер/цвят заменя записа в историята. Филтрите на каталога се четат от адреса и се пишат в него с `replace` чрез чисти функции в `shared/catalogueFilters.ts`. `ScrollToTop` в `App.tsx` възстановява запазена позиция при `popstate`.

**Tech Stack:** React 19, wouter (`setLocation(path, { replace: true })`, `useSearch`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-back-navigation-design.md`

## Global Constraints

- Нови параметри: `brand` (повтаря се за всеки производител), `inStock=1`, `enquiry=1`, `minPrice`, `maxPrice`, `sort` (пропуска се при `relevance`). Съществуващите `path`, `page`, `query`, `promotion` не се променят.
- Промяна на филтър маха `page`. Записът е винаги с `{ replace: true }`.
- Canonical и SSR prefetch не се пипат.
- Без нови зависимости.

## Review Focus

- Производител със запетая или `&` в името (`Бултекс 99`, `A&B`) → `URLSearchParams` го кодира, повтарящ се `brand` го пази цял. Тест в Task 2.
- Смяна на страница (`?page=2`) не трябва да чисти филтрите (днешен бъг: ефектът на ред 77 вика `resetFilters` при смяна на `requestedPage`). Тест в Task 2 + проверка в браузъра.
- Невалиден `sort` или `minPrice=abc` в адреса → `relevance` / празно. Тест в Task 2.
- Вход в категория от менюто след филтриране → без филтри (линкът е без параметри). Проверка в браузъра.
- Списъкът се зарежда асинхронно → възстановяването на позицията изчаква височината на страницата (до ~2 s). Проверка в браузъра.

---

### Task 1: Номер/цвят без нов запис в историята

**Files:** Modify `client/src/pages/Product.tsx` (двата `setLocation(`/product/${variant.slug}`)`); Test `server/productColorVariants.test.ts`

- [ ] Тест: `expect(productPage).toContain('setLocation(`/product/${variant.slug}`, { replace: true })')` и `not.toMatch(/setLocation\(`\/product\/\$\{variant\.slug\}`\)/)`. Пусни → FAIL.
- [ ] Добави `{ replace: true }` на двете места. Пусни → PASS.

### Task 2: Филтрите в адреса

**Files:** Modify `shared/catalogueFilters.ts`, `client/src/pages/Category.tsx`; Create `server/catalogueFilters.test.ts`

**Interfaces (Produces):**
- `type CatalogueSort = "relevance" | "price-asc" | "price-desc" | "name-asc" | "name-desc"`
- `type CatalogueUrlFilters = { brands: string[]; inStock: boolean; enquiry: boolean; minPrice: string; maxPrice: string; sort: CatalogueSort; query: string }`
- `readCatalogueFilters(search: string): CatalogueUrlFilters`
- `withCatalogueFilters(search: string, patch: Partial<CatalogueUrlFilters>): string` — връща нов query string (без `?`), без `page`, празните стойности махнати.

- [ ] Тестове: round-trip `brands: ["Бултекс 99", "A&B, C"]`; `inStock`/`enquiry` → `"1"`; `sort: "relevance"` не се пише; `withCatalogueFilters("page=3&path=x", { inStock: true })` пази `path`, маха `page`; `readCatalogueFilters("sort=bad&minPrice=abc")` → `sort: "relevance"`, `minPrice: ""`. Пусни → FAIL.
- [ ] Имплементирай двете функции. Пусни → PASS.
- [ ] `Category.tsx`: махни `useState` за brands/inStock/enquiry/minPrice/maxPrice/sort/query; чети ги с `useMemo(() => readCatalogueFilters(search), [search])`; `updateFilters(patch)` = `setLocation(`${basePath}?${withCatalogueFilters(search, patch)}`, { replace: true })`. `resetFilters` пише празни стойности (запазва `manufacturerQuery` локален). Ефектът на ред 77 вече не вика `resetFilters`.
- [ ] `pnpm check` и `pnpm test` → зелено.

### Task 3: Възстановяване на позицията при „Назад“

**Files:** Modify `client/src/App.tsx` (`ScrollToTop`); Test `server/scrollRestoration.test.ts` (source-string, както другите UI тестове)

- [ ] Тест: `App.tsx` съдържа `"popstate"`, `sessionStorage` и `history.scrollRestoration = "manual"`. Пусни → FAIL.
- [ ] `ScrollToTop`: запазва `scrollY` по ключ `pathname+search` в `sessionStorage` (`joan-scroll:`) при скрол (rAF throttle); при `popstate` вместо „най-горе“ възстановява запазената стойност, като опитва всеки кадър, докато `scrollHeight` стигне позицията или минат 2 s. Пусни → PASS.

### Task 4: Проверка

- [ ] `pnpm check`, `pnpm test`.
- [ ] Браузър, десктоп и 375px: каталог „Работно облекло“ → филтър производител + „Само налични“ + страница 2 → обувка → 3 номера → „Назад“ веднъж → каталогът е със същите филтри, страница и позиция.
- [ ] Commit само с одобрение.
