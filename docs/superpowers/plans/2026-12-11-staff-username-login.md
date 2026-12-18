# Staff username login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff can sign in with a username or email; admins create staff profiles and set any password from `/admin/users-roles`.

**Architecture:** Nullable unique `customer_profiles.username`. `loginCustomer` looks up by email when the identifier contains `@`, otherwise by username. Two new `access.*` tRPC procedures reuse `accessControl.ts` patterns (transaction, `assertDelegation`, `adminActivities`).

**Tech Stack:** TypeScript, Express + tRPC, drizzle-orm (MySQL), React, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-staff-username-login-design.md`

## Global Constraints

- Username: `^[a-z0-9._-]{3,40}$` after trim + lower-case (no `@`), unique, only on profiles with a staff role.
- Self-set password minimum: **8** (registration, bootstrap script). Admin-set password (createStaff, resetPassword): min 1, max 256.
- Migration is additive only and applied only to local `joan_local` (127.0.0.1). No production DB.
- Login error text stays `"Невалиден имейл или парола."` for every failure (no username enumeration).
- No commit/push without the owner's explicit approval (CLAUDE.md).

## Review Focus

- `Admin` / ` admin ` typed at login → same account as `admin` (normalisation). Test in Task 2.
- Username equal to another profile's username → clear Bulgarian error, no 500. Test in Task 3.
- Assigning the `customer` role to a staff profile that has a username → username cleared, so a demoted operator cannot log in by username. Test in Task 3.
- Creating staff with an email that already exists → error, no half-created rows. Test in Task 3.
- Admin sets password `123` → accepted and login with `123` works. Test in Task 2/3.

---

### Task 1: Schema + migration

**Files:** Modify `drizzle/schema.ts` (customerProfiles); generated `drizzle/0036_*.sql` + `drizzle/meta/*`.

- [ ] Add `username: varchar("username", { length: 40 }).unique()` to `customerProfiles`.
- [ ] Run `npx drizzle-kit generate`; check the SQL is a single `ALTER TABLE ... ADD username` + unique index.
- [ ] Run `npx drizzle-kit migrate` (DATABASE_URL → 127.0.0.1/joan_local only; verify before running).

### Task 2: Password rules + login by username

**Files:** `server/customerAccounts.ts`, `server/routers.ts:168`, `server/customerAuthRouter.ts:15`, `client/src/pages/CustomerAccount.tsx`, tests `server/customerLogin.test.ts`, `server/customerRegistration.test.ts`.

**Produces:** `normalizeStaffUsername(value: unknown): string | null` (null when invalid); `hashCustomerPassword(password)` without length check; `PASSWORD_MIN_LENGTH = 8` exported.

- [ ] Tests: `normalizeStaffUsername(" Admin ") === "admin"`, `("a@b") === null`, `("ab") === null`; `hashCustomerPassword("123")` verifies; login with identifier `"Admin"` queries by username and sets the cookie; login with email still works; registration rejects a 7-char password and accepts 8.
- [ ] Implement; `loginCustomer(identifier, password, response)` picks `customerProfiles.email` vs `customerProfiles.username` by `includes("@")`.
- [ ] Router `login` input: `{ email: z.string().trim().min(1).max(320), password }` (keep field name `email` for client compatibility).
- [ ] Registration zod + `validateCustomerRegistrationInput` + client check use 8.
- [ ] Login form: input `type="text"`, `autoComplete="username"`, label/placeholder "Имейл или потребителско име" / "Email or username".
- [ ] `npx vitest run server/customerLogin.test.ts server/customerRegistration.test.ts` → PASS.

### Task 3: createStaff + setUsername + resetPassword without minimum

**Files:** `server/accessControl.ts`, `server/accessRouter.ts`, test `server/staffAccounts.test.ts` (new).

**Produces:**
- `createStaffAccount(actor, { username, firstName, lastName, email, password, roleId }) → { success: true, customerId }` — requires `users.assign_roles` + `users.manage_passwords`; role must not be `customer`; `assertDelegation` on the role; inserts profile (`active`, `activatedAt`, `emailVerifiedAt`=now), credentials, `users` row (`joan-customer:<id>`), links role; logs `customer.staff_created`. Duplicate email/username → `CONFLICT` "Имейлът или потребителското име вече се използват."
- `setStaffUsername(actor, customerId, username | null)` — `users.assign_roles`; profile must have a non-customer role; logs `customer.username_changed`.
- `assignAccessRole`: when the new role is `customer`, also set `username: null`.
- `listAccessUsers` returns `username`.
- `access.resetPassword` input `newPassword: z.string().min(1).max(256)`.
- [ ] Tests (fake tx like `customerLogin.test.ts`): missing permission → FORBIDDEN; invalid username → BAD_REQUEST; duplicate → CONFLICT; success inserts profile + credential with hash verifying `"123"`; demotion to customer clears username.
- [ ] Implement + wire `access.createStaff`, `access.setUsername`.
- [ ] `npx vitest run server/staffAccounts.test.ts server/usersRolesUi.test.ts` → PASS.

### Task 4: Admin UI

**Files:** `client/src/components/AdminUsersRoles.tsx`.

- [ ] Remove the 12-char client check and the "Минимум 12 символа" placeholder (non-empty only).
- [ ] "Нов служител" button (visible with both permissions) → form: потребителско име, име, фамилия, имейл, парола, роля (non-customer roles) → `access.createStaff`, invalidate users list, show errors.
- [ ] Username column/label in user list; inline edit for staff rows → `access.setUsername`.
- [ ] Reuse existing Button/Input/Label and the page's existing CSS classes.

### Task 5: Bootstrap script

**Files:** `scripts/bootstrap-admin.mts`, `docs/ADMIN_ACCESS.md`.

- [ ] Remove dead `createActivationToken` link mode; `--password-env VAR` becomes required (min 8); add `--username` (validated with `normalizeStaffUsername`), stored on the profile.
- [ ] Update usage text in header and `docs/ADMIN_ACCESS.md`.

### Task 6: Verify

- [ ] `npm run check` → 0 errors; `npm test` → all pass.
- [ ] Dev server: create test operator with password `123` from the UI, log out, log in with its username at desktop and 375px; check email login still works.
