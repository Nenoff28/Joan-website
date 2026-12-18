# Speedy shipping (Stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Speedy as the first provider behind a common shipping architecture: checkout quotes, order shipping data, operator-created waybills, labels, tracking, cancel, and an "Интеграции" admin section.

**Architecture:** Extend `server/couriers/` with a `ShippingProvider` interface and a `speedy/` implementation; persist shipping data in new tables linked to `order_requests`; expose tRPC routers (public checkout, admin); UI lives in the existing Checkout, `/admin/requests/:id` and `Admin.tsx`.

**Tech Stack:** React 19, TypeScript, Express + tRPC 11, Drizzle + MySQL 8.4, zod 4, vitest, Playwright (msedge channel).

**Spec:** `docs/superpowers/specs/2026-12-15-shipping-integrations-design.md` (+ `docs/integrations/speedy.md`, `00-stage0-analysis.md`).

## Global Constraints

- Work only in worktree `C:\Users\user\Desktop\redisgn\Joan-website-integrations`, branch `feature/joan-integrations`, DB `joan_integrations_test`, port 3100. Never touch `joan_local`, `catalogue_products` data, or push/deploy.
- No new dependencies; do not edit `package.json`.
- Credentials only from env (`SPEEDY_API_BASE_URL`, `SPEEDY_API_USERNAME`, `SPEEDY_API_PASSWORD`, `SPEEDY_MODE`, `INTEGRATIONS_ENV`); never in source, fixtures, logs, docs or responses. `live` mode is rejected unless `INTEGRATIONS_ENV=production`.
- Prices are EUR. No invented weights, sizes, prices, service ids or limits; limits are admin settings that default to "not set".
- Bulgarian user-facing text; code and identifiers in English. Follow existing conventions (zod inputs, `permissionProcedure`, `logAdminActivity`, source-reading UI tests as in `server/*UI.test.ts`).
- Migration is generated with `corepack pnpm exec drizzle-kit generate`, applied with `drizzle-kit migrate`; number `0036` will be renumbered at merge (see `PROGRESS.md`).
- Real API tests are in `*.live.test.ts`, run only with `SPEEDY_LIVE_TESTS=1`, and are reported separately from mocked tests.

## Review Focus

1. Double click / retry on "Създай товарителница" → exactly one `shipments` row and one API create call.
2. Create call times out → state `unknown`; next action searches by `ref1` before any create.
3. Client sends a tampered or expired `quoteToken`, or a price field → order rejected / price ignored.
4. Cart with a product lacking `product_logistics` → no quote, status `needs_review`, order still accepted as individual quote.
5. Speedy down or returns `error` with HTTP 200 → checkout shows a Bulgarian message, other couriers/admin keep working, journal records the failure.

---

### Task 1: Permissions, admin section path, mode guard

**Files:**
- Modify: `shared/permissions.ts`, `server/accessControl.ts` (only if admin role seeding is not derived from `ALL_PERMISSIONS`)
- Create: `server/couriers/mode.ts`
- Test: `server/integrationsAccess.test.ts`

**Interfaces:**
- Produces: permissions `integrations.read`, `integrations.write` (group "Интеграции"); `ADMIN_SECTION_PERMISSIONS["/admin/integrations"] = "integrations.read"`; `resolveIntegrationMode(requested: "test" | "live", env: Record<string, string | undefined>): "test" | "live"` throws `Error("Реалният режим е забранен в тази среда.")` when `requested === "live"` and `env.INTEGRATIONS_ENV !== "production"`.

