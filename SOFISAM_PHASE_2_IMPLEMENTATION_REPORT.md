# SOFISAM Backend — Phase 2 Implementation Report

**Phase:** Phase 2 — Role-Based Access Control (RBAC) and Session Security  
**Date:** 2026-12-28  
**Project:** SOFISAM Backend (`sofisam-backend`)  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Status:** Completed (local only; awaiting explicit approval before Phase 3)

---

## 1. Executive Summary

Phase 2 implements centralized Role-Based Access Control (`super_admin` and `admin`), authoritative MongoDB-backed session verification, JWT `tokenVersion` and `passwordChangedAt` invalidation enforcement, automatic session invalidation hooks/helpers, role-aware dashboard navigation and access-denied handling, and a full automated security test suite (`npm test`).

All Phase 1 protections (`/emails` middleware protection, CSRF/Origin validation, cold-start DB connection before rate-limit checking, isolated rate-limit namespaces, `Admin` default `'admin'` role, first-Superadmin registration lock, and the local-only rate-limit override) remain intact and verified.

---

## 2. Existing Architecture

- **Framework:** Next.js 16.4.6 (App Router + Turbopack) with React 19 and TypeScript 5.
- **Database:** MongoDB Atlas (`sofisam_admin`) via Mongoose 9 (`src/lib/mongodb.ts`).
- **Authentication:** `bcryptjs` (cost 12 on registration) and `HS256` JWTs signed via `jose` (`src/lib/auth.ts`), stored in HTTP-only cookie `sofisam_admin_session` (`7 days` TTL, `sameSite: 'lax'`, `secure` in production).
- **Rate Limiting & CSRF:** Persistent MongoDB `LoginAttempt` model (`src/lib/rateLimit.ts`) with namespaced IP keys (`admin_login_ip:`, `admin_register_ip:`) and Origin/Referer/`Sec-Fetch-Site` validation (`src/lib/csrf.ts`).

---

## 3. Security Gaps Identified Before Phase 2

1. **No RBAC enforcement:** `requireAdmin()` previously checked only `admin.isActive` and never checked `admin.role`, meaning any `admin` user would have had full `super_admin` permissions across `/api/admin/emails*` and `/settings`.
2. **Unused `tokenVersion` and `passwordChangedAt` fields:** Added in Phase 1 to `AdminSchema`, but not yet embedded in JWTs or validated on incoming requests.
3. **Uniform `401`-only error handling:** Admin API route catch blocks only checked `error.message === 'UNAUTHORIZED'` and did not return `403 Forbidden` for authenticated-but-unauthorized access.
4. **Unprotected Server Component data fetch:** `src/app/(dashboard)/enquiries/[id]/page.tsx` (`EnquiryContent`) queried `Enquiry.findOne()` directly without verifying MongoDB session validity (`getCurrentAdmin()`).
5. **Stale cookie redirect-loop risk:** If an active JWT cookie was invalidated in MongoDB (`isActive: false` or `tokenVersion` bump), `/api/admin/me` returned `401` without deleting `sofisam_admin_session`, risking redirect loops with `src/middleware.ts`.
6. **Hardcoded single-admin UI:** `Sidebar.tsx`, `Header.tsx`, and `settings/page.tsx` displayed hardcoded single-admin text and did not adapt navigation/views to role permissions.

---

## 4. RBAC Implementation

Two authoritative roles are enforced server-side from MongoDB (`Admin.role`):
- **`super_admin`:** Full access to all CRM modules (`/dashboard`, `/enquiries`, `/newsletter`), Email Delivery & Template Management (`/emails`, `/api/admin/emails*`, `/api/admin/email-logs*`), and System Configuration (`/settings`), plus the security foundation for future admin management. Single-Superadmin constraint remains enforced via `AdminSchema` partial unique index and `register/route.ts`.
- **`admin`:** Permitted to log in, check `/api/admin/me`, and operate CRM modules (`/dashboard`, `/enquiries`, `/enquiries/[id]`, `/newsletter` and their corresponding `/api/admin/dashboard/*`, `/api/admin/enquiries*`, `/api/admin/newsletter*` endpoints). Blocked with HTTP `403 Forbidden` on `/api/admin/emails*`, `/api/admin/email-logs*`, `requireSuperAdmin()`, and role-escalation attempts; blocked in the UI on `/emails` and `/settings`.

---

## 5. Authorization Utilities (`src/lib/auth.ts`)

