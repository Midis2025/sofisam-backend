# SOFISAM Backend — Phase 2 Independent Security Verification Report

**Audit Date:** 2026-12-28  
**Audit Scope:** Independent, read-only security verification of Phase 1 and Phase 2 (RBAC and Session Security) in `sofisam-backend`.  
**Verdict:** **PASS WITH MINOR HARDENING RECOMMENDATIONS (Ready for Phase 2 Approval; 0 CRITICAL, 0 HIGH issues found in Phase 2 implementation)**

---

## 1. Executive Summary

An independent line-by-line code inspection, MongoDB schema/record inspection (read-only), live local HTTP probing (`http://localhost:3000`), edge-case probing, and full validation execution (`tsc`, `eslint`, `npm test`, `next build`) were conducted against `sofisam-backend`.

- **No CRITICAL or HIGH security vulnerabilities** were found in Phase 2 RBAC, JWT verification, `tokenVersion` enforcement, `passwordChangedAt` invalidation, CSRF protection, or protected API endpoints.
- **Authorization is authoritative:** Every protected API endpoint resolves the caller from MongoDB via `getCurrentAdmin()` -> `requireAdmin()` / `requireSuperAdmin()` (`src/lib/auth.ts`), ignoring client-supplied role claims and failing closed (`401`) on database errors.
- **Real Superadmin credentialed login caveat:** Live password login for the existing production `super_admin` record was **not** executed autonomously because the plaintext password is unknown and credentials/DB records must not be altered. Automated Superadmin login verification in `tests/auth-rbac-session.test.ts` used an in-memory stub; live unauthenticated HTTP probes and real MongoDB `Admin` schema compatibility checks passed.

---

## 2. Overall Security Assessment

| Area | Status | Notes |
|---|---|---|
| Phase 1 Controls (`/emails` middleware, CSRF, DB-before-rate-limit, namespacing, default `'admin'`) | **Verified** | All protections active and verified via tests & live HTTP |
| Centralized RBAC (`requireAdmin`, `requireRole`, `requireSuperAdmin`) | **Verified** | Authoritative DB role checks, `401`/`403` separation |
| JWT & `tokenVersion` / `passwordChangedAt` Enforcement | **Verified** | Legacy tokens without `tokenVersion`, mismatched versions, and pre-change `iat` rejected |
| Session Invalidation (`pre('save')` + atomic `auth.ts` helpers) | **Verified** | `findByIdAndUpdate` helpers increment `tokenVersion`; schema-level query-hook gap noted (MEDIUM) |
| Middleware & Frontend Protection | **Verified** | `/emails` & `/settings` restricted in UI (`DashboardLayout`) + APIs (`403`); `/enquiries/[id]` SSR gated |
| Real Credentialed Superadmin Login | **Partially Verified (Manual step required)** | Read-only DB shape compatible; plaintext password not tested directly |

---

## 3. Phase 1 Verification

Verified directly against source code, `tests/auth-rbac-session.test.ts`, and live `http://localhost:3000`:
- **`/emails` protection (`src/middleware.ts`):** `PROTECTED_PREFIXES` contains `'/emails'` and `config.matcher` includes `'/emails/:path*'`. Live `GET http://localhost:3000/emails` returned `307` -> `/login?redirect=%2Femails`.
- **CSRF / Origin validation (`src/lib/csrf.ts`):** `verifyAdminCsrf()` enforces `Sec-Fetch-Site !== 'cross-site'`, valid `Origin` (or `Referer` fallback) against admin backend origins, excludes `FRONTEND_URL`, rejects `Origin: null`, and rejects missing `Origin` + `Referer` (`403`). Live `POST http://localhost:3000/api/admin/logout` with `Origin: https://evil.example` returned `403`.
- **Login rate-limit DB ordering & namespacing (`src/app/api/admin/login/route.ts`, `src/app/api/admin/register/route.ts`, `src/lib/rateLimit.ts`):** `connectToDatabase()` executes before `checkRateLimit()`; keys are isolated via `admin_login_ip:<ip>` and `admin_register_ip:<ip>`.
- **Registration & `Admin` schema (`src/app/api/admin/register/route.ts`, `src/models/Admin.ts`):** `role` defaults to `'admin'`; `register` hardcodes `role: 'super_admin'` only when `ADMIN_REGISTRATION_ENABLED === 'true'` and zero `super_admin` documents exist, backed by MongoDB partial unique index `{ role: 1 }` (`partialFilterExpression: { role: 'super_admin' }`).
- **Local vs. Production rate limiting (`src/lib/rateLimit.ts`):** `isLocalLoginRateLimitDisabled()` returns `true` only when `NODE_ENV === 'development' && !VERCEL && !VERCEL_ENV && DISABLE_LOCAL_LOGIN_RATE_LIMIT === 'true'`; production (`NODE_ENV=production`) locks out after 5 failed attempts (`429`).

