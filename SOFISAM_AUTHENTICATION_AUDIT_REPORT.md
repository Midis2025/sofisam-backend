# SOFISAM Backend — Authentication & User Management Audit Report

**Audit Date:** 2026-12-28  
**Scope:** Read-only investigation of `sofisam-backend` authentication, authorization, session management, user model, API endpoints, database indexes, and security posture.  
**Status Legend:**
- **Working correctly** — Implemented and functioning as designed.
- **Needs improvement** — Implemented but has edge-case bugs, inconsistencies, or hardening opportunities.
- **Missing functionality** — Required for the target multi-admin / Superadmin-controlled workflow, not yet implemented.
- **Security concern** — Vulnerability, bypass, or defense-in-depth gap requiring remediation.

---

## 1. Executive Summary

The current SOFISAM backend (`sofisam-backend`) is built around a **single-administrator** model using stateless HMAC-SHA256 JWT sessions (`jose`) stored in an HTTP-only cookie (`sofisam_admin_session`), backed by a MongoDB `admins` collection (`Admin` Mongoose model) with `bcryptjs` password hashing.

- **What works today:** One-time bootstrap registration of a single `super_admin` (`POST /api/admin/register`), email/password login (`POST /api/admin/login`), logout (`POST /api/admin/logout`), current-user lookup (`GET /api/admin/me`), HTTP-only cookie signing/verification (`src/lib/auth.ts`), database-level enforcement that at most one `super_admin` can exist (`AdminSchema` partial unique index), and IP-based login rate limiting (`src/lib/rateLimit.ts`, currently temporarily bypassed in local `development` mode only).
- **What is missing:** There is **no** user-management API or UI (no user listing, creation of `admin` accounts by the `super_admin`, editing, deactivation/reactivation, deletion, or password reset/invitation flow), **no** role-based access control enforcement (`requireAdmin()` does not check `admin.role`), and **no** server-side session revocation when a user's password is reset or account state changes.

---

## 2. Existing Authentication Architecture

### 2.1 User Registration & Bootstrap Flow
**Classification:** **Working correctly** (for single-Superadmin bootstrap); **Missing functionality** (for subsequent Admin provisioning).

1. **Setup availability check (`GET /api/admin/setup-status` in `src/app/api/admin/setup-status/route.ts` -> `GET`):**
   - Checks `process.env.ADMIN_REGISTRATION_ENABLED === 'true'`. If not `'true'`, immediately returns `{ registrationAvailable: false }`.
   - Connects to MongoDB via `connectToDatabase()` (`src/lib/mongodb.ts`) and checks `Admin.exists({ role: 'super_admin' })`.
   - Returns `{ registrationAvailable: !superAdminExists }`.
   - On DB error, returns `{ registrationAvailable: isEnabled, dbConfigured: false }` with HTTP `200` (needs improvement: exposes availability assumption when DB is down).
2. **Frontend setup gate (`src/app/(auth)/login/page.tsx` -> `LoginForm`, `src/app/setup/page.tsx` -> `SetupPage`):**
   - Both `/login` and `/setup` call `GET /api/admin/setup-status` on mount.
   - `/login` redirects to `/setup` if `registrationAvailable` is `true`.
   - `/setup` displays a "Registration Unavailable" message and redirects to `/login` after 2.5 seconds if `registrationAvailable` is `false`.
3. **Superadmin registration (`POST /api/admin/register` in `src/app/api/admin/register/route.ts` -> `POST`):**
   - **Step 1:** Enforces `process.env.ADMIN_REGISTRATION_ENABLED === 'true'` (`403` otherwise).
   - **Step 2:** Runs `checkRateLimit(clientIp)` (`src/lib/rateLimit.ts`) (`429` if locked).
   - **Step 3:** Connects to MongoDB (`connectToDatabase()`).
   - **Step 4:** Checks `Admin.findOne({ role: 'super_admin' }).select('_id').lean()`; returns `403` if one already exists.
   - **Step 5:** Validates `{ name, email, password, confirmPassword }` with `registerSuperAdminSchema` (`src/lib/validation.ts`); increments `recordFailedAttempt(clientIp)` on failure (`400`).
   - **Step 6:** Checks `Admin.findOne({ email })`; increments `recordFailedAttempt(clientIp)` on duplicate (`409`).
   - **Step 7:** Hashes password via `bcrypt.genSalt(12)` + `bcrypt.hash(password, salt)`.
   - **Step 8:** Inserts `new Admin({ name, email, passwordHash, role: 'super_admin', isActive: true, lastLoginAt: new Date() })`. Explicitly ignores any client-supplied `role` and catches MongoDB duplicate key `E11000` (`403`) for race-condition safety.
   - **Step 9–10:** Clears rate limit (`clearRateLimit(clientIp)`), issues session cookie (`createSession(...)`), and returns the safe admin profile (`200`).