- [ ] **Step 1: Write failing tests** — `normalizePermissions(["integrations.write"])` contains `integrations.read`; `canVisitAdminSection(["integrations.read"], "/admin/integrations")` is true and false for `[]`; `OPERATOR_PERMISSIONS` does not include integrations; `resolveIntegrationMode("live", {INTEGRATIONS_ENV:"local-test"})` throws, with `"production"` returns `"live"`, `"test"` always returns `"test"`.
- [ ] **Step 2: Run** `corepack pnpm exec vitest run server/integrationsAccess.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the permission group (after "Поръчки"), the section path, and `mode.ts`. Check how the built-in "Администратор" role gets its permissions; if stored in DB rows, add a migration statement in Task 2 that appends the two keys to that role's permission list.
- [ ] **Step 4: Run** the test and `corepack pnpm run check` — expect PASS / no type errors.
- [ ] **Step 5: Commit** `feat(integrations): permissions and live-mode guard`.

### Task 2: Schema and migration

**Files:**
- Modify: `drizzle/schema.ts`
- Create: `drizzle/0036_*.sql` (generated), `docs/integrations/DATABASE_MIGRATIONS.md`
- Test: `server/integrationsSchema.test.ts`

**Interfaces:**
- Produces (Drizzle exports, all with `createdAt/updatedAt` timestamps):
  - `integrationSettings`: `provider` varchar(32) unique, `enabled` bool default false, `mode` enum(`test`,`live`) default `test`, `configJson` text (non-secret: `senderJson`, `allowedServiceIds`, `payer`, `shippingInTotal`, `codEnabled`, `codMaxEur`, `limits`), `lastSuccessAt`, `lastErrorAt`, `lastErrorMessage` varchar(500).
  - `integrationOperations`: `id`, `provider`, `operation` varchar(64), `isTest` bool, `ok` bool, `durationMs` int, `httpStatus` int null, `errorCode` varchar(64) null, `errorMessage` varchar(500) null, `orderRequestId` int null, `actorId` int null; index `(provider, createdAt)`.
  - `productLogistics`: `productId` unique FK → `catalogue_products.id`, `weightKg` decimal(10,3) null, `lengthCm/widthCm/heightCm` decimal(8,1) null, `unit` varchar(16) null, `packQuantity` decimal(10,3) null, `palletQuantity` decimal(10,3) null, `fragile` bool default false, `oversized` bool default false, `restricted` bool default false, `verifiedAt` null, `verifiedBy` int null.
  - `orderShipping`: `orderRequestId` unique FK, `provider` varchar(32), `serviceId` int null, `deliveryType` enum(`address`,`office`,`locker`,`pickup`,`quote_pending`), `officeCode` varchar(32) null, `addressJson` text null, `quoteAmountEur` decimal(10,2) null, `quoteDeadline` datetime null, `payer` enum(`recipient`,`sender`) null, `codAmountEur` decimal(10,2) null, `parcelsJson` text, `status` enum(`needs_review`,`quoted`,`confirmed`), `isTest` bool.
  - `shipments`: `orderShippingId` FK, `provider`, `idempotencyKey` varchar(64) unique, `state` enum(`creating`,`unknown`,`created`,`cancelled`,`failed`), `shipmentNumber` varchar(32) null, `parcelNumbersJson` text null, `priceEur` decimal null, `pickupDate` date null, `deliveryDeadline` datetime null, `isTest` bool, `createdBy` int, `cancelledAt` null.
  - `shipmentEvents`: `shipmentId` FK, `code` varchar(32), `label` varchar(255), `place` varchar(160) null, `occurredAt` datetime, unique `(shipmentId, occurredAt, code)`.

- [ ] **Step 1: Write failing test** `integrationsSchema.test.ts` asserting each table export exists with the listed column names (`getTableColumns`).
- [ ] **Step 2: Run** the test — expect FAIL.
- [ ] **Step 3: Add the tables** to `schema.ts`; FK names under 64 chars (see `docs/DATABASE.md`). Run `corepack pnpm exec drizzle-kit generate`, review the SQL (CREATE TABLE only), then `corepack pnpm exec drizzle-kit migrate` against `joan_integrations_test`. Document tables, rollback (`DROP TABLE` in reverse order, safe because nothing references them) and the renumbering note in `DATABASE_MIGRATIONS.md`.
- [ ] **Step 4: Run** the test, `corepack pnpm run check`, and confirm `SELECT COUNT(*) FROM catalogue_products` is still 11024.
- [ ] **Step 5: Commit** `feat(integrations): shipping tables and migration`.

### Task 3: Common models, ShippingProvider, parcel planner

**Files:**
- Modify: `server/couriers/types.ts`
- Create: `server/couriers/provider.ts`, `server/couriers/parcelPlanner.ts`
- Test: `server/parcelPlanner.test.ts`

**Interfaces:**
- Produces in `types.ts`: `ShippingAddress {siteId?: number; city: string; postcode: string; street?: string; streetNo?: string; details?: string}`, `Parcel {weightKg: number; lengthCm?: number; widthCm?: number; heightCm?: number}`, `DeliveryType = "address"|"office"|"locker"`, `ShippingQuote {provider: CourierId; serviceId: number; serviceName: string; priceEur: number; deliveryDeadline: string | null}`, `ShipmentRef {shipmentNumber: string; parcelNumbers: string[]; priceEur: number | null; pickupDate: string | null; deliveryDeadline: string | null}`, `TrackingEvent {code: string; label: string; place: string | null; occurredAt: string}`. `CourierId` stays `"econt" | "speedy"`.
- Produces in `provider.ts`: `ShippingProvider` with `searchSites(query: string): Promise<Site[]>`, `listOffices(siteId?: number): Promise<CourierOffice[]>`, `quote(input: QuoteInput): Promise<ShippingQuote[]>`, `validateAddress(address: ShippingAddress): Promise<{ok: boolean; message?: string}>`, `createShipment(input: CreateShipmentInput): Promise<ShipmentRef>`, `findShipmentByRef(ref: string): Promise<ShipmentRef | null>`, `printLabel(parcelNumbers: string[]): Promise<Buffer>`, `track(parcelNumber: string): Promise<TrackingEvent[]>`, `cancelShipment(shipmentNumber: string, comment: string): Promise<void>`.
- Produces in `parcelPlanner.ts`: `planParcels(lines: {productId: number; quantity: number; logistics: LogisticsRow | null}[]): {status: "ok"; parcels: Parcel[]; totalWeightKg: number} | {status: "needs_review"; missingProductIds: number[]; reasons: ("no_weight"|"restricted"|"oversized")[]}`.

- [ ] **Step 1: Write failing tests** — two lines with weights 2 kg×3 and 0.5 kg×4 give total 8 kg and one parcel of 8 kg; a line with `logistics: null` or `weightKg: null` → `needs_review` with that product id; `restricted: true` → `needs_review` reason `restricted`; `quantity` multiplies weight; empty input → `needs_review`.
- [ ] **Step 2: Run** `corepack pnpm exec vitest run server/parcelPlanner.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** types, interface, planner. Planner groups into a single parcel per order for Stage 1 (multi-parcel splitting rules are a business decision, recorded in `docs/integrations/speedy.md` open questions) and never invents values.
- [ ] **Step 4: Run** test and `check` — expect PASS.
- [ ] **Step 5: Commit** `feat(integrations): shipping models, provider interface, parcel planner`.