- `AuthError`: Typed error carrying `status: 401 | 403`.
- `getPermissionsForRole(role)`: Computes safe server-side `AdminPermissions` boolean flags from the MongoDB role.
- `requireAdmin()`: Calls `getCurrentAdmin()`. Throws `AuthError(401)` if unauthenticated, expired, missing/inactive in DB, `tokenVersion` mismatched, or issued prior to `passwordChangedAt`.
- `requireRole(allowedRoles)`: Calls `requireAdmin()` (`401` if unauthenticated) and verifies `allowedRoles.includes(admin.role)` (`403` otherwise).
- `requireSuperAdmin()`: Delegates to `requireRole(['super_admin'])`.
- `toAuthErrorResponse(error)`: Shared response mapper converting `AuthError` (`401`/`403`) or legacy `'UNAUTHORIZED'`/`'FORBIDDEN'` errors into clean JSON responses without leaking stack traces or secrets.

---

## 6. Final Permissions Matrix

| Endpoint / Page | Unauthenticated | `admin` | `super_admin` | Guard |
|---|---|---|---|---|
| `POST /api/admin/login` | Allowed (credentials + rate limit + CSRF) | Allowed | Allowed | `verifyAdminCsrf`, `checkRateLimit`, `bcrypt.compare`, `isActive` |
| `POST /api/admin/logout` | Allowed (CSRF) | Allowed | Allowed | `verifyAdminCsrf`, `deleteSession()` |
| `GET /api/admin/me` | `401` | `200` (safe profile + permissions) | `200` (safe profile + permissions) | `getCurrentAdmin()` |
| `GET /api/admin/setup-status`, `POST /api/admin/register` | Public (gated by env & 0 superadmins) | Blocked (`403`) once superadmin exists | Blocked (`403`) once superadmin exists | `ADMIN_REGISTRATION_ENABLED`, partial unique index |
| `GET /api/admin/dashboard/*` (`stats`, `analytics`, `recent`) | `401` | `200` | `200` | `requireAdmin()` |
| `GET /api/admin/enquiries`, `GET/PATCH/DELETE /api/admin/enquiries/[id]` | `401` | `200` | `200` | `requireAdmin()` (+ `verifyAdminCsrf` on mutations) |
| `GET /api/admin/newsletter`, `PATCH/DELETE /api/admin/newsletter/[id]` | `401` | `200` | `200` | `requireAdmin()` (+ `verifyAdminCsrf` on mutations) |
| `GET /api/admin/emails*`, `/api/admin/email-logs*` | `401` | **`403 Forbidden`** | `200` | `requireSuperAdmin()` |
| `POST /api/admin/emails/reconcile`, `POST /api/admin/emails/test-contact` | `401` | **`403 Forbidden`** | `200` (or `502` on provider error) | `verifyAdminCsrf` + `requireSuperAdmin()` |
| Pages `/dashboard`, `/enquiries`, `/enquiries/[id]`, `/newsletter` | Redirect `/login` | Allowed | Allowed | `middleware` + `DashboardLayout` (`/api/admin/me`) + SSR `getCurrentAdmin()` on `[id]` |
| Pages `/emails`, `/settings` | Redirect `/login` | **Access Denied (`403` UI)** | Allowed | `middleware` + `DashboardLayout requiredRole="super_admin"` |
| Additional Superadmin creation / role promotion | N/A | **`403 Forbidden`** | **`403 Forbidden`** | `changeAdminRoleWithInvalidation()`, partial unique index, no multi-user APIs |

---

## 7. JWT Changes (`src/lib/auth.ts`)

- Added `tokenVersion: number` to `SessionPayload`.
- Preserved `HS256` algorithm, `JWT_SECRET` signing, `SESSION_COOKIE_NAME = 'sofisam_admin_session'`, and `SESSION_DURATION = 7 * 24 * 60 * 60` seconds.
- `createSession()` connects to MongoDB, queries `_id email name role isActive tokenVersion`, refuses inactive/missing users (`AuthError(401)`), and embeds the authoritative `tokenVersion` into the signed JWT.

---

## 8. Token-Version Enforcement (`src/lib/auth.ts`)

On every `getCurrentAdmin()` / `requireAdmin()` / `requireRole()` / `requireSuperAdmin()` call:
1. `verifySessionToken()` verifies JWT signature (`HS256`), expiration (`exp`), valid ObjectId `adminId`, and non-negative integer `tokenVersion`. (Legacy JWTs lacking `tokenVersion` are rejected.)
2. Queries MongoDB (`Admin.findById(session.adminId).select('_id email name role isActive tokenVersion passwordChangedAt lastLoginAt createdAt').lean()`).
3. Verifies the document exists, `admin.isActive === true`, and `ADMIN_ROLES.includes(admin.role)`.
4. Verifies `session.tokenVersion === (admin.tokenVersion ?? 0)`.
5. Enforces `passwordChangedAt`: rejects if `typeof session.iat !== 'number' || session.iat < Math.floor(passwordChangedAt.getTime() / 1000)`.
6. Authorizes strictly using MongoDB's `admin.role` (never the JWT's `role` claim).