### 2.2 Login & Logout Flow
**Classification:** **Working correctly** (with rate-limit cold-start caveat noted in Section 7).

- **Login (`POST /api/admin/login` in `src/app/api/admin/login/route.ts` -> `POST`):**
  1. Extracts `clientIp` from `x-forwarded-for` (first IP), `x-real-ip`, or `'127.0.0.1'`.
  2. Evaluates `isLocalLoginRateLimitDisabled()` (`src/lib/rateLimit.ts`). Unless active locally, calls `checkRateLimit(clientIp)`; if `!rateLimit.allowed`, returns `429` with `Retry-After` header and `"Too many login attempts. Access is locked. Please try again in <N> seconds."`.
  3. Parses JSON body and validates against `loginSchema` (`src/lib/validation.ts`) (`400` on invalid format).
  4. Connects to MongoDB (`connectToDatabase()`).
  5. Queries `Admin.findOne({ email })`. If `!admin || !admin.isActive`, records failed attempt (unless locally bypassed) and returns generic `401` (`"Invalid email or password."`).
  6. Compares password via `bcrypt.compare(password, admin.passwordHash)`. On mismatch, records failed attempt (unless locally bypassed) and returns generic `401`.
  7. Calls `clearRateLimit(clientIp)`, updates `admin.lastLoginAt = new Date()`, saves document, calls `createSession(...)` (`src/lib/auth.ts`), and returns `{ success: true, admin: { _id, email, name, role, lastLoginAt } }`.
- **Logout (`POST /api/admin/logout` in `src/app/api/admin/logout/route.ts` -> `POST`, called from `Header.handleLogout` in `src/components/layout/Header.tsx`):**
  - Calls `deleteSession()` (`src/lib/auth.ts`), which calls `cookieStore.delete('sofisam_admin_session')`.
  - Returns `{ success: true, message: 'Logged out successfully' }`.
  - Note: Does not revoke the JWT server-side (stateless JWT remains valid until `exp` if previously extracted).

### 2.3 Password Hashing & Verification
**Classification:** **Working correctly**

- Uses `bcryptjs` (`^3.0.3` in `package.json`).
- Registration hashes passwords with `bcrypt.genSalt(12)` and `bcrypt.hash(password, salt)` (`src/app/api/admin/register/route.ts`).
- Login verifies passwords with `bcrypt.compare(password, admin.passwordHash)` (`src/app/api/admin/login/route.ts`).
- `AdminSchema` (`src/models/Admin.ts`) defines a `toJSON` transform that strips `passwordHash` and `__v`.

### 2.4 Session Tokens, Cookies, Expiration & Renewal
**Classification:** **Needs improvement**

- **Token Generation (`signSessionToken` in `src/lib/auth.ts`):**
  - Uses `jose` (`SignJWT`) signed with `HS256` using `getJwtSecret()` (`process.env.JWT_SECRET`; throws if missing or containing `'REPLACE_WITH'`).
  - Claims: `{ adminId, email, name, role }`, `iat`, and `exp` = `SESSION_DURATION` (`7 * 24 * 60 * 60` = `604800` seconds / 7 days).
- **Cookie Configuration (`createSession` in `src/lib/auth.ts`):**
  - Cookie name: `SESSION_COOKIE_NAME = 'sofisam_admin_session'`.
  - Flags: `httpOnly: true`, `secure: process.env.NODE_ENV === 'production'`, `sameSite: 'lax'`, `path: '/'`, `maxAge: 604800`.