### Task 4: Speedy HTTP client with journal

**Files:**
- Create: `server/couriers/speedy/client.ts`, `server/couriers/operationsLog.ts`
- Test: `server/speedyClient.test.ts` (mocked `fetch`, labeled MOCK)

**Interfaces:**
- Produces: `createSpeedyClient(cfg: {baseUrl: string; username: string; password: string; mode: "test"|"live"}, deps?: {fetch?: typeof fetch; log?: OperationLogger; timeoutMs?: number}): { call<T>(path: string, body: Record<string, unknown>, opts?: {operation: string; retries?: number; orderRequestId?: number; actorId?: number}): Promise<T>; callBinary(path: string, body: Record<string, unknown>): Promise<Buffer> }`; `class SpeedyApiError extends Error {code: string | null; httpStatus: number | null; retryable: boolean}`; `OperationLogger = (entry: {provider: "speedy"; operation: string; isTest: boolean; ok: boolean; durationMs: number; httpStatus?: number; errorCode?: string; errorMessage?: string; orderRequestId?: number; actorId?: number}) => Promise<void>`; `dbOperationLogger` in `operationsLog.ts` writes `integrationOperations` and updates `integrationSettings.lastSuccessAt/lastErrorAt`.

- [ ] **Step 1: Write failing tests** — success logs `ok: true`; body with `error: {message, code}` at HTTP 200 throws `SpeedyApiError` (not retryable); HTTP 503 retries up to `retries` only when `retries > 0` (default 0, create calls never retry); timeout throws retryable `SpeedyApiError`; the logged entry never contains `password` or the request body; a non-JSON body throws.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** POST JSON `{userName, password, language: "BG", ...body}` with `AbortSignal.timeout`, truncated `errorMessage` to 500, no body in logs. `callBinary` for `print` returns PDF bytes (check `%PDF` signature using `assertUploadSignature` semantics).
- [ ] **Step 4: Run** tests — expect PASS.
- [ ] **Step 5: Commit** `feat(integrations): Speedy client with journal and error handling`.

### Task 5: Speedy provider — locations, offices, services, quote, validation

**Files:**
- Create: `server/couriers/speedy/provider.ts`, `server/couriers/speedy/mappers.ts`
- Modify: `server/couriers/speedy.ts` (old adapter: keep exports used by `shippingService.ts` until Task 8, then delete)
- Test: `server/speedyMappers.test.ts` (mock, fixtures built from the documented structures with synthetic values), `server/speedy.live.test.ts` (REAL, gated)