---

## 4. Phase 2 RBAC Verification

- **`requireAdmin()` (`src/lib/auth.ts`):** Calls `getCurrentAdmin()`; verifies DB `isActive`, `ADMIN_ROLES.includes(admin.role)`, `tokenVersion`, and `passwordChangedAt`. Throws `AuthError(401)` on failure.
- **`requireRole(allowedRoles)` & `requireSuperAdmin()` (`src/lib/auth.ts`):** Calls `requireAdmin()` (`401` if unauthenticated) and checks `allowedRoles.includes(admin.role)` using the MongoDB document's `role`, throwing `AuthError(403)` when unauthorized.
- **Role escalation & spoofing:**
  - Forged `role: 'super_admin'` inside a valid-signature JWT for an `admin` DB user is ignored by `getCurrentAdmin()`; API calls to `requireSuperAdmin()` routes return `403`.
  - `changeAdminRoleWithInvalidation()` rejects promoting any user to `'super_admin'` or modifying an existing `'super_admin'` (`AuthError(403)`).
  - No endpoint accepts `role` from request bodies (`login` ignores extra fields via `loginSchema`; `register` hardcodes `'super_admin'` and blocks once one exists; no user-creation endpoints exist).

---

## 5. JWT Verification (`src/lib/auth.ts`, `src/middleware.ts`)

- **Algorithm & secret:** `HS256` enforced in both `signSessionToken()` and `verifySessionToken()` (`algorithms: ['HS256']`), reading `process.env.JWT_SECRET` (rejects missing or `'REPLACE_WITH'` placeholder).
- **Duration:** `SESSION_DURATION = 604800` seconds (7 days); `exp` verified by `jose.jwtVerify`.
- **Structural claims (`verifySessionToken` & `middleware`):** Requires valid `ObjectId` string `adminId` and non-negative integer `tokenVersion`. Missing, malformed, wrong-secret, expired, and legacy versionless JWTs all return `null` (`401` in APIs; `307` redirect in middleware).
- **Authoritative DB lookup (`createSession` & `getCurrentAdmin`):** `createSession` fetches `_id email name role isActive tokenVersion` from MongoDB before signing; `getCurrentAdmin` fetches `_id email name role isActive tokenVersion passwordChangedAt lastLoginAt createdAt` on every request.

---

## 6. Session Security Verification

Verified across all Mongoose update methods found in `src/`:
- **`src/app/api/admin/login/route.ts`:** `admin.save()` updates only `lastLoginAt`; `tokenVersion` is preserved.
- **`src/app/api/admin/register/route.ts`:** `superAdmin.save()` creates initial `super_admin` (`isNew === true`, `tokenVersion: 0`).
- **`src/lib/auth.ts` (`findByIdAndUpdate` helpers):**
  - `invalidateAdminSessions()`: `$inc: { tokenVersion: 1 }`
  - `deactivateAdminAccount()`: `$set: { isActive: false }, $inc: { tokenVersion: 1 }`
  - `reactivateAdminAccount()`: `$set: { isActive: true }, $inc: { tokenVersion: 1 }`
  - `updateAdminPasswordWithInvalidation()`: `$set: { passwordHash, passwordChangedAt: new Date() }, $inc: { tokenVersion: 1 }`
  - `changeAdminRoleWithInvalidation()`: `$set: { role: newRole }, $inc: { tokenVersion: 1 }`