- **Verification (`verifySessionToken`, `verifySession`, `getCurrentAdmin`, `requireAdmin` in `src/lib/auth.ts`):**
  - `verifySessionToken(token)` verifies signature and expiration via `jwtVerify(token, secret, { algorithms: ['HS256'] })`.
  - `getCurrentAdmin()` verifies the cookie and queries MongoDB (`Admin.findById(session.adminId)`), returning `null` if `!admin || !admin.isActive`.
  - `requireAdmin()` calls `getCurrentAdmin()` and throws `new Error('UNAUTHORIZED')` if `null`.
- **Expiration & Renewal:**
  - Fixed 7-day absolute lifetime from issuance. **No sliding window, token refresh, or session rotation exists.**
  - **No server-side session store, `tokenVersion`, or `passwordChangedAt` check exists.**

### 2.5 Password Reset Functionality
**Classification:** **Missing functionality**

- No forgot-password, reset-password, change-password, or email-based password setup/invitation flow exists anywhere in `src/app/api/` or `src/app/`.

### 2.6 Failed Login Tracking, Account Lockout & Rate Limiting
**Classification:** **Needs improvement** / **Security concern**

- Implemented in `src/lib/rateLimit.ts` (`checkRateLimit`, `recordFailedAttempt`, `clearRateLimit`):
  - `MAX_ATTEMPTS = 5`, `WINDOW_MS = 15 * 60 * 1000` (15 minutes).
  - Persistence: MongoDB `LoginAttempt` model (`loginattempts` collection) with TTL index on `expiresAt` (`{ expires: 0 }`) when `mongoose.connection.readyState === 1`; falls back to in-memory `memoryStore` `Map` otherwise.
- **Identified flaws:**
  1. **Cold-start order bug (`src/app/api/admin/login/route.ts`):** `checkRateLimit(clientIp)` runs in Step 1 **before** `connectToDatabase()` in Step 3. On a cold serverless worker where `mongoose.connection.readyState !== 1`, `checkRateLimit` reads the empty `memoryStore` and allows the request through, even if MongoDB already has `attempts >= 5` for that IP. After Step 3 connects, `recordFailedAttempt` writes to MongoDB.
  2. **Shared IP key across login and registration:** Both `login/route.ts` and `register/route.ts` use the unprefixed `clientIp` key, whereas public routes use `public_cnt_`, `public_enq_`, `public_news_` prefixes.
  3. **IP-only lockout (no per-account key):** Lockout tracks only `ip` (`clientIp`), not `{ ip, email }` or `email`. Distributed IPs can brute-force a single account without hitting the 5-attempt threshold; conversely, users sharing a corporate NAT IP can lock each other out.
  4. **Untrusted proxy header parsing:** `x-forwarded-for` is read directly (`forwardedFor.split(',')[0].trim()`); unless stripped/overwritten by an edge proxy like Vercel, a client can spoof `x-forwarded-for` to bypass IP rate limiting.
  5. **Mismatched rate-limit comments on public endpoints:** Public routes (`src/app/api/public/enquiries/contact/route.ts`, `private/route.ts`, `newsletter/route.ts`) state "max 10 submissions per 15 minutes", while `rateLimit.ts` enforces `MAX_ATTEMPTS = 5` and only increments on validation errors.

### 2.7 Local vs. Production Environment Differences
**Classification:** **Working correctly**

| Aspect | Local (`NODE_ENV=development`) | Production (`NODE_ENV=production` / Vercel) | Source |
|---|---|---|---|
| Cookie `secure` flag | `false` (HTTP `localhost`) | `true` (HTTPS required) | `createSession` (`src/lib/auth.ts`) |
| Login rate limit & lockout | Temporarily bypassed **only** when `NODE_ENV=development`, `!VERCEL`, `!VERCEL_ENV`, and `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local` | Always enforced (`isLocalLoginRateLimitDisabled()` always returns `false`) | `isLocalLoginRateLimitDisabled` (`src/lib/rateLimit.ts`), `POST` (`src/app/api/admin/login/route.ts`) |
| Registration flag | `.env.local` currently has `ADMIN_REGISTRATION_ENABLED=true` (blocked if `super_admin` exists in DB) | Controlled by Vercel env (`ADMIN_REGISTRATION_ENABLED=false` recommended in `.env.example`) | `.env.local`, `.env.example`, `setup-status/route.ts`, `register/route.ts` |