---

## 9. Session Invalidation (`src/lib/auth.ts`, `src/models/Admin.ts`)

- **Schema safeguard (`AdminSchema.pre('save')` in `src/models/Admin.ts`):** Automatically updates `passwordChangedAt` when `passwordHash` is modified on an existing document, and increments `tokenVersion` whenever `passwordHash`, `role`, or `isActive` changes on `.save()`.
- **Reusable atomic helpers (`src/lib/auth.ts`):**
  - `invalidateAdminSessions(adminId)` — `$inc: { tokenVersion: 1 }`
  - `updateAdminPasswordWithInvalidation(adminId, newPasswordHash)` — `$set: { passwordHash, passwordChangedAt: new Date() }, $inc: { tokenVersion: 1 }`
  - `deactivateAdminAccount(adminId)` — `$set: { isActive: false }, $inc: { tokenVersion: 1 }`
  - `reactivateAdminAccount(adminId)` — `$set: { isActive: true }, $inc: { tokenVersion: 1 }`
  - `changeAdminRoleWithInvalidation(adminId, newRole)` — blocks promoting to `'super_admin'` or modifying an existing `'super_admin'` (`AuthError(403)`), updates non-superadmin `role`, and `$inc: { tokenVersion: 1 }`.
- **Missing endpoint status:** No password-change or password-reset endpoint exists yet in the codebase; the reusable invalidation foundation (`updateAdminPasswordWithInvalidation` + `pre('save')`) is in place for Phases 3–4. No public password-reset workflow was added in Phase 2.

---

## 10. Account Deactivation & Reactivation Behaviour

- Deactivating an account (`deactivateAdminAccount`) immediately rejects existing sessions on all API routes (`401` via `getCurrentAdmin()`), blocks new logins (`401` in `login/route.ts`), and triggers cookie deletion + redirect to `/login` in `GET /api/admin/me` and `DashboardLayout`.
- Reactivating an account (`reactivateAdminAccount`) increments `tokenVersion`, ensuring pre-deactivation JWTs remain rejected (`401`) and requiring a fresh login.

---

## 11. Role-Change Invalidation

- `changeAdminRoleWithInvalidation()` atomically increments `tokenVersion` on role change so existing sessions are immediately rejected (`401`), and rejects any attempt to assign `'super_admin'` or alter the existing `'super_admin'` account (`403`).

---

## 12. Middleware & Frontend Changes

- **`src/middleware.ts`:** Preserved `/dashboard`, `/enquiries`, `/newsletter`, `/emails`, `/settings` protection and matcher; strengthened Edge JWT validation to also require valid `adminId` and non-negative integer `tokenVersion`.
- **`src/app/api/admin/me/route.ts`:** Deletes stale `sofisam_admin_session` cookie on `401` so expired/invalidated sessions never cause `/login` <-> `/dashboard` redirect loops; returns `permissions` derived from DB `role` and excludes all secrets/hashes.
- **`src/components/layout/DashboardLayout.tsx`:** Fetches `/api/admin/me` on mount and on `focus`/`visibilitychange`, handles `401` session expiration gracefully (redirects to `/login`), enforces `requiredRole` (`'super_admin'` on `/emails` and `/settings`), and displays a SOFISAM-styled **Access Denied** view without rendering restricted children when an `admin` visits a Superadmin-only page.
- **`src/components/layout/Sidebar.tsx` & `Header.tsx`:** Consumes authoritative backend session data (`admin`), hides `/emails` and `/settings` navigation items and the `Security Settings` dropdown link from `admin` users, and shows the real user name, email, and role badge.
- **`src/app/(dashboard)/enquiries/[id]/page.tsx`:** Enforces `await getCurrentAdmin()` on the server before querying `Enquiry.findOne`.
- **`src/app/(dashboard)/settings/page.tsx` & `emails/page.tsx`:** Restricted via `requiredRole="super_admin"`; `settings/page.tsx` displays live Superadmin email and role from `useAdminSession()`.

---

## 13. Complete Protected API Inventory

- **Session / Auth:**
  - `POST /api/admin/login` (`src/app/api/admin/login/route.ts`) — CSRF + rate limit + credentials + `isActive` + `createSession()`
  - `POST /api/admin/logout` (`src/app/api/admin/logout/route.ts`) — CSRF + `deleteSession()`
  - `GET /api/admin/me` (`src/app/api/admin/me/route.ts`) — `getCurrentAdmin()` (`401` + cookie clear on invalid)
  - `GET /api/admin/setup-status` & `POST /api/admin/register` — First-Superadmin bootstrap only
