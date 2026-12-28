# SOFISAM Backend — Phase 1 Implementation Report

**Phase:** Phase 1 — Authentication Security & Correctness Hardening  
**Date:** 2026-12-28  
**Reference:** `SOFISAM_AUTHENTICATION_AUDIT_REPORT.md`  
**Status:** Completed (awaiting approval before Phase 2)

---

## 1. Files Changed

| File | Change Type | Purpose |
|---|---|---|
| `src/middleware.ts` | Modified | Added `/emails` to `PROTECTED_PREFIXES` and `/emails/:path*` to `config.matcher` |
| `src/lib/csrf.ts` | Created | Implemented `getAllowedAdminOrigins` and `verifyAdminCsrf` (`Origin`, `Referer`, `Sec-Fetch-Site` validation) |
| `src/lib/rateLimit.ts` | Modified | Added `RATE_LIMIT_SCOPES`, `getClientIp`, and `getRateLimitKey` for isolated rate-limit key namespacing; preserved `isLocalLoginRateLimitDisabled` |
| `src/models/Admin.ts` | Modified | Changed `role` default from `'super_admin'` to `'admin'`; added `tokenVersion` (default `0`) and `passwordChangedAt` (default `null`) |
| `src/app/api/admin/login/route.ts` | Modified | Added `verifyAdminCsrf`, moved `connectToDatabase()` before `checkRateLimit()`, switched to `admin_login_ip:` key namespace, preserved temporary local bypass |
| `src/app/api/admin/register/route.ts` | Modified | Added `verifyAdminCsrf`, moved `connectToDatabase()` before `checkRateLimit()`, switched to `admin_register_ip:` key namespace, verified first-account-only `super_admin` lock |
| `src/app/api/admin/logout/route.ts` | Modified | Added `verifyAdminCsrf` on `POST` |
| `src/app/api/admin/emails/reconcile/route.ts` | Modified | Added `verifyAdminCsrf` on `POST` |
| `src/app/api/admin/emails/test-contact/route.ts` | Modified | Added `verifyAdminCsrf` on `POST` |
| `src/app/api/admin/enquiries/[id]/route.ts` | Modified | Added `verifyAdminCsrf` on `PATCH` and `DELETE` |
| `src/app/api/admin/newsletter/[id]/route.ts` | Modified | Added `verifyAdminCsrf` on `PATCH` and `DELETE` |

---

## 2. Issues Fixed

1. **Unprotected `/emails` page route in middleware (`src/middleware.ts`):**
   - Previously, `PROTECTED_PREFIXES` and `config.matcher` covered `/dashboard`, `/enquiries`, `/newsletter`, and `/settings`, leaving `/emails` unprotected at the middleware layer.
   - Added `/emails` to `PROTECTED_PREFIXES` and `/emails/:path*` to `config.matcher` so unauthenticated requests redirect to `/login?redirect=%2Femails`.
2. **Cold-start rate-limit DB ordering bug (`src/app/api/admin/login/route.ts`, `src/app/api/admin/register/route.ts`):**
   - Previously, `checkRateLimit()` ran before `connectToDatabase()`, causing cold serverless instances (`mongoose.connection.readyState !== 1`) to consult an empty in-memory `Map` instead of persistent MongoDB `LoginAttempt` records.
   - Moved `connectToDatabase()` ahead of `checkRateLimit()` in both `login/route.ts` and `register/route.ts` (in `register/route.ts`, `ADMIN_REGISTRATION_ENABLED !== 'true'` still fails fast with `403` before DB connection).
3. **Unnamespaced / colliding rate-limit keys (`src/lib/rateLimit.ts`, `login/route.ts`, `register/route.ts`):**
   - Previously, `login` and `register` both tracked raw `clientIp`, sharing the same `LoginAttempt` document.
   - Added `RATE_LIMIT_SCOPES` and `getRateLimitKey()` (`admin_login_ip:<ip>` for login, `admin_register_ip:<ip>` for registration), cleanly separated from `public_cnt_`, `public_enq_`, and `public_news_`.
4. **Missing CSRF / Origin validation on state-changing admin routes (`src/lib/csrf.ts` + all admin `POST`/`PATCH`/`DELETE` routes):**
   - Added `verifyAdminCsrf(request)` across all 7 state-changing admin API route files (9 handlers total).
   - Validates `Sec-Fetch-Site` (blocks `'cross-site'`), `Origin` (blocks `'null'`, malformed, or untrusted origins), and `Referer` fallback against trusted admin origins (`host`, `request.nextUrl.origin`, `NEXT_PUBLIC_APP_URL`, `VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL`), deliberately excluding `FRONTEND_URL` (the public website). Rejects missing `Origin` + `Referer` with `403`.
5. **Unsafe `Admin` schema default & missing invalidation fields (`src/models/Admin.ts`):**
   - Changed `AdminSchema.role` default from `'super_admin'` to `'admin'`.
   - Added `tokenVersion: { type: Number, default: 0, required: true }` and `passwordChangedAt: { type: Date, default: null }` (verified existing `admins` and `loginattempts` MongoDB indexes first; existing partial unique index on `{ role: 1 }` for `role: 'super_admin'` remains intact).
6. **Superadmin registration & local bypass preservation:**
   - Verified `POST /api/admin/register` explicitly sets `role: 'super_admin'`, checks `ADMIN_REGISTRATION_ENABLED === 'true'`, checks `Admin.findOne({ role: 'super_admin' })`, and catches `E11000` so only the first account can ever be `super_admin`.
   - Preserved `isLocalLoginRateLimitDisabled()` in `src/lib/rateLimit.ts` and `skipRateLimit` in `src/app/api/admin/login/route.ts` (active only in local `development` without Vercel env vars; production lockout remains enforced).