---

## 3. Superadmin & User Management Capabilities

| Capability | Current Status | Details & Location |
|---|---|---|
| First Superadmin creation | **Working correctly** | One-time self-registration at `/setup` -> `POST /api/admin/register` (`ADMIN_REGISTRATION_ENABLED=true` + no existing `super_admin`). |
| Public Superadmin registration gating | **Working correctly** | Blocked by both `ADMIN_REGISTRATION_ENABLED !== 'true'` and `Admin.findOne({ role: 'super_admin' })` + MongoDB partial unique index (`src/models/Admin.ts`). |
| Single Superadmin guarantee | **Working correctly** | Enforced atomically at MongoDB index level (`partialFilterExpression: { role: 'super_admin' }`, catches `E11000` in `register/route.ts`). |
| Superadmin creates additional `admin` users | **Missing functionality** | No `/api/admin/users` (or equivalent) endpoint or UI exists. |
| Creation restricted to authenticated Superadmin | **Missing functionality** | No user-creation endpoint exists; `requireAdmin()` does not check `role === 'super_admin'`. |
| Can Admins create other users? | **Working correctly** (by absence) | No endpoint exists for any user to create other users. |
| Edit / deactivate / reactivate / delete users | **Missing functionality** | No endpoints or UI exist to list, edit, toggle `isActive`, or delete `Admin` records. |
| Superadmin password reset for employees | **Missing functionality** | No password reset or invitation mechanism exists. |
| Settings & Sidebar UI multi-user readiness | **Needs improvement** | `src/app/(dashboard)/settings/page.tsx` hardcodes `"Single Administrator Credential"`, `defaultValue="admin@sofisam.com"`, and `"Principal System Administrator"` instead of reading `/api/admin/me`; `src/components/layout/Sidebar.tsx` hardcodes `"Single-Admin Active"`. |

---

## 4. Role & Permission Matrix

Currently, `AdminSchema` (`src/models/Admin.ts`) defines two roles (`'super_admin' | 'admin'`), and public unauthenticated endpoints exist for enquiries, newsletter, webhooks, and health.

| Resource / Action | Public (Unauthenticated) | `admin` (Authenticated) | `super_admin` (Authenticated) | Enforcement Mechanism & Notes |
|---|---|---|---|---|
| `GET /login`, `GET /setup` | Allowed (redirects to `/dashboard` if authenticated) | Redirected to `/dashboard` | Redirected to `/dashboard` | `middleware` (`src/middleware.ts`) |
| `GET /dashboard`, `/enquiries`, `/enquiries/[id]`, `/newsletter`, `/settings` | Redirected to `/login` | Allowed | Allowed | `middleware` checks JWT signature only (does **not** check `isActive` or `role`) |
| `GET /emails` | **Allowed (BUG)** | Allowed | Allowed | **Security concern:** `/emails` is missing from `PROTECTED_PREFIXES` and `config.matcher` in `src/middleware.ts` |
| `GET /api/admin/setup-status` | Allowed | Allowed | Allowed | Publicly exposes `registrationAvailable` (`ADMIN_REGISTRATION_ENABLED` + `super_admin` existence) |
| `POST /api/admin/register` | Allowed only before first `super_admin` & if env enabled | Blocked once `super_admin` exists | Blocked once `super_admin` exists | `ADMIN_REGISTRATION_ENABLED` + DB check + partial unique index |
| `POST /api/admin/login`, `POST /api/admin/logout` | Allowed | Allowed | Allowed | `login/route.ts`, `logout/route.ts` |
| `GET /api/admin/me` | `401` | Allowed | Allowed | `getCurrentAdmin()` (`src/lib/auth.ts`) |
| `GET /api/admin/dashboard/*` | `401` | Allowed | Allowed | `requireAdmin()` — **no role check** |
| `GET/PATCH/DELETE /api/admin/enquiries*` | `401` | Allowed | Allowed | `requireAdmin()` — **no role check** |
| `GET/PATCH/DELETE /api/admin/newsletter*` | `401` | Allowed | Allowed | `requireAdmin()` — **no role check** |
| `GET/POST /api/admin/emails*`, `/api/admin/email-logs*` | `401` | Allowed | Allowed | `requireAdmin()` — **no role check** |
| `POST /api/public/*`, `/api/contact`, `/api/enquiries`, `/api/newsletter` | Allowed (CORS + rate limit + `_hp`) | Allowed | Allowed | Public form endpoints |
| `POST /api/webhooks/resend` | Svix signature verified | N/A | N/A | `Webhook.verify()` (`src/app/api/webhooks/resend/route.ts`) |
| `GET /api/health/database` | Allowed | Allowed | Allowed | Public DB ping (`src/app/api/health/database/route.ts`) |
| User management (`/api/admin/users*`) | N/A | N/A | N/A | **Missing functionality** |