**Interfaces:**
- Consumes: `createSpeedyClient`, `ShippingProvider` (Tasks 3–4).
- Produces: `createSpeedyProvider(client, settings: {allowedServiceIds: number[]; payer: "RECIPIENT"|"SENDER"; sender: SenderConfig | null}): ShippingProvider`; mappers `mapSite`, `mapOffice` (keeps `isLocker` from `type === "APT"`), `mapCalculation`, `mapTrackedOperation`; all pure and tolerant of unknown fields.
- Live test checks (REAL API, test user): `client/contract` returns a client; `searchSites("София")` non-empty; `listOffices()` contains lockers and offices; `quote` to office / locker / address for 2 kg and for a heavy 25 kg parcel returns prices or a documented per-service error; `validateAddress` rejects an invalid street; wrong password → `SpeedyApiError`.

- [ ] **Step 1: Write failing mapper tests** (mock) and the gated live tests.
- [ ] **Step 2: Run** mapper tests — FAIL.
- [ ] **Step 3: Implement** provider methods using `location/site`, `location/street`, `location/office`, `services/destination`, `calculate`, `validation/address`. Services come from `services` response filtered by `allowedServiceIds` (empty list = all services the API returns for the route). Currency must be EUR or the quote is rejected.
- [ ] **Step 4: Run** mapper tests, then `SPEEDY_LIVE_TESTS=1 corepack pnpm exec vitest run server/speedy.live.test.ts`; record real results in `docs/integrations/test-results.md` (REAL vs MOCK columns).
- [ ] **Step 5: Commit** `feat(integrations): Speedy provider for locations, offices, services and quotes`.

### Task 6: Quote tokens, order shipping persistence, checkout pricing

**Files:**
- Create: `server/couriers/quoteToken.ts`, `server/orderShipping.ts`
- Modify: `server/catalogueService.ts` (`createOrderRequest`), `server/routers.ts` (input schema)
- Test: `server/quoteToken.test.ts`, `server/orderShipping.test.ts`

**Interfaces:**
- Produces: `signQuote(payload: QuotePayload, secret: string, nowMs?: number): string`; `verifyQuote(token: string, secret: string, nowMs?: number): QuotePayload` throws `Error("Офертата за доставка е невалидна или изтекла.")`; `QuotePayload {provider; serviceId; deliveryType; officeCode?: string; addressHash?: string; parcelsHash: string; amountEur: number; exp: number}`; `hashParcels(parcels: Parcel[]): string`; `saveOrderShipping(tx, orderRequestId: number, input: {quoteToken?: string; provider?: CourierId; deliveryType: DeliveryType | "pickup" | "quote_pending"; officeCode?: string; address?: ShippingAddress}, parcelPlan): Promise<void>`.
- `createOrderRequest` input gains optional `shipping: {quoteToken?, provider?, deliveryType, officeCode?, address?}`; any client price field is ignored; with `needs_review` plan the status is `needs_review` and no amount is stored; with a token, the plan is re-computed on the server and `parcelsHash` must match.

- [ ] **Step 1: Write failing tests** — valid token round-trips; tampered amount fails; expired fails; different secret fails; order with changed cart (different `parcelsHash`) is rejected; order without `shipping` still works exactly as before (existing `orderRequestAtomic.test.ts` stays green); order with `needs_review` stores `status: "needs_review"`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** using `crypto.createHmac("sha256", secret)` with `JWT_SECRET`-derived key (`"shipping-quote"` label), constant-time compare. Persist inside the existing `createOrderRequest` transaction.
- [ ] **Step 4: Run** new tests plus `corepack pnpm exec vitest run server/orderRequestAtomic.test.ts server/orderCampaignPrice.test.ts server/orderStatusHistory.test.ts`.
- [ ] **Step 5: Commit** `feat(integrations): signed shipping quotes stored with order requests`.

### Task 7: Shipment lifecycle (create, label, track, cancel)

**Files:**
- Create: `server/shipments.ts`
- Test: `server/shipments.test.ts` (mock provider), `server/speedy.live.test.ts` (REAL create/print/track/cancel with official test numbers)