- **CRM (`requireAdmin()` — `super_admin` and `admin`):**
  - `GET /api/admin/dashboard/stats` (`src/app/api/admin/dashboard/stats/route.ts`)
  - `GET /api/admin/dashboard/analytics` (`src/app/api/admin/dashboard/analytics/route.ts`)
  - `GET /api/admin/dashboard/recent` (`src/app/api/admin/dashboard/recent/route.ts`)
  - `GET /api/admin/enquiries` (`src/app/api/admin/enquiries/route.ts`)
  - `GET, PATCH, DELETE /api/admin/enquiries/[id]` (`src/app/api/admin/enquiries/[id]/route.ts`)
  - `GET /api/admin/newsletter` (`src/app/api/admin/newsletter/route.ts`)
  - `PATCH, DELETE /api/admin/newsletter/[id]` (`src/app/api/admin/newsletter/[id]/route.ts`)
- **Email Management & Delivery (`requireSuperAdmin()` — `super_admin` only, `403` for `admin`):**
  - `GET /api/admin/emails` & `GET /api/admin/email-logs` (`src/app/api/admin/emails/route.ts`)
  - `GET /api/admin/emails/[id]` & `GET /api/admin/email-logs/[id]` (`src/app/api/admin/emails/[id]/route.ts`)
  - `GET /api/admin/emails/stats` & `GET /api/admin/email-logs/stats` (`src/app/api/admin/emails/stats/route.ts`)
  - `GET /api/admin/emails/health` (`src/app/api/admin/emails/health/route.ts`)
  - `POST /api/admin/emails/reconcile` (`src/app/api/admin/emails/reconcile/route.ts`)
  - `GET, POST /api/admin/emails/test-contact` (`src/app/api/admin/emails/test-contact/route.ts`)

---

## 14. Files Created and Modified

**Created:**
- `tests/auth-rbac-session.test.ts` — Automated Phase 2 authentication, authorization, session-invalidation, and Phase 1 regression test suite.
- `SOFISAM_PHASE_2_IMPLEMENTATION_REPORT.md` — This Phase 2 implementation report.

**Modified:**
- `package.json` — Added `"test": "tsx --tsconfig tsconfig.json tests/auth-rbac-session.test.ts"`.
- `src/lib/auth.ts` — Added `AdminRole`, `AdminPermissions`, `AuthError`, `getPermissionsForRole`, `tokenVersion` & `passwordChangedAt` enforcement, `requireRole`, `requireSuperAdmin`, `toAuthErrorResponse`, and atomic session-invalidation helpers.
- `src/models/Admin.ts` — Added `pre('save')` hook to auto-increment `tokenVersion` and set `passwordChangedAt` on sensitive mutations.
- `src/middleware.ts` — Strengthened Edge JWT payload validation (`adminId`, `tokenVersion`).
- `src/app/api/admin/me/route.ts` — Clears invalidated `sofisam_admin_session` cookies on `401` and returns safe profile + permissions.
- `src/app/api/admin/emails/route.ts`, `emails/[id]/route.ts`, `emails/stats/route.ts`, `emails/health/route.ts`, `emails/reconcile/route.ts`, `emails/test-contact/route.ts` — Upgraded from `requireAdmin()` to `requireSuperAdmin()` with `toAuthErrorResponse()`.
- `src/app/api/admin/dashboard/stats/route.ts`, `dashboard/analytics/route.ts`, `dashboard/recent/route.ts`, `enquiries/route.ts`, `enquiries/[id]/route.ts`, `newsletter/route.ts`, `newsletter/[id]/route.ts` — Standardized `toAuthErrorResponse()` (`401`/`403`) handling.
- `src/types/index.ts` — Added `AdminPermissions` and typed `AdminUser.role`.
- `src/components/layout/DashboardLayout.tsx` — Added session verification context, `requiredRole` enforcement, expired-session handling, and Access Denied view.
- `src/components/layout/Sidebar.tsx`, `src/components/layout/Header.tsx` — Role-aware navigation filtering, dynamic user/role display, and restricted settings link hiding.
- `src/app/(dashboard)/emails/page.tsx`, `src/app/(dashboard)/settings/page.tsx` — Enforced `requiredRole="super_admin"`; live session email/role display on settings.
- `src/app/(dashboard)/enquiries/[id]/page.tsx` — Enforced server-side `getCurrentAdmin()` verification prior to DB query.