**Privilege Escalation Check:**
- Currently, **no privilege escalation path exists via user-management APIs because no user-management APIs exist**, and `register/route.ts` hardcodes `role: 'super_admin'` while blocking any second `super_admin`.
- **However**, because `requireAdmin()` checks only `isActive` and **never checks `role`**, any `admin` user added to the database in the future would automatically inherit full `super_admin` access to all admin APIs unless role-based guards (e.g., `requireSuperAdmin()`) are added before introducing multi-user endpoints.
- Additionally, `AdminSchema.role` (`src/models/Admin.ts` line 39) has `default: 'super_admin'`. If any future code omits `role` when creating a user, it would default to `'super_admin'` (unsafe default; should default to `'admin'`).

---

## 5. API Endpoint Inventory

### 5.1 Authentication & Setup Endpoints
| Method & Path | File & Handler | Auth Guard | Purpose |
|---|---|---|---|
| `GET /api/admin/setup-status` | `src/app/api/admin/setup-status/route.ts` (`GET`) | Public | Reports whether first-time `super_admin` registration is open |
| `POST /api/admin/register` | `src/app/api/admin/register/route.ts` (`POST`) | Public (gated by env + 0 superadmins) | Creates the sole `super_admin` and sets session cookie |
| `POST /api/admin/login` | `src/app/api/admin/login/route.ts` (`POST`) | Public (rate limited) | Authenticates `Admin` via `bcrypt.compare` and sets JWT cookie |
| `POST /api/admin/logout` | `src/app/api/admin/logout/route.ts` (`POST`) | None | Deletes `sofisam_admin_session` cookie |
| `GET /api/admin/me` | `src/app/api/admin/me/route.ts` (`GET`) | `getCurrentAdmin()` | Returns authenticated admin profile if active in DB |

### 5.2 User-Management Endpoints
- **None exist.** (`Missing functionality`)

### 5.3 Protected Admin Operational Endpoints (all guarded by `requireAdmin()` only)
- `GET /api/admin/dashboard/stats` (`src/app/api/admin/dashboard/stats/route.ts`)
- `GET /api/admin/dashboard/analytics` (`src/app/api/admin/dashboard/analytics/route.ts`)
- `GET /api/admin/dashboard/recent` (`src/app/api/admin/dashboard/recent/route.ts`)
- `GET /api/admin/enquiries` (`src/app/api/admin/enquiries/route.ts`)
- `GET, PATCH, DELETE /api/admin/enquiries/[id]` (`src/app/api/admin/enquiries/[id]/route.ts`)
- `GET /api/admin/newsletter` (`src/app/api/admin/newsletter/route.ts`)
- `PATCH, DELETE /api/admin/newsletter/[id]` (`src/app/api/admin/newsletter/[id]/route.ts`)
- `GET /api/admin/emails` & alias `GET /api/admin/email-logs` (`src/app/api/admin/emails/route.ts`)
- `GET /api/admin/emails/[id]` & alias `GET /api/admin/email-logs/[id]` (`src/app/api/admin/emails/[id]/route.ts`)
- `GET /api/admin/emails/stats` & alias `GET /api/admin/email-logs/stats` (`src/app/api/admin/emails/stats/route.ts`)
- `GET /api/admin/emails/health` (`src/app/api/admin/emails/health/route.ts`)
- `POST /api/admin/emails/reconcile` (`src/app/api/admin/emails/reconcile/route.ts`)
- `GET, POST /api/admin/emails/test-contact` (`src/app/api/admin/emails/test-contact/route.ts`)

---