---

## 3. Security Improvements

- Unauthenticated users can no longer load the `/emails` page shell.
- Cross-site browser requests (including from the public `FRONTEND_URL` site, `Origin: null` sandboxed frames, or missing `Origin`/`Referer`) cannot execute state-changing admin actions (`login`, `logout`, `register`, enquiry/newsletter updates or deletions, email reconciliation, or test email dispatch).
- Cold-start serverless invocations can no longer bypass MongoDB-persisted login lockout records.
- Failed registration attempts and failed login attempts are tracked in separate rate-limit namespaces.
- Future `Admin` documents created without an explicit `role` default safely to `'admin'` instead of `'super_admin'`.
- `Admin` schema now carries `tokenVersion` and `passwordChangedAt` fields required for Phase 2 session invalidation.

---

## 4. Tests Executed and Results

1. **Automated Phase 1 Verification Suite (`verify-phase1.ts` via `npx tsx --tsconfig tsconfig.json`):**
   - **Middleware tests:** Verified `config.matcher` includes `/emails/:path*`; unauthenticated `/emails`, `/emails/123`, `/dashboard` redirect (`307`) to `/login?redirect=...`; authenticated JWT session passes `/emails` (`200`) and redirects `/login` to `/dashboard` (`307`). **Result: PASSED.**
   - **CSRF tests:** Verified same-origin `Origin` and `Referer` pass; verified `403` for cross-site `Origin`, `FRONTEND_URL` (`https://sofisam-seven.vercel.app`), `Origin: null`, `Sec-Fetch-Site: cross-site`, and missing `Origin` + `Referer`; verified all 9 state-changing admin handlers (`login`, `logout`, `register`, `emails/reconcile`, `emails/test-contact`, `enquiries/[id]` `PATCH`/`DELETE`, `newsletter/[id]` `PATCH`/`DELETE`) return `403` on cross-origin requests. **Result: PASSED.**
   - **Admin model tests:** Verified `new Admin(...)` defaults (`role === 'admin'`, `tokenVersion === 0`, `passwordChangedAt === null`, `isActive === true`) and verified `AdminSchema.indexes()` retains the partial unique `super_admin` index. **Result: PASSED.**
   - **Rate-limit & auth ordering tests:** Verified `admin_login_ip:` vs `admin_register_ip:` key isolation; seeded synthetic IP `198.51.100.88` in MongoDB `loginattempts`, disconnected Mongoose (`readyState === 0`), and verified `POST /api/admin/login` in `NODE_ENV=production` reconnects to MongoDB before `checkRateLimit` and returns `429`; verified local bypass remains active in `NODE_ENV=development` with `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` (`401`); verified `POST /api/admin/register` rejects (`403`). Synthetic test `LoginAttempt` records were cleaned up afterward. **Result: PASSED.**
2. **TypeScript Check (`npx tsc --noEmit`):** Exited with code `0` (no errors).
3. **ESLint (`npm run lint`):** Exited with code `0` (no errors or warnings).
4. **Production Build (`npm run build`):** Exited with code `0` (compiled and generated all static/dynamic routes cleanly).

---

## 5. Remaining Issues (Scheduled for Phases 2–4)

- **RBAC not yet enforced in `requireAdmin()` (`src/lib/auth.ts`):** `admin` and `super_admin` still have identical API permissions until Phase 2 adds `requireSuperAdmin()` / `requireRole()`.
- **`tokenVersion` / `passwordChangedAt` not yet enforced in JWT verification (`src/lib/auth.ts`):** Schema fields are in place, but `signSessionToken()` and `getCurrentAdmin()` do not yet validate `tokenVersion` against MongoDB (Phase 2).
- **Middleware remains stateless (`src/middleware.ts`):** Does not query MongoDB for `isActive` or `tokenVersion` (protected API calls still fail with `401` via `requireAdmin()`).
- **No multi-user management or password-reset/invite endpoints yet:** Deferred to Phases 3–4.
- **Temporary local login rate-limit bypass (`DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local`):** Intentionally preserved for Phase 1; revert when local login debugging is no longer needed.
- **Public route ordering & rate-limit comments:** `src/app/api/public/*` still calls `checkRateLimit` prior to `connectToDatabase()` and documents 10/min vs `MAX_ATTEMPTS = 5` / 15 min in `rateLimit.ts`.
- **Hardcoded single-admin UI copy:** `src/app/(dashboard)/settings/page.tsx` and `src/components/layout/Sidebar.tsx` still show single-admin text (Phase 4).

---

## 6. Environment & Database Migration Steps

- **Environment variables:** No new environment variables are required for Phase 1. Keep `ADMIN_REGISTRATION_ENABLED=false` in production (and after initial local Superadmin setup) and keep `DISABLE_LOCAL_LOGIN_RATE_LIMIT` unset/`false` in production.
- **Database migrations:** **None required.** Existing MongoDB `admins` and `loginattempts` indexes were inspected and remain compatible. Existing `Admin` documents in MongoDB will automatically hydrate `tokenVersion: 0` and `passwordChangedAt: null` via Mongoose defaults when read, and persist those defaults on next save (e.g., `lastLoginAt` update at login). Existing raw-IP `LoginAttempt` records expire automatically via the 15-minute `expiresAt` TTL index.