- **`src/models/Admin.ts` (`pre('save')`):** Automatically stamps `passwordChangedAt` on `passwordHash` change and increments `tokenVersion` when `passwordHash`, `role`, or `isActive` is modified via `.save()`.
- **Gap noted (MEDIUM):** No `pre('findOneAndUpdate' / 'updateOne' / 'updateMany')` Mongoose query middleware exists on `AdminSchema`; future code calling raw query updates directly instead of `auth.ts` helpers could bypass `tokenVersion` increment. (No such raw `Admin` updates exist in the current codebase.)

---

## 7. Password-Change Invalidation Verification

- `updateAdminPasswordWithInvalidation()` sets `passwordChangedAt = new Date()` and increments `tokenVersion` by `1`.
- `getCurrentAdmin()` rejects any JWT where `session.tokenVersion !== dbTokenVersion` **and** rejects any JWT where `typeof session.iat !== 'number' || session.iat < Math.floor(passwordChangedAt / 1000)`.
- Note: No user-facing password-change or password-reset API endpoint exists yet (planned for Phases 3–4).

---

## 8. Account-Deactivation & Reactivation Verification

- `deactivateAdminAccount()` sets `isActive: false` and increments `tokenVersion`.
- `login/route.ts` rejects `!admin.isActive` with `401`.
- `getCurrentAdmin()` rejects `!admin.isActive` with `null` (`401`).
- `reactivateAdminAccount()` sets `isActive: true` and increments `tokenVersion`, so pre-deactivation JWTs remain rejected (`401`), requiring fresh login.

---

## 9. Middleware and Frontend Verification

- **`src/middleware.ts`:** Protects `/dashboard`, `/enquiries`, `/newsletter`, `/emails`, `/settings` (`307` -> `/login?redirect=...`) and redirects authenticated sessions away from `/login` and `/setup` to `/dashboard`.
- **Edge limitation & compensation:** Next.js Edge middleware cannot query MongoDB (`isActive`, `tokenVersion`, `role`). This is compensated by:
  1. `GET /api/admin/me` verifying MongoDB and deleting `sofisam_admin_session` on `401` (preventing `/login` <-> `/dashboard` redirect loops).
  2. `DashboardLayout` (`src/components/layout/DashboardLayout.tsx`) polling `/api/admin/me` on mount + `focus`/`visibilitychange`, redirecting on `401`, and rendering an Access Denied (`403`) screen without mounting restricted children on `requiredRole="super_admin"` pages (`/emails`, `/settings`).
  3. `Sidebar.tsx` and `Header.tsx` hiding restricted navigation (`Email Delivery`, `Settings`, `Security Settings`) from `admin` users using backend-verified `admin.role`.
  4. Server Component `src/app/(dashboard)/enquiries/[id]/page.tsx` calling `await getCurrentAdmin()` before querying `Enquiry.findOne`.

---

## 10. Complete API Endpoint Inventory