## 6. Database Structure & Session/Deactivation Behaviour

### 6.1 MongoDB Collections Used by Authentication
- **Database:** `sofisam_admin` (configured via `MONGODB_URI` in `src/lib/mongodb.ts`).
- **`admins` collection (`Admin` model in `src/models/Admin.ts`):**
  - `name`: `String`, required, trimmed, `minlength: 2`, `maxlength: 100`.
  - `email`: `String`, required, `unique: true`, trimmed, `lowercase: true`, regex `/^\S+@\S+\.\S+$/`, indexed (`index: true`).
  - `passwordHash`: `String`, required (bcrypt hash, work factor 12).
  - `role`: `String`, `enum: ['super_admin', 'admin']`, `default: 'super_admin'`, required.
  - `isActive`: `Boolean`, `default: true`, indexed (`index: true`).
  - `lastLoginAt`: `Date | null`, `default: null`.
  - `createdAt`, `updatedAt`: Mongoose `timestamps: true`.
  - **Partial Unique Index:** `{ role: 1 }` with `{ unique: true, partialFilterExpression: { role: 'super_admin' } }` — enforces at most one `super_admin` atomically at the DB layer.
- **`loginattempts` collection (`LoginAttempt` model in `src/lib/rateLimit.ts`):**
  - `ip`: `String`, required, indexed.
  - `attempts`: `Number`, `default: 1`.
  - `lastAttemptAt`: `Date`, `default: Date.now`.
  - `expiresAt`: `Date`, required, TTL index `{ expires: 0 }` (auto-deleted by MongoDB after 15 minutes).

### 6.2 Deactivated or Deleted Users Behaviour
- **Login (`src/app/api/admin/login/route.ts`):** Checks `if (!admin || !admin.isActive)` -> blocks login with `401`.
- **API routes (`getCurrentAdmin` / `requireAdmin` in `src/lib/auth.ts`):** Queries `Admin.findById(session.adminId)` and checks `if (!admin || !admin.isActive)` -> blocks API access with `401` immediately upon deactivation or deletion.
- **Dashboard pages (`middleware` in `src/middleware.ts`):** **Needs improvement / Security concern** — `middleware` verifies only JWT signature/expiry without hitting MongoDB, so a deleted/deactivated user with an unexpired JWT cookie can still load dashboard page shells (until client-side API calls fail with `401`).
- **Password reset / change while `isActive: true`:** **Security concern** — because there is no `tokenVersion` or `passwordChangedAt` claim verified against MongoDB in `getCurrentAdmin()`, existing 7-day JWTs would remain valid even after a password reset.

---

## 7. Security Findings Summary

