# Remove Manus and Netlify — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The code no longer depends on Manus or Netlify, and the store, admin, cart, orders and images keep working locally.

**Architecture:** Deletion-first. Every Manus/Netlify module is removed together with its callers. Admin sign-in is already the customer-account login with staff roles (`staff.me`, `scripts/bootstrap-admin.mts`); the Manus OAuth path and the `source: "manus"` bridge go away. Media stays on local disk under the existing `/manus-storage/` URL path (DB data untouched).

**Tech Stack:** Express + tRPC + Drizzle (MySQL), React + wouter, Vite 7, Vitest, Windows (`node node_modules/...` instead of `pnpm` scripts).

**Spec:** `docs/superpowers/specs/2026-12-07-remove-manus-netlify-design.md`

## Global Constraints

- Branch `chore/remove-manus-netlify` from `main` (619d9f4). No commit/push/merge without the owner's approval.
- No DB migrations, no data edits; `catalogue_product_ai_content`, `users` and every other table stay as they are.
- `/manus-storage/` URL prefix stays (it is stored in thousands of product rows).
- Previously generated AI texts stay viewable/reviewable in the admin.
- Baseline test failures (not ours): categoryImageTone x2, homeSeo, navigationConfig, returnsFooterRefinements, seoEnvironment. Any other failure is a regression.
- Commands: type-check `node node_modules/typescript/bin/tsc --noEmit -p .`; tests `node node_modules/vitest/vitest.mjs run`; build `node node_modules/vite/bin/vite.js build && node node_modules/vite/bin/vite.js build --config vite.config.ssr.ts` (NODE_ENV=production).
- Dependency removal edits `package.json` + `pnpm-lock.yaml` via `corepack pnpm remove <pkg>`; nothing is added.

## Review Focus

1. A signed-out visitor hitting an admin URL is sent to `/account`, not to a dead OAuth URL (old `startLogin` redirect on `UNAUTHED_ERR_MSG`).
2. An admin (role slug `admin`) still sees admin-only sections (AI content, manual content, database) after the `source === "manus"` checks go.
3. Product create/update and image upload still work with no Forge env vars (local disk path).
4. Contact/order enquiries still save when `notifyOwner` is gone (no thrown error, no unhandled promise).
5. The AI content admin page still lists and lets you review/publish stored texts, with no generate/queue/settings controls left that call removed routes.

---

### Task 1: Branch and remove Netlify

**Files:** delete `netlify.toml`, `netlify/functions/server.ts`, `server/netlifyDeployment.test.ts`, `docs/netlify-deployment.md`; modify `package.json`/`pnpm-lock.yaml` (remove `@netlify/functions`); grep `.gitignore`, `PRODUCTION_DEPLOYMENT.md` for netlify lines.

- [ ] `git switch -c chore/remove-manus-netlify`
- [ ] Delete the files, `corepack pnpm remove @netlify/functions`.
- [ ] Run: `git grep -il netlify -- . ':!docs' ':!pnpm-lock.yaml'` → Expected: only text to fix in docs-like files (handled in Task 7) or nothing in code.
- [ ] Type-check + tests → Expected: tsc 0; only baseline failures.

### Task 2: Remove Manus dev tooling and unused helpers

**Files:** `vite.config.ts` (drop `vitePluginManusRuntime`, `vitePluginManusDebugCollector`, `.manus*` allowedHosts), delete `client/public/__manus__/`, `client/src/components/ManusDialog.tsx`, `server/_core/{heartbeat,dataApi,map,imageGeneration,voiceTranscription}.ts`; `server/_core/security.ts` (drop `https://manus-analytics.com` from CSP); `package.json` (remove `vite-plugin-manus-runtime`); `.gitignore` Manus lines; delete `client/src/main.tsx` if nothing builds from it (index.html and SSR use `entry-client.tsx`; verify `vite.config*.ts` inputs first).

- [ ] Update `server/securityHeaders.test.ts` first so it asserts the CSP has no `manus-analytics.com`; run it → Expected: FAIL.
- [ ] Make the removals → securityHeaders test PASS.
- [ ] Type-check, tests, build → Expected: tsc 0, baseline failures only, both Vite builds succeed.

### Task 3: Remove Manus OAuth

**Interfaces:**
- Produces: `createContext` returns `{ req, res, user: null }` typed as today (`User | null`) — permission procedures keep resolving staff from the customer cookie.
- Produces: client `redirectToLoginIfUnauthorized` navigates to `/account`.