**Interfaces:**
- Consumes: `ShippingProvider` (Task 3), `shipments`/`shipmentEvents` tables (Task 2).
- Produces: `createShipmentForOrder(orderRequestId: number, actorId: number, deps?: {provider?: ShippingProvider}): Promise<{shipmentId: number; shipmentNumber: string; state: "created"}>`; `getShipmentLabel(shipmentId: number): Promise<Buffer>`; `refreshTracking(shipmentId: number): Promise<TrackingEvent[]>`; `cancelShipmentById(shipmentId: number, actorId: number, comment: string): Promise<void>`.
- Rules: only orders whose status is `confirmed` and `order_shipping.status` is `quoted` or `confirmed`; unique `idempotencyKey` (= `requestNumber`) is inserted with state `creating` before the API call; second concurrent call fails on the unique key and returns the existing row; on `SpeedyApiError.retryable` or timeout set state `unknown` and require `findShipmentByRef(requestNumber)` before any new create; success stores numbers, price, pickup date; every action writes `logAdminActivity`.

- [ ] **Step 1: Write failing tests (mock provider)** — two parallel `createShipmentForOrder` calls → one `createShipment` call; timeout → state `unknown`, next call does `findShipmentByRef` first and adopts an existing shipment instead of creating; unconfirmed order rejected; cancel on `created` sets `cancelledAt`; tracking events are inserted once (re-run adds none).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** mock tests; then live: create a test shipment from a synthetic order (synthetic recipient data only), print the PDF (starts with `%PDF`), call `track` with the official test parcel numbers from the Speedy docs, cancel. Record results in `test-results.md`.
- [ ] **Step 5: Commit** `feat(integrations): idempotent shipment lifecycle`.

### Task 8: tRPC routers and provider registry

**Files:**
- Create: `server/couriers/registry.ts`, `server/shippingRouter.ts`, `server/integrationsRouter.ts`
- Modify: `server/routers.ts`, `server/couriers/shippingService.ts` (delete after migration), delete `server/couriers/speedy.ts` and update `server/courierSpeedy.test.ts`/`shippingService.test.ts` accordingly
- Test: `server/shippingRouter.test.ts`, `server/integrationsAuthorization.test.ts`

**Interfaces:**
- Produces: `getProvider(id: CourierId): Promise<ShippingProvider | null>` (null when disabled or not configured); public `shipping.sites({query})`, `shipping.offices({courier, siteId})`, `shipping.quote({courier, deliveryType, officeCode?, address?, items: {productSlug, quantity}[]}) → {status: "ok"; quotes: (ShippingQuote & {token: string})[]} | {status: "needs_review"} | {status: "unavailable"; message: string}` (rate limited like the old quote); admin `integrations.overview`, `integrations.getSettings({provider})`, `integrations.saveSettings` (write, calls `resolveIntegrationMode`), `integrations.testConnection`, `integrations.operations({provider, limit})`; admin `orderShipping.get({orderRequestId})`, `.recalculate`, `.update`, `.createShipment`, `.label`, `.track`, `.cancel` (permission `orders.write` + `integrations.read`).

- [ ] **Step 1: Write failing tests** — public quote never accepts a price field (zod strips it); anonymous call to admin procedures fails; a user with only `orders.read` cannot `createShipment`; `saveSettings` with `mode: "live"` fails in local env; unavailable Speedy yields `status: "unavailable"` and does not throw.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** routers using existing `permissionProcedure`; map `SpeedyApiError` to Bulgarian messages; remove the old `shippingService` only after `CourierOfficePicker` is moved to the new endpoints (Task 11 may land first — order Tasks 8 and 11 together if needed).
- [ ] **Step 4: Run** the new tests and the full suite `corepack pnpm exec vitest run`.
- [ ] **Step 5: Commit** `feat(integrations): shipping and integrations routers`.

### Task 9: Admin "Интеграции" section

**Files:**
- Create: `client/src/pages/AdminIntegrations.tsx`, `client/src/pages/adminIntegrations.css`
- Modify: `client/src/pages/Admin.tsx` (section registration and nav group), `client/src/App.tsx` only if a new route is needed
- Test: `server/adminIntegrationsUi.test.ts` (source-reading, existing pattern), `scripts/integrations-smoke.mjs` extension

**Interfaces:**
- Consumes: `integrations.*` procedures (Task 8). Overview cards (status, mode badge, last success/error, "Тест на връзката"), Speedy settings form (enabled, mode with disabled "Реален" option outside production, allowed services, payer, shipping-in-total, COD toggle and max, sender, weight/size limits left empty), operations table with filters. Passwords are never displayed or editable; the form shows "Задават се в .env на сървъра".