| Finding | Classification | File & Function | Details |
|---|---|---|---|
| `/emails` page omitted from auth middleware | **Security concern** | `src/middleware.ts` (`PROTECTED_PREFIXES`, `config.matcher`) | `/emails` is in `Sidebar.tsx` but not in `PROTECTED_PREFIXES`, allowing unauthenticated access to the page shell (API calls still fail with `401`). |
| No CSRF token or Origin/Referer verification on admin mutations | **Security concern** | `src/app/api/admin/**`, `src/lib/cors.ts` | Relies solely on `sameSite: 'lax'` cookies; no double-submit CSRF token or strict `Origin` validation on admin `POST`/`PATCH`/`DELETE` handlers. |
| `checkRateLimit` called before `connectToDatabase()` | **Security concern** | `src/app/api/admin/login/route.ts` (`POST`), `src/lib/rateLimit.ts` (`checkRateLimit`) | On cold serverless instances (`readyState !== 1`), Step 1 checks the empty `memoryStore` instead of MongoDB `LoginAttempt`. |
| IP-only lockout & spoofable `x-forwarded-for` | **Needs improvement** | `src/app/api/admin/login/route.ts`, `src/lib/rateLimit.ts` | Locks by IP only (no per-account throttling), shares unprefixed IP key with `/api/admin/register`, and trusts `x-forwarded-for` directly. |
| No session invalidation on password reset / logout | **Security concern** | `src/lib/auth.ts` (`signSessionToken`, `getCurrentAdmin`, `deleteSession`) | Stateless 7-day JWT lacks `tokenVersion` / `passwordChangedAt` / server-side session ID validation; `deleteSession` only deletes the client cookie. |
| `AdminSchema.role` defaults to `'super_admin'` | **Security concern** | `src/models/Admin.ts` (`AdminSchema`) | Unsafe default for multi-user expansion; should default to `'admin'`. |
| No RBAC role checks in `requireAdmin()` | **Missing functionality** | `src/lib/auth.ts` (`requireAdmin`), all `/api/admin/*` routes | `admin` and `super_admin` have identical permissions once an `admin` account exists. |
| No middleware `isActive` validation | **Needs improvement** | `src/middleware.ts` (`middleware`) | Deactivated/deleted users with unexpired JWTs can still render dashboard HTML routes before API `401` kicks in. |
| Password hashing & verification (`bcryptjs` cost 12) | **Working correctly** | `src/app/api/admin/register/route.ts`, `src/app/api/admin/login/route.ts` | Strong bcrypt work factor `12`; `passwordHash` excluded by `AdminSchema` `toJSON` transform and manual projection in `getCurrentAdmin()`. |
| Cookie attributes (`httpOnly`, `sameSite: 'lax'`, `secure` in prod) | **Working correctly** | `src/lib/auth.ts` (`createSession`) | Properly prevents JS access via `document.cookie` and enforces HTTPS in production. |
| Generic login errors (user enumeration mitigation) | **Working correctly** | `src/app/api/admin/login/route.ts` (`POST`) | Returns `"Invalid email or password."` for both non-existent/inactive users and wrong passwords (minor timing difference when skipping `bcrypt.compare` on missing users). |
| Public `setup-status` returns `registrationAvailable: true` on DB error | **Needs improvement** | `src/app/api/admin/setup-status/route.ts` (`GET`) | If DB fails while `ADMIN_REGISTRATION_ENABLED=true`, `/login` redirects to `/setup` even if a `super_admin` already exists in DB. |
| Hardcoded single-admin UI & mock notifications | **Needs improvement** | `src/app/(dashboard)/settings/page.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/layout/Header.tsx` | `SettingsPage` hardcodes `admin@sofisam.com` and `"Principal System Administrator"`; `Header.tsx` shows static mock notifications. |
| Temporary local rate-limit override | **Working correctly** | `src/lib/rateLimit.ts` (`isLocalLoginRateLimitDisabled`), `src/app/api/admin/login/route.ts` | Strictly isolated to `NODE_ENV === 'development'` without Vercel env vars; production lockout remains enforced. (Must be reverted when local debugging finishes.) |

---

## 8. Gaps Against Desired Future Authentication Workflow

| # | Desired Workflow Requirement | Current Status | Gap / Action Required |
|---|---|---|---|
| 1 | First registered account becomes the only Superadmin | **Working correctly** | Already enforced in `register/route.ts` and `AdminSchema` partial unique index. |
| 2 | Public registration disabled after initial Superadmin setup | **Working correctly** | Enforced by `ADMIN_REGISTRATION_ENABLED` + DB `super_admin` existence check + partial unique index. (Ensure `ADMIN_REGISTRATION_ENABLED=false` in production and after local setup.) |
| 3 | Only Superadmin can create additional Admin accounts | **Missing functionality** | Build `POST /api/admin/users` guarded by `requireSuperAdmin()`, and User Management UI under `/settings` or `/users`. |
| 4 | Admins cannot create Superadmin accounts | **Missing functionality** | Enforce `requireSuperAdmin()` and force `role: 'admin'` server-side on user creation; change `AdminSchema.role` default from `'super_admin'` to `'admin'`. |
| 5 | Admins cannot promote themselves or other users to Superadmin | **Missing functionality** | Reject any `role: 'super_admin'` mutation in `PATCH /api/admin/users/[id]`; restrict user-management endpoints to `super_admin` only. |
| 6 | Superadmin can manage all users (list, edit, activate/deactivate, delete, reset password) | **Missing functionality** | Implement `GET/POST /api/admin/users` and `PATCH/DELETE /api/admin/users/[id]` + `POST /api/admin/users/[id]/reset-password`, with self-deletion/self-deactivation guards for `super_admin`. |
| 7 | Newly created users receive credentials or secure password-setup invitation | **Missing functionality** | Add `InviteToken` / `passwordSetupTokenHash` + expiry on `Admin` (or dedicated collection), email dispatch via `src/lib/email.ts` (Resend), and public `/accept-invite` or `/reset-password` completion route. |
| 8 | Deactivated users cannot log in | **Working correctly** (with UI caveat) | Login (`!admin.isActive`) and API routes (`getCurrentAdmin()`) already block deactivated users; add `isActive` / `tokenVersion` invalidation handling in middleware/dashboard layout so UI redirects immediately. |
| 9 | Existing sessions invalidated on account deactivation or password reset | **Missing functionality** | Add `tokenVersion` (number, incremented on deactivation, deletion, password reset/change, and optionally logout-all) to `AdminSchema` and JWT payload, and verify `session.tokenVersion === admin.tokenVersion` in `getCurrentAdmin()`. |