**Files:** delete `server/_core/oauth.ts`, `server/_core/sdk.ts`, `server/_core/types/manusTypes.ts`; modify `server/_core/context.ts`, `server/_core/index.ts`, `server/_core/productionApp.ts` (drop `registerOAuthRoutes`), `server/_core/trpc.ts` (drop `protectedProcedure`/`adminProcedure` if unused after Task 5), `server/_core/env.ts` (drop `appId`, `oAuthServerUrl`, `ownerOpenId`), `server/accessControl.ts` (drop the `ctx.user?.role === "admin"` bridge and `"manus"` from `source`), `server/permissionProcedures.ts` (`administratorOnly` = role slug `admin`), `server/routers.ts` (drop `auth` router), `shared/const.ts` (drop OAuth state helpers), `client/src/const.ts` (drop `startLogin`), `client/src/entry-client.tsx` (unauthorized → `/account`; drop `manus-cookie` header), `client/src/components/DashboardLayout.tsx` (drop the second login button, `legacyLogout`, `manus-cookie`, `auth.me` invalidation, `source === "manus"`), `client/src/pages/Admin.tsx` (`source` type and line ~3521 check), `client/src/_core/hooks/useAuth.ts` (delete if no importer remains); comments in `drizzle/schema.ts` (comments only).

- [ ] Update tests that pin Manus admin behaviour (`adminAccess`, `adminProcedures`, `rolePermissions`, `auth.logout`, `adminSsrSafety`, others found by `git grep -l "manus" server/*.test.ts`): replace "Manus admin gets access" cases with "role slug admin gets access"; delete `auth.logout.test.ts` cases for the removed router. Add one test: a context with `user` of role `admin` but no customer cookie gets **no** staff access. Run → Expected: the new test FAILS.
- [ ] Make the code changes → new test PASS.
- [ ] Type-check, tests → Expected: tsc 0, baseline failures only.

### Task 4: Remove the AI generator, keep stored texts

**Files:** delete `server/_core/llm.ts`; `server/aiContentService.ts` (remove `checkFreeAiConnection`, `generateAdminAiContent`, `enqueueAiGeneration`, the queue worker, `getAdminAiSettings`/`saveAdminAiSettings` and anything only they use; keep list/category/id/review/update functions); `server/routers.ts` (drop `aiSettings`, `saveAiSettings`, `checkFreeAiConnection`, `generateAiContent`, `enqueueAiGeneration`); `client/src/pages/AdminAIContent.tsx` (drop settings card, connection check, generate/queue buttons); `server/aiContentGeneration.test.ts` (delete generation cases, keep review cases if any).

- [ ] Ruling to record: `createAdminProduct` inserting an `aiStatus: "pending"` row (catalogueService ~1180) — remove it if no remaining code reads "pending" as a queue; keep the table and its rows.
- [ ] Type-check, tests, then browser: `/admin/ai-content` loads, lists texts, review/publish still works.

### Task 5: Remove owner notifications

**Files:** delete `server/_core/notification.ts`; `server/_core/systemRouter.ts` (keep `health`, drop `notifyOwner`); `server/catalogueService.ts` (drop the `notifyOwner` import and call ~1634, keep the enquiry insert).

- [ ] Tests that mock `./_core/notification` updated; type-check, tests.

### Task 6: Local-only storage and Google redirect

**Files:** `server/storage.ts` (remove Forge upload/download branch; local disk only; keep `/manus-storage/` URLs), `server/_core/storageProxy.ts` (keep the static `/manus-storage` handler, drop the remote-proxy branch), `server/_core/env.ts` (drop `forgeApiUrl`/`forgeApiKey`), `server/googleCustomerAuth.ts` (`DEFAULT_GOOGLE_REDIRECT_URI` → derived from `PUBLIC_SITE_ORIGIN`/existing env, else `http://localhost:3000/...`; check what `googleCustomerAuth.test.ts` expects), `scripts/generate-portable-media-manifest.mjs` (source origin must come from env, no `manus.space` default), `server/_core/production.ts` + `vite.ts` (OG image fallback path unchanged).

- [ ] Update `localUploadStorage`/`localMediaStorage`/`productUploadWorkflow` tests that branch on Forge env; type-check, tests.
- [ ] Browser: admin product edit, upload an image to a **test** product in the local DB, image shows.

### Task 7: Docs and final verification

**Files:** `CLAUDE.md` (Manus → "originally built in Manus; no longer used"), `docs/PROJECT_OVERVIEW.md`, `ARCHITECTURE.md`, `INTEGRATIONS.md`, `DEVELOPMENT_WORKFLOW.md`, `KNOWN_ISSUES.md`, `PRODUCTION_DEPLOYMENT.md`, `todo.md` — current-state statements only; historical audit docs stay.

- [ ] `git grep -niE "manus|netlify" -- server client shared scripts vite.config.ts package.json` → Expected: only the `/manus-storage/` path, its comments, and the scheduled media rename note.
- [ ] tsc, full vitest, both Vite builds.
- [ ] Browser desktop + 375px: home, catalogue, product with sizes, cart + quantity, checkout form (no submit), `/account` login page, `/admin` signed out → login screen with one button.
- [ ] Whole-branch review, then report to the owner and wait for commit approval.