---

## 15–18. Automated Tests, TypeScript, ESLint, and Build Results

- **`npm test` (`tsx --tsconfig tsconfig.json tests/auth-rbac-session.test.ts`):** **PASSED** (exit code `0`).
  - `✓ Automated authentication tests (12/12) passed` (Superadmin login, Admin login, invalid password, nonexistent account, inactive account, missing JWT, wrong-secret JWT, expired JWT, malformed/legacy JWT, missing account after issuance, `tokenVersion` mismatch, `passwordChangedAt` invalidation).
  - `✓ Authorization & privilege-escalation tests passed` (Superadmin permitted endpoints, Admin permitted CRM endpoints, Admin `403` on `/api/admin/emails*` & `/api/admin/email-logs*` & `requireSuperAdmin()`, `401` on unauthenticated, forged `super_admin` JWT claim overridden by DB role -> `403`, `changeAdminRoleWithInvalidation` `403` blocks on promoting to `super_admin` or altering `super_admin`).
  - `✓ Session invalidation lifecycle tests passed` (`invalidateAdminSessions`, `changeAdminRoleWithInvalidation`, `deactivateAdminAccount`, `reactivateAdminAccount` requiring fresh login).
  - `✓ Phase 1 regression tests passed` (`/emails` middleware protection, CSRF `403` rejections, `Admin` default `'admin'` role, registration `403` lock, production `429` rate limit enforcement, local-only bypass preserved).
  - *Note:* Superadmin login route handler test used an isolated in-memory Mongoose query stub for that single assertion so the real `super_admin` document in MongoDB was never modified; all other DB tests ran against an isolated synthetic `admin` document and synthetic IP key, both deleted in `finally`.
- **`npx tsc --noEmit`:** **PASSED** (exit code `0`, zero errors).
- **`npm run lint` (`eslint`):** **PASSED** (exit code `0`, zero errors/warnings).
- **`npm run build` (`next build`):** **PASSED** (exit code `0`, all 17 static/dynamic pages and API routes built cleanly).

---

## 19. Security Findings & Notes

- All existing Superadmin credentials, production database records, and production environment variables were untouched.
- No privilege-escalation paths remain in current API routes or auth helpers: roles are read exclusively from MongoDB, forged JWT `role` claims are ignored, and `changeAdminRoleWithInvalidation()` rejects `super_admin` promotions or modifications.
- **Note on temporary local bypass:** `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local` remains active for local development only (as requested in Phase 1 / Phase 2 safeguards) and is strictly ignored when `NODE_ENV === 'production'` or on Vercel.

---

## 20. Remaining Limitations (Deferred to Phases 3–4)

- **Admin user management endpoints & UI (`GET/POST /api/admin/users`, `PATCH/DELETE /api/admin/users/[id]`, user management dashboard):** Not implemented (strictly excluded from Phase 2; scheduled for Phases 3–4).
- **Password-change / password-reset / invitation email endpoints & UI:** Not implemented (foundation `updateAdminPasswordWithInvalidation` is ready; workflows belong to Phases 3–4).
- **Stateless Edge middleware:** `src/middleware.ts` still cannot query MongoDB directly in Edge runtime; authoritative DB checks (`isActive`, `tokenVersion`, `role`, `passwordChangedAt`) are enforced in all API routes, `/enquiries/[id]` Server Component, and `DashboardLayout` via `/api/admin/me`.
- **Self-service profile/password update endpoint:** Not implemented yet (will use `updateAdminPasswordWithInvalidation()` when added).

---

## 21. Manual Verification Instructions

1. Start/restart the local dev server (`npm run dev` in `sofisam-backend`).
2. Visit `http://localhost:3000/emails` or `http://localhost:3000/settings` while signed out -> confirm redirect to `/login?redirect=...`.
3. Sign in as Superadmin at `http://localhost:3000/login` -> confirm all 5 sidebar items (`Dashboard`, `All Enquiries`, `Newsletter Subscribers`, `Email Delivery`, `Settings`) are visible and accessible, and `/settings` displays your live Superadmin email and role.
4. Run `npm test` to verify all automated auth, RBAC, session-invalidation, and Phase 1 regression assertions against MongoDB using isolated synthetic records.

---

## 22. Deployment Readiness

- Local TypeScript, ESLint, production build (`next build`), and automated security tests all pass.
- **Ready for Phase 3** upon user approval. Do **not** deploy to production until Phase 3/4 user-management work is completed or the temporary local `.env.local` flag reminder is reviewed (`.env.local` is gitignored and `isLocalLoginRateLimitDisabled()` is hard-disabled in production).