---

## 9. Recommended Implementation Phases

### Phase 1: Security & Correctness Hardening (Immediate Fixes)
1. **Fix `src/middleware.ts`:** Add `/emails` to `PROTECTED_PREFIXES` and `config.matcher`.
2. **Fix `src/app/api/admin/login/route.ts` ordering:** Connect to MongoDB (`connectToDatabase()`) **before** `checkRateLimit()` so cold serverless instances always read persistent `LoginAttempt` records, and namespace keys (`login_ip:${clientIp}`, `login_acct:${clientIp}:${email}`).
3. **Add `Origin` / `Referer` validation (or CSRF token check)** on state-changing `/api/admin/*` routes.
4. **Update `AdminSchema` (`src/models/Admin.ts`):** Change `role` default to `'admin'` and add `tokenVersion: { type: Number, default: 0 }` and `passwordChangedAt: { type: Date, default: null }`.
5. **Revert temporary local rate-limit override** (`DISABLE_LOCAL_LOGIN_RATE_LIMIT`) once local login troubleshooting is complete.

### Phase 2: Role-Based Access Control (RBAC) & Session Invalidation
1. **Update `src/lib/auth.ts`:**
   - Include `tokenVersion` in `SessionPayload` and `signSessionToken()`.
   - Verify `session.tokenVersion === admin.tokenVersion` (in addition to `admin.isActive`) inside `getCurrentAdmin()`.
   - Add `requireRole(allowedRoles)` and `requireSuperAdmin()` helpers, plus `revokeAdminSessions(adminId)` (atomic `$inc: { tokenVersion: 1 }`).
2. **Audit all existing `/api/admin/*` routes** to assign explicit minimum role requirements (`admin` vs `super_admin`).

### Phase 3: Superadmin User Management APIs
1. **Add Superadmin-only endpoints (`requireSuperAdmin()`):**
   - `GET /api/admin/users`: List all admins (excluding `passwordHash` and reset tokens).
   - `POST /api/admin/users`: Create a new `admin` account (`role` locked to `'admin'`, `isActive: true`).
   - `PATCH /api/admin/users/[id]`: Update name/email/`isActive`; block `role` promotion to `'super_admin'` and prevent `super_admin` from deactivating themselves; increment `tokenVersion` whenever `isActive` becomes `false`.
   - `DELETE /api/admin/users/[id]`: Delete non-`super_admin` users only (prevent deleting `super_admin`).
   - `POST /api/admin/users/[id]/reset-password`: Trigger password reset or generate a one-time setup link and increment `tokenVersion` immediately.

### Phase 4: Secure Onboarding / Password Setup & Admin UI
1. **Invitation & Password-Reset Flow:**
   - Store hashed one-time setup/reset tokens (`crypto.createHash('sha256')`) with short TTL (e.g., 1–24 hours) and single-use invalidation.
   - Send branded onboarding / password-reset emails via Resend (`src/lib/email.ts`), with UI page `/set-password` (or `/reset-password`) enforcing `registerSuperAdminSchema` password complexity.
2. **Dashboard UI Updates:**
   - Replace hardcoded single-admin strings in `src/app/(dashboard)/settings/page.tsx` and `src/components/layout/Sidebar.tsx` with live profile/role data from `/api/admin/me`.
   - Add a **User Management** section/tab visible only to `super_admin` for creating, activating/deactivating, deleting, and resetting passwords of `admin` accounts.