- [ ] **Step 1: Write failing UI-source test** (section path, permission gate, no password input, Bulgarian labels).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Invoke `ui-ux-pro-max:ui-styling` and implement** in the graphite-sidebar style; reuse existing `admin-*` classes; loading/empty/error/success states.
- [ ] **Step 4: Run** tests, `check`, then Playwright smoke at 1440 and 375 px; fix overflow.
- [ ] **Step 5: Commit** `feat(integrations): admin integrations section`.

### Task 10: Order detail shipping panel

**Files:**
- Modify: `client/src/pages/AdminOrderDetail.tsx`, `client/src/pages/adminOrderDetail.css` (also review the two flagged side-tab borders)
- Test: `server/orderShippingUi.test.ts`

**Interfaces:**
- Consumes: `orderShipping.*` (Task 8). Panel shows courier, delivery type, office/address, quote, payer, COD, parcels, status, waybill number, events, operation history; buttons: recalculate, edit, create waybill (disabled until order is confirmed, with double-click guard and confirmation dialog), view/print label (opens PDF), track, cancel (confirmation).

- [ ] **Step 1: Write failing UI-source test** (create button disabled while pending; confirmation present; no automatic creation).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** following the existing detail-page conventions.
- [ ] **Step 4: Run** tests, `check`; Playwright: open a synthetic order, create → print → track → cancel against the Speedy test user.
- [ ] **Step 5: Commit** `feat(integrations): shipping panel in order detail`.

### Task 11: Checkout delivery flow

**Files:**
- Modify: `client/src/pages/Checkout.tsx`, `client/src/components/CourierOfficePicker.tsx`, `client/src/lib/courierAddress.ts`
- Create: `client/src/components/ShippingOptions.tsx`
- Test: update `server/checkoutAddress.test.ts`, `server/courierAddress.test.ts`; new `server/checkoutShippingUi.test.ts`

**Interfaces:**
- Consumes: `shipping.sites/offices/quote` (Task 8). Flow: choose courier (only enabled ones) → delivery type (address / office / locker, when the courier supports it) → site search → office or address → server quote (price, deadline) → summary; recalculated on cart/address/office change; `quoteToken` sent with `createOrderRequest`; `needs_review` shows "Доставката се уточнява от оператор"; courier outage shows a Bulgarian message and keeps pickup / other courier available.

- [ ] **Step 1: Write failing tests** (token sent, no price field in the mutation input, recalculation hook dependencies).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Invoke `ui-ux-pro-max:ui-styling`, implement** keeping the current Checkout look; remove the hard-coded "2 кг" copy.
- [ ] **Step 4: Run** tests, `check`; Playwright at 1440/375: order with Speedy to office, to locker, to address; change cart (quote recalculates); product without logistics data.
- [ ] **Step 5: Commit** `feat(integrations): checkout with Speedy delivery options`.

### Task 12: Stage 1 verification and report

**Files:**
- Modify: `docs/integrations/PROGRESS.md`, `speedy.md`, `test-results.md`, `ENVIRONMENT.md`

- [ ] **Step 1:** Run `corepack pnpm run check`, `corepack pnpm exec vitest run`, `corepack pnpm run build`; all must pass (record any pre-existing failures separately).
- [ ] **Step 2:** Run live suite with `SPEEDY_LIVE_TESTS=1`; run Playwright end-to-end (checkout → admin confirm → waybill → label → track → cancel) at desktop and 375 px.
- [ ] **Step 3:** Invoke `code-review` and `security-review` on the branch diff; fix findings; rerun Steps 1–2.
- [ ] **Step 4:** Invoke `superpowers:verification-before-completion`; update docs and write the Stage 1 report (items 1–16 of the master prompt); commit `docs(integrations): stage 1 report`.

---

## Self-review

- Spec coverage: models/interface (T3), journal/errors/timeouts (T4), locations/offices/quotes/validation (T5), tamper-proof price and logistics fallback (T6, T3), idempotent waybills, label, tracking, cancel (T7), routers and auth (T8), admin section (T9), order panel (T10), checkout (T11), tests and review (T12). Pickup request (`pickup`) and `shipment/update` are deferred to follow-up tasks: they depend on the operational rules to be agreed with Speedy.
- Names are consistent across tasks (`ShippingProvider`, `createSpeedyClient`, `signQuote`, `createShipmentForOrder`, `orderShipping.*`).