| Method | Endpoint | Auth Required | Required Role | CSRF | Guard Implementation | Verification Result |
|---|---|---|---|---|---|---|
| `POST` | `/api/admin/login` | Credentials | `admin` / `super_admin` | Yes | `verifyAdminCsrf`, `checkRateLimit`, `bcrypt.compare`, `createSession` | Verified (local bypass active in dev only) |
| `POST` | `/api/admin/logout` | Cookie clear | Any | Yes | `verifyAdminCsrf`, `deleteSession` | Verified (`403` on cross-origin) |
| `GET` | `/api/admin/me` | Yes | `admin` / `super_admin` | N/A | `getCurrentAdmin()` (`401` + cookie delete) | Verified (`401` unauth, `200` auth) |
| `GET` | `/api/admin/setup-status` | No | Public | N/A | Env + `Admin.exists({ role: 'super_admin' })` | Verified (`200` live) |
| `POST` | `/api/admin/register` | Env + 0 superadmins | Bootstrap only | Yes | `verifyAdminCsrf`, `ADMIN_REGISTRATION_ENABLED`, partial unique index | Verified (`403` when superadmin exists) |
| `GET` | `/api/admin/dashboard/stats` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401`/`200`) |
| `GET` | `/api/admin/dashboard/analytics` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401`/`200`) |
| `GET` | `/api/admin/dashboard/recent` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401`/`200`) |
| `GET` | `/api/admin/enquiries` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401`/`200`) |
| `GET` | `/api/admin/enquiries/[id]` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401` unauth) |
| `PATCH, DELETE` | `/api/admin/enquiries/[id]` | Yes | `admin` / `super_admin` | Yes | `verifyAdminCsrf` + `requireAdmin()` | Verified (`403` CSRF) |
| `GET` | `/api/admin/newsletter` | Yes | `admin` / `super_admin` | N/A | `requireAdmin()` | Verified (`401`/`200`) |
| `PATCH, DELETE` | `/api/admin/newsletter/[id]` | Yes | `admin` / `super_admin` | Yes | `verifyAdminCsrf` + `requireAdmin()` | Verified (`403` CSRF) |
| `GET` | `/api/admin/emails` & `/api/admin/email-logs` | Yes | `super_admin` | N/A | `requireSuperAdmin()` | Verified (`401` unauth, `403` admin, `200` super) |
| `GET` | `/api/admin/emails/[id]` & `/api/admin/email-logs/[id]` | Yes | `super_admin` | N/A | `requireSuperAdmin()` | Verified (`401` unauth; shares `requireSuperAdmin`) |
| `GET` | `/api/admin/emails/stats` & `/api/admin/email-logs/stats` | Yes | `super_admin` | N/A | `requireSuperAdmin()` | Verified (`401` unauth, `403` admin, `200` super) |
| `GET` | `/api/admin/emails/health` | Yes | `super_admin` | N/A | `requireSuperAdmin()` | Verified (`401` unauth, `403` admin, `200` super) |
| `POST` | `/api/admin/emails/reconcile` | Yes | `super_admin` | Yes | `verifyAdminCsrf` + `requireSuperAdmin()` | Verified (`403` CSRF, `403` admin) |
| `GET, POST` | `/api/admin/emails/test-contact` | Yes | `super_admin` | Yes (`POST`) | `verifyAdminCsrf` (`POST`) + `requireSuperAdmin()` | Verified (`403` CSRF, `403` admin, `200` GET super) |
| `POST, OPTIONS` | `/api/public/enquiries/contact`, `/api/contact` | No | Public | No (CORS + `_hp`) | `getCorsHeaders`, `checkRateLimit` | Inspected |
| `POST, OPTIONS` | `/api/public/enquiries/private`, `/api/enquiries` | No | Public | No (CORS + `_hp`) | `getCorsHeaders`, `checkRateLimit` | Inspected |
| `POST, OPTIONS` | `/api/public/newsletter`, `/api/newsletter` | No | Public | No (CORS + `_hp`) | `getCorsHeaders`, `checkRateLimit` | Inspected |
| `POST` | `/api/webhooks/resend` | Svix Sig | Resend Webhook | N/A | `Webhook.verify()` (`RESEND_WEBHOOK_SECRET`) | Inspected |
| `GET` | `/api/health/database` | No | Public | N/A | MongoDB ping | Verified (`200` live) |

---

## 11–12. Authentication & Authorization Test Results

- **`npx tsc --noEmit`:** **PASSED** (exit code `0`).
- **`npm run lint`:** **PASSED** (exit code `0`).
- **`npm test` (`tests/auth-rbac-session.test.ts`):** **PASSED** (exit code `0`):
  - 12/12 authentication cases passed.
  - Authorization & privilege-escalation tests passed (`401` unauthenticated, `403` `admin` on `emails*`/`email-logs*`/`requireSuperAdmin`, forged `super_admin` JWT claim rejected with `403`, role-promotion & `super_admin`-modification rejected with `403`).
  - Session lifecycle invalidation tests passed (`invalidateAdminSessions`, `changeAdminRoleWithInvalidation`, `deactivateAdminAccount`, `reactivateAdminAccount`).
  - Phase 1 regression tests passed.
- **`npm run build`:** **PASSED** (exit code `0`, 17 pages + all API routes built cleanly).
- **Independent edge-case & live HTTP probes:**
  - DB failure (`MONGODB_URI=''`): `getCurrentAdmin()` returned `null`; `requireAdmin()` threw `AuthError(401)`.
  - Invalid DB role (`'bogus_role'`): `getCurrentAdmin()` returned `null`.
  - Unauthenticated `emails/[id]`, `email-logs/[id]`, `email-logs/stats`, `enquiries/[id]`: all returned `401`.
  - Live HTTP `localhost:3000`: `/emails`, `/settings`, `/dashboard`, `/enquiries/123` returned `307` -> `/login?redirect=...`; `/api/admin/me`, `/api/admin/emails`, `/api/admin/emails/health`, `/api/admin/email-logs` returned `401`; cross-origin `POST /api/admin/logout` returned `403`.

---

## 13. Test Coverage Limitations

1. **Real Superadmin credentialed login not executed:** The existing `super_admin` password is unknown and safeguarded; Case 1 in `tests/auth-rbac-session.test.ts` stubs `Admin.findOne` / `Admin.findById` in memory rather than authenticating with the real Superadmin password.
2. **Cookie-jar mock in CLI tests:** `tests/auth-rbac-session.test.ts` patches `next/headers` `cookies()` in memory because Next.js `cookies()` throws outside a live HTTP request context.
3. **Middleware & UI not tested via headless browser (Playwright):** `middleware` was invoked directly via `NextRequest` and live unauthenticated `fetch`; React component role rendering (`DashboardLayout`, `Sidebar`, `SettingsPage`, `EmailsPage`) was verified by code inspection and build compilation, not automated DOM/browser tests.
4. **MongoDB `super_admin` document fields:** Read-only DB inspection showed `[{"role":"super_admin","isActive":true}]` (no `tokenVersion` or `passwordChangedAt` stored yet until next `.save()` or `$inc`; runtime safely defaults missing `tokenVersion` to `0`).

---

## 14–16. Identified Vulnerabilities, Missing Controls & Severity Classification

| Severity | Finding | Affected File & Symbol | Explanation & Reproduction | Recommended Correction |
|---|---|---|---|---|
| **MEDIUM** | No Mongoose query-level hook (`findOneAndUpdate` / `updateOne` / `updateMany`) enforcing `tokenVersion` | `src/models/Admin.ts` (`AdminSchema`) | `pre('save')` does not fire on query updates. If future Phase 3/4 code calls `Admin.findByIdAndUpdate(id, { passwordHash })` directly instead of `auth.ts` helpers, `tokenVersion` would not increment. | Add `AdminSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], ...)` to auto-increment `tokenVersion` (and set `passwordChangedAt`) whenever `passwordHash`, `role`, or `isActive` is in `$set`/update payload, and restrict updates through `auth.ts` helpers. |
| **MEDIUM** | Public form endpoints call `checkRateLimit()` before `connectToDatabase()` | `src/app/api/public/enquiries/contact/route.ts`, `private/route.ts`, `newsletter/route.ts` (`POST`) | Same cold-start pattern fixed for admin login/register in Phase 1 still exists on public submission endpoints. | Call `await connectToDatabase()` before `checkRateLimit()` on public form routes (and align comments with `MAX_ATTEMPTS = 5` / 15 min). |
| **MEDIUM** | Trusting client-supplied `x-forwarded-for` directly | `src/lib/rateLimit.ts` (`getClientIp`) | Safe behind Vercel's edge proxy (which normalizes `x-forwarded-for`), but spoofable if ever deployed behind a non-stripping proxy or direct Node server. | Prefer platform-verified IP headers (`request.ip` / `x-real-ip` from trusted proxy) or document reverse-proxy stripping requirement. |
| **LOW** | `POST /api/admin/logout` does not revoke `tokenVersion` server-side | `src/app/api/admin/logout/route.ts` (`POST`) | `deleteSession()` clears the browser cookie, so a previously exfiltrated JWT cookie remains valid until 7-day `exp` unless `invalidateAdminSessions()` is called. | Optionally call `invalidateAdminSessions(admin._id)` on logout (note: invalidates all concurrent devices for that account) or introduce per-session IDs in a later phase. |
| **LOW** | `GET /api/admin/me` deletes session cookie on transient DB errors | `src/app/api/admin/me/route.ts` (`GET`) | If MongoDB has a momentary outage, `getCurrentAdmin()` returns `null` (fail-closed) and `me/route.ts` deletes the cookie and returns `401` instead of `503`. | Distinguish DB connectivity failure (`503` without deleting cookie) from invalid/revoked session (`401` + delete cookie). |
| **LOW** | Minor timing side-channel on missing vs. existing email in login | `src/app/api/admin/login/route.ts` (`POST`) | Skips `bcrypt.compare` when `!admin`, creating a measurable response-time difference between nonexistent and existing emails. | Run a dummy `bcrypt.compare(password, DUMMY_BCRYPT_HASH)` when `!admin` to equalize timing. |
| **LOW** | `GET /api/health/database` exposes error diagnostics publicly | `src/app/api/health/database/route.ts` (`GET`) | Returns `classified.diagnostic` publicly on DB failure (credentials masked, but discloses Atlas/network error text). | Restrict detailed diagnostics to `super_admin` or server logs only; return generic status publicly. |
| **INFORMATIONAL** | Missing multi-user management, password-change/reset, and invitation workflows | N/A | Expected and intentionally deferred to Phases 3–4 per Phase 2 scope. | Implement in Phases 3–4 on top of Phase 2 RBAC and invalidation helpers. |
| **INFORMATIONAL** | Local dev `.env.local` has `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` and `ADMIN_REGISTRATION_ENABLED=true` | `.env.local` | Safe locally (`isLocalLoginRateLimitDisabled()` is hard-blocked in production; `register` blocked by existing `super_admin`), but should be reverted/set to `false` once local login testing is finished. | Set `DISABLE_LOCAL_LOGIN_RATE_LIMIT=false` (or remove) and `ADMIN_REGISTRATION_ENABLED=false` in `.env.local` when ready. |

---

## 17. Required Fixes Before Production / Phase 3

- **Blocking Phase 2 approval?** **None** (0 CRITICAL, 0 HIGH issues).
- **Recommended before or at start of Phase 3:**
  1. Add `pre(['findOneAndUpdate', 'updateOne', 'updateMany'])` safeguard to `AdminSchema` (`src/models/Admin.ts`) before introducing user-management update endpoints.
  2. Revert temporary `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local` when local debugging is finished.
  3. Fix `connectToDatabase()` ordering on `src/app/api/public/*` routes.

---

## 18. Production-Readiness Assessment

- **Phase 2 RBAC & Session Security:** **Ready for local approval.** Centralized `requireAdmin` / `requireRole` / `requireSuperAdmin`, `tokenVersion` + `passwordChangedAt` verification, atomic invalidation helpers, middleware `/emails` protection, CSRF validation, and build/lint/typecheck/tests all pass.
- **Overall Multi-User Readiness:** Not yet deployable as a multi-user system until Phases 3–4 add Superadmin user-management APIs, password-reset/invitation workflows, and the recommended `AdminSchema` query-update hook.

---

## 19. Manual Verification Instructions (Real Superadmin Login)

Because this audit could not test the existing Superadmin's plaintext password without altering credentials:
1. Ensure the local server is running (`npm run dev` in `sofisam-backend`).
2. Open an incognito window and navigate to `http://localhost:3000/emails` -> verify immediate redirect to `http://localhost:3000/login?redirect=%2Femails`.
3. Sign in at `http://localhost:3000/login` using the real Superadmin email and password -> verify HTTP `200`, redirect to `/dashboard`, and presence of HTTP-only cookie `sofisam_admin_session`.
4. Confirm `/emails` and `/settings` load cleanly and display your real Superadmin email and `Super Administrator (super_admin)` role.
5. Click **Sign Out** -> verify redirect to `/login` and that `GET http://localhost:3000/api/admin/me` returns `401`.
