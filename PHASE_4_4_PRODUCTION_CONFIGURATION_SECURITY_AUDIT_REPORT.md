# SOFISAM Backend — Phase 4.4 Production Environment & Configuration Security Audit Report

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Phase:** 4.4 — Production Environment & Configuration Security Audit  
**Audit Type:** Strictly Read-Only Inspection  
**Date:** 2026-12-28  
**Repository Branch:** `main` (local workspace only; uncommitted, unpushed, undeployed)

---

## 1. Executive Summary

A strictly read-only audit of the SOFISAM backend configuration, environment variable handling, authentication/cookie policies, MongoDB Atlas setup, Resend/webhook security, CORS/CSRF/HTTP headers, and Vercel runtime readiness confirms that **no source-level configuration flaws or exposed secrets exist in the codebase**. Secret values were never printed or inspected in plaintext, and `.env*` files are excluded from Git tracking.

All core production security controls are verified in source code:
- **Zero secret leakage:** The only client-exposed `NEXT_PUBLIC_*` variable is `NEXT_PUBLIC_APP_URL`; no secrets are hardcoded in `src/` or shipped to client components.
- **Fail-closed secrets & cookies:** `JWT_SECRET` rejects missing/placeholder values (`REPLACE_WITH`), session cookies use `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`, and `secure: process.env.NODE_ENV === 'production'`, and session validation enforces `HS256`, `tokenVersion`, and `passwordChangedAt`.
- **Production-locked local bypasses:** `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` is present in local `.env.local` only, but `isLocalLoginRateLimitDisabled()` strictly requires `NODE_ENV === 'development' && !VERCEL && !VERCEL_ENV`.
- **External verification required:** No `.vercel/` or `vercel.json` deployment manifest is stored in Git, and live Vercel dashboard env scoping, MongoDB Atlas IP/least-privilege access, and Resend verified domain DNS / Click Tracking settings cannot be observed from the local workspace and require operator verification prior to go-live.

**Final Verdict:** **`PASS WITH MINOR RECOMMENDATIONS`**

---

## 2. Exact Files Inspected

- Configuration & Git hygiene: [.gitignore](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/.gitignore), [.env.example](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/.env.example), `.env.local` (key names and redacted metadata checks only — no secret values printed), [next.config.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/next.config.ts), [package.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/package.json), [tsconfig.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/tsconfig.json)
- Authentication, middleware & RBAC: [src/lib/auth.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/auth.ts), [src/middleware.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/middleware.ts), [src/app/api/admin/login/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/login/route.ts), [src/app/api/admin/logout/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/logout/route.ts), [src/app/api/admin/me/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/me/route.ts), [src/app/api/admin/register/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/register/route.ts), [src/app/api/admin/setup-status/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/setup-status/route.ts)
- Database & models: [src/lib/mongodb.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/mongodb.ts), [src/app/api/health/database/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/health/database/route.ts), [src/models/Admin.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/models/Admin.ts), [src/models/AdminInvitation.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/models/AdminInvitation.ts), [src/models/AdminPasswordReset.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/models/AdminPasswordReset.ts)
- Email, webhooks & tokens: [src/lib/email.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/email.ts), [src/lib/email-reconciliation.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/email-reconciliation.ts), [src/lib/background.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/background.ts), [src/lib/tokens.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts), [src/app/api/webhooks/resend/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/webhooks/resend/route.ts), [src/app/api/admin/emails/health/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/emails/health/route.ts), [src/app/api/admin/emails/reconcile/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/emails/reconcile/route.ts), [src/app/api/admin/emails/test-contact/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/emails/test-contact/route.ts)
- CORS, CSRF, rate limiting & layout: [src/lib/cors.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/cors.ts), [src/lib/csrf.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/csrf.ts), [src/lib/rateLimit.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/rateLimit.ts), [src/app/layout.tsx](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/layout.tsx), [src/components/layout/Sidebar.tsx](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/components/layout/Sidebar.tsx)

---

## 3. Environment Variable Inventory (Secret Values Redacted)

Every `process.env.*` variable referenced across `src/` and `next.config.ts` (`git ls-files '.env*'` returned empty; `.gitignore:39` ignores `.env*` except `!.env.example`):

| Variable | Classification | Referenced In | Local `.env.local` State (Redacted) | Production Requirement |
|---|---|---|---|---|
| `MONGODB_URI` | Required production | `src/lib/mongodb.ts`, `health/database/route.ts` | Set (`len=123`, `mongodb+srv://`, targets `sofisam_admin`) | Production Atlas `sofisam_admin` connection URI (SCRAM) |
| `JWT_SECRET` | Required production | `src/lib/auth.ts`, `src/middleware.ts` | Set (`len=64`, `>=32`, non-placeholder) | Strong random secret (`>=32` bytes), unique per environment |
| `RESEND_API_KEY` | Required production | `src/lib/email.ts`, `email-reconciliation.ts`, `emails/health/route.ts` | Set (`len=36`, starts `re_`, non-placeholder) | Live server-side Resend API key |
| `RESEND_FROM_EMAIL` | Required production | `src/lib/email.ts`, `emails/health/route.ts` | Set (`len=32`; currently public webmail domain -> sandbox fallback active) | Verified custom-domain sender (e.g. `SOFISAM <noreply@sofisam.com>`) |
| `RESEND_WEBHOOK_SECRET` | Required production (if webhooks enabled) | `src/app/api/webhooks/resend/route.ts`, `emails/health/route.ts` | Set (`len=38`, starts `whsec_`, non-placeholder) | Resend endpoint signing secret (`whsec_...`) matching production URL |
| `ADMIN_REGISTRATION_ENABLED` | Required production control | `register/route.ts`, `setup-status/route.ts` | `false` | Must be `'false'` once Superadmin exists |
| `NEXT_PUBLIC_APP_URL` | Required production (public non-secret URL) | `src/lib/tokens.ts`, `src/lib/csrf.ts`, `src/lib/cors.ts` | Set (`len=21`, local HTTP URL) | Exact HTTPS production backend URL (must NOT be localhost) |
| `FRONTEND_URL` | Required/recommended production | `src/lib/cors.ts`, `src/lib/email.ts` | Set (`len=32`) | Exact HTTPS public frontend origin |
| `ADMIN_NOTIFICATION_EMAIL` | Optional production (recommended) | `src/lib/email.ts` | Set (`len=22`) | Operational inbox for enquiry notifications (defaults to `admin@sofisam.com`) |
| `ADMIN_INVITATION_EXPIRY_HOURS` | Optional production | `src/lib/tokens.ts` | Unset locally (defaults to `24`h) | Optional numeric hours clamped to `[1..168]` |
| `ADMIN_PASSWORD_RESET_EXPIRY_MINUTES` | Optional production | `src/lib/tokens.ts` | Unset locally (defaults to `30`m) | Optional numeric minutes clamped to `[5..120]` |
| `DISABLE_LOCAL_LOGIN_RATE_LIMIT` | Development-only override | `src/lib/rateLimit.ts` | `true` locally | **Must be unset or `'false'`** (hard-blocked outside local dev by `NODE_ENV` & Vercel checks) |
| `NODE_ENV` | Framework/runtime | `next.config.ts`, `auth.ts`, `middleware.ts`, `rateLimit.ts` | `development` locally | Automatically `'production'` on Vercel build/runtime |
| `VERCEL`, `VERCEL_ENV` | Vercel system runtime | `src/lib/rateLimit.ts` | Unset locally | Automatically injected by Vercel |
| `VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL` | Vercel system runtime | `src/lib/csrf.ts`, `src/lib/tokens.ts` | Unset locally | Automatically injected by Vercel (`System Environment Variables`) |

- **Unused / Absent variables:** `CRON_SECRET` and Vercel cron configurations (`vercel.json`) are **not** used in this codebase.
- **Client-bundle scan:** `NEXT_PUBLIC_APP_URL` is the sole `NEXT_PUBLIC_*` variable and contains only the application base URL; zero server secrets appear in `src/app/(auth)`, `src/app/(dashboard)`, or `src/components`.

---

## 4. Authentication and Cookie Assessment

Verified in [src/lib/auth.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/auth.ts) and [src/middleware.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/middleware.ts):
- **Cookie Security (`src/lib/auth.ts:144-152`):** `sofisam_admin_session` sets `httpOnly: true`, `secure: process.env.NODE_ENV === 'production'`, `sameSite: 'lax'`, `path: '/'` (host-only cookie, no broad `Domain` attribute), and `maxAge: 604800` (7 days).
- **JWT Verification (`src/lib/auth.ts:68-107`):** Enforces `alg: 'HS256'` in `SignJWT` and `{ algorithms: ['HS256'] }` in `jwtVerify`; fails closed if `JWT_SECRET` is missing or contains `REPLACE_WITH`, or if `adminId` is not a valid MongoDB `ObjectId` or `tokenVersion` is negative/non-integer.
- **Authoritative Session Invalidation (`src/lib/auth.ts:183-233`, `src/models/Admin.ts:106-187`):** Every authenticated request re-fetches MongoDB `Admin` to enforce `isActive === true`, valid role, `session.tokenVersion === dbTokenVersion`, and `session.iat >= floor(passwordChangedAt / 1000)`. Logout (`logout/route.ts:28-43`), password changes, resets, role edits, and account deactivation/reactivation atomically increment `tokenVersion` and clear cookies.
- **Bypass Guard (`src/lib/rateLimit.ts:163-170`):** Local login rate-limit bypass cannot be enabled when `NODE_ENV !== 'development'` or when `VERCEL` / `VERCEL_ENV` is set.
- **Minor Observation (`src/middleware.ts:51`):** Edge middleware checks `if (sessionCookie && process.env.JWT_SECRET)` without checking `.includes('REPLACE_WITH')` (unlike `getJwtSecret()` in `auth.ts`), though backend session APIs (`me/route.ts`, `requireAdmin()`) reject placeholder secrets immediately.

---

## 5. MongoDB Atlas Configuration Assessment

Verified in [src/lib/mongodb.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/mongodb.ts) and [src/app/api/health/database/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/health/database/route.ts):
- **URI & Credentials:** Strictly sourced from `process.env.MONGODB_URI`; no credentials are hardcoded (`src/lib/mongodb.ts:91` only strips accidental `MONGODB_URI=` prefixes and checks placeholder strings `<db_username>`, `YOUR_USERNAME`).
- **Connection & SCRAM Auth:** Uses standard `mongoose.connect(uri, opts)` (`serverSelectionTimeoutMS: 10000`, `maxPoolSize: 10`, `socketTimeoutMS: 45000`) with Atlas `mongodb+srv://` SCRAM authentication (`mongodb@7.9.1`, `mongoose@9.13.7`).
- **Error Sanitization:** `classifyMongoError()` masks embedded credentials (`replace(/\/\/[^@]+@/, '//***:***@')`); public `/api/health/database` logs details server-side and returns only `{ success: false, database: 'disconnected', message: 'Database service unavailable' }` (`503`).
- **Database Isolation & Seeding:** No automatic startup seed scripts or unauthenticated bootstrap routes exist (`ADMIN_REGISTRATION_ENABLED !== 'true'` blocks `/api/admin/register`). Test suites (`tests/*.ts`) were inspected separately and use `@example.invalid` synthetic accounts with cleanup, never modifying existing Superadmin credentials—still, `npm test` **must never** be pointed at the live production `sofisam_admin` database with `.env.local` if production isolation is desired (operator should configure a dedicated dev/test cluster or DB URI if separating local test vs production Atlas clusters).

---

## 6. Resend and Webhook Assessment

Verified in [src/lib/email.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/email.ts), [src/app/api/webhooks/resend/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/webhooks/resend/route.ts), and [src/lib/background.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/background.ts):
- **Server-Side Isolation:** `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET` are referenced strictly in server-side routes/modules.
- **Sender Fallback Behaviour:** `.env.local` currently supplies a public webmail `RESEND_FROM_EMAIL`, so `getSenderEmail()` automatically overrides it with `'SOFISAM <onboarding@resend.dev>'` (verified safe locally, non-viable for production delivery to external recipients).
- **Webhook Verification:** `POST /api/webhooks/resend` reads the unmodified raw request body (`await req.text()`), checks Svix headers (`400` if absent), verifies HMAC signature/timestamp via `new Webhook(webhookSecret).verify(rawBody, ...)` (`401` on failure), enforces idempotency via unique `EmailWebhookEvent.eventId`, and runs `sanitizeWebhookPayload()` / `sanitizeSensitiveUrl()` before persisting webhook payloads or click details (`email.ts` + `tokens.ts`).
- **Background Lifecycle:** Forgot-password, password-reset confirmation, and public enquiry/newsletter emails schedule work through `scheduleBackgroundTask()` using Next.js `after()` after database commits/transactions complete.
- **Resend Production Settings Requiring Manual Verification:** Verify custom sending domain DNS (`SPF`/`DKIM`), set custom-domain `RESEND_FROM_EMAIL`, configure production webhook endpoint (`https://<prod-domain>/api/webhooks/resend`), and disable **Click Tracking** in Resend so single-use invitation/reset URLs are not wrapped through tracking proxies.

---

## 7. CORS, CSRF and HTTP Security Assessment

Verified in [src/lib/cors.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/cors.ts), [src/lib/csrf.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/csrf.ts), [next.config.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/next.config.ts), and [src/middleware.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/middleware.ts):
- **CORS (`src/lib/cors.ts`):** Applied strictly to public submission routes (`/api/public/**` and alias routes `/api/contact`, `/api/enquiries`, `/api/newsletter`). Restricts `Access-Control-Allow-Methods` to `'POST, OPTIONS'`, omits `Access-Control-Allow-Credentials`, sets `Vary: Origin`, and validates `Origin` against explicit `ALLOWED_ORIGINS`. Note: `http://localhost:3000` and `http://localhost:3001` remain in `ALLOWED_ORIGINS` regardless of `NODE_ENV`.
- **CSRF (`src/lib/csrf.ts`):** `verifyAdminCsrf()` excludes `FRONTEND_URL`, rejects `sec-fetch-site: cross-site`, and validates `Origin` or `Referer` against backend host/`NEXT_PUBLIC_APP_URL`/`VERCEL*` URLs on all state-changing admin & auth APIs (`403` on mismatch/missing headers).
- **HTTP Headers (`next.config.ts` & `src/middleware.ts`):** Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, and `X-DNS-Prefetch-Control: off`. Enforces `Strict-Transport-Security: max-age=31536000; includeSubDomains` **only when `NODE_ENV === 'production'`**, and `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` on `/api/admin/:path*`, dashboard routes, and token-bearing auth pages.
- **CSP (`F-L4` Assessment):** No `Content-Security-Policy` header is configured (`Select-String` returned zero matches). Keep deferred for a dedicated post-launch **Report-Only** rollout phase because Next.js hydration inline scripts, inline `style={{ ... }}` attributes in `EnquiryChart.tsx`, `EnquirySummary.tsx`, and `EmailDeliveryHealth.tsx`, and `data:` URI fallback logo in `Sidebar.tsx` require tuned directives/nonces.

---

## 8. Vercel Deployment Configuration Assessment

- **Repository Metadata:** No `vercel.json` or `.vercel/` directory is present; project relies on standard Next.js `16.4.6` App Router Vercel integration (`npm run build` -> `next build`).
- **Node.js Runtime Compatibility:** `mongoose@9.13.7` / `mongodb@7.9.1` require `engines.node >=20.19.0`, and `minimatch@11.0.28` specifies `20 || >=22`. Local workspace runs Node `v22.20.0`. Vercel Project Settings -> Node.js Version MUST be `20.x` (`>=20.19.0`) or `22.x` (recommended).
- **Environment Separation Risks:**
  - `getAppBaseUrl()` (`src/lib/tokens.ts:307-325`) checks `NEXT_PUBLIC_APP_URL` *before* `VERCEL_PROJECT_PRODUCTION_URL` and `VERCEL_URL`. Setting `http://localhost:3000` in Vercel Production or failing to separate Production vs. Preview `NEXT_PUBLIC_APP_URL` / `MONGODB_URI` / `RESEND_WEBHOOK_SECRET` would cause email links or webhooks to target the wrong environment.
  - Note: Local `.env.local` has `MONGODB_URI` targeting `cluster0.mujg0bf.mongodb.net/sofisam_admin`. If that same cluster/DB is also Production, isolate local dev/tests onto a separate database/cluster rather than sharing Production data.
- **Vercel Serverless Execution:** `next/server` `after()` is wired in `src/lib/background.ts` to keep serverless invocations alive for email dispatch; live Vercel `waitUntil` execution remains to be confirmed post-deploy.
- **Framework Notice:** `next build` emits the Next.js 16 informational deprecation warning regarding `middleware.ts` vs `proxy`; non-blocking on `16.4.6`.

---

## 9. Production Readiness Checklist

| Configuration | Required Production State | Verification Source |
|---|---|---|
| `MONGODB_URI` | Production Atlas `sofisam_admin` URI (separate from test/dev) | **Verified from code** (`src/lib/mongodb.ts`); **Requires Vercel dashboard verification** |
| `JWT_SECRET` | Strong `>=32`-char unique production random secret | **Verified from local `.env.local` format** (`len=64`); **Requires Vercel dashboard verification** |
| `RESEND_API_KEY` | Valid server-side live Resend key (`re_...`) | **Verified server-only in code**; **Requires Vercel & Resend dashboard verification** |
| `RESEND_FROM_EMAIL` | Verified custom domain sender (NOT webmail / `onboarding@resend.dev`) | **Local `.env.local` currently triggers webmail fallback**; **Requires Resend DNS + Vercel dashboard configuration** |
| `RESEND_WEBHOOK_SECRET` | Live endpoint `whsec_...` matching production URL | **Verified Svix check in code**; **Requires Resend & Vercel dashboard verification** |
| `ADMIN_REGISTRATION_ENABLED` | `'false'` | **Verified `'false'` in `.env.local` & enforced in `register/route.ts`**; **Requires Vercel dashboard verification** |
| `DISABLE_LOCAL_LOGIN_RATE_LIMIT` | Unset (or `'false'`) | **Verified blocked in prod by code**; **Set `'true'` locally** — **Requires Vercel dashboard verification** |
| `NEXT_PUBLIC_APP_URL` / `FRONTEND_URL` | Exact HTTPS production URLs (non-localhost) | **Requires Vercel dashboard verification** |
| Cookies | `HttpOnly`, `Secure` (`NODE_ENV=production`), `SameSite=Lax`, `Path=/` | **Verified from source code** (`src/lib/auth.ts:144-152`) |
| CORS | Exact approved origins (`POST`, `OPTIONS`, no credentials) | **Verified from source code** (`src/lib/cors.ts`); localhost entries still present |
| CSRF | Origin/Referer + `sec-fetch-site` on admin state-changing APIs | **Verified from source code** (`src/lib/csrf.ts`) |
| HSTS & Security Headers | `HSTS` in prod over HTTPS + `nosniff`, `DENY`, `no-store` | **Verified from source code** (`next.config.ts`, `src/middleware.ts`) |
| Atlas Database Access & Network | Least-privilege DB user, restricted network allowlist, Replica Set for transactions | **Requires MongoDB Atlas dashboard confirmation** |
| Resend Click Tracking | Disabled (`OFF`) for invitation & password-reset emails | **Requires Resend dashboard verification** |
| Node.js Version on Vercel | `20.x` (`>=20.19.0`) or `22.x` (`22.x` recommended) | **Requires Vercel dashboard verification** |

---

## 10. Findings Summary

### Critical / High / Medium
- **None (`0` Critical, `0` High, `0` Medium source/config vulnerabilities).**

### Low (`4`)
1. **CONF-L1 — Local rate-limit bypass active in `.env.local` (`.env.local`, [src/lib/rateLimit.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/rateLimit.ts#L163-L170)):** `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` remains enabled locally. *Impact:* Blocked from activating in Vercel/production by `isLocalLoginRateLimitDisabled()`, but disables brute-force lockout locally and should be removed once local login testing is done.
2. **CONF-L2 — `middleware.ts` does not screen `REPLACE_WITH` placeholder `JWT_SECRET` ([src/middleware.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/middleware.ts#L51-L55)):** Edge middleware verifies signatures using raw `process.env.JWT_SECRET` without rejecting placeholder text, unlike `getJwtSecret()` in `src/lib/auth.ts:69`. *Impact:* Backend APIs still fail closed via `getJwtSecret()`, and local `.env.local` uses a valid 64-char secret.
3. **CONF-L3 — `emails/health` webhook placeholder check misses `whsec_your_` ([src/app/api/admin/emails/health/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/emails/health/route.ts#L19-L21)):** Checks `REPLACE_WITH` only, unlike `getResendClient()` checking both `REPLACE_WITH` and `re_your_`. *Impact:* Reporting-only status could show `active` if `.env.example` text were pasted verbatim; Svix HMAC verification still rejects invalid payloads (`401`).
4. **CONF-L4 — Unconditional localhost origins in public CORS ([src/lib/cors.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/cors.ts#L9-L10)) & omitted CSP ([next.config.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/next.config.ts)):** Public CORS allows `http://localhost:3000`/`3001` in production (safe without `Allow-Credentials`, `POST`/`OPTIONS` only), and CSP remains deferred for a dedicated `Report-Only` rollout phase.

### Informational (`4`)
1. **CONF-I1 — Local `RESEND_FROM_EMAIL` triggers `onboarding@resend.dev` fallback ([src/lib/email.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/email.ts#L35-L48)):** Requires verified custom domain sender before production go-live.
2. **CONF-I2 — `getAppBaseUrl()` prioritizes `NEXT_PUBLIC_APP_URL` ([src/lib/tokens.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts#L307-L325)):** Production and Preview Vercel environments must not inherit localhost `NEXT_PUBLIC_APP_URL`.
3. **CONF-I3 — Production vs Dev/Test Atlas cluster separation:** `.env.local` connects to `cluster0.mujg0bf.mongodb.net/sofisam_admin`; confirm test/local runs do not share live production data once launched.
4. **CONF-I4 — External dashboards unverifiable offline:** Vercel project env scoping, Node version, Atlas IP/user permissions, and Resend DNS/Click Tracking require operator sign-off.

---

## 11. Manual Verification Requirements (Operator Checklist Prior to Go-Live)

1. **Vercel Dashboard:** Confirm Node.js `22.x` (or `20.x >= 20.19.0`); verify Production env vars (`MONGODB_URI`, strong `JWT_SECRET`, `RESEND_API_KEY`, custom-domain `RESEND_FROM_EMAIL`, `RESEND_WEBHOOK_SECRET`, `NEXT_PUBLIC_APP_URL`, `FRONTEND_URL`, `ADMIN_NOTIFICATION_EMAIL`, `ADMIN_REGISTRATION_ENABLED=false`); confirm `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is **absent**; verify Preview environment uses separate/non-prod values.
2. **Resend Dashboard:** Verify custom sending domain (`SPF` & `DKIM`), configure production webhook endpoint (`https://<prod-domain>/api/webhooks/resend`), copy matching `whsec_...` to Vercel Production, and ensure **Click Tracking is OFF**.
3. **MongoDB Atlas:** Confirm `sofisam_admin` runs on a replica set supporting multi-document transactions, confirm dedicated least-privilege DB user credentials (not Admin/Org owner), and verify Network Access rules allow Vercel serverless traffic appropriately.
4. **Post-Deploy Smoke Test:** Verify `curl -I` security headers (`Strict-Transport-Security`, `X-Frame-Options`, `Cache-Control: no-store` on `/api/admin/me`), Superadmin login/logout, test `after()` invitation/reset email arrival, and webhook delivery receipt.

---

## 12. Recommended Remediation Actions

1. **Pre-Deployment Operator Actions (Required before Production Go-Live):**
   - Verify a custom sending domain (`SPF`/`DKIM`) in Resend, set a custom-domain `RESEND_FROM_EMAIL` in Vercel Production (replacing the local webmail address that triggers `onboarding@resend.dev` fallback), and confirm Resend **Click Tracking is OFF**.
   - Set distinct, non-localhost `NEXT_PUBLIC_APP_URL` and `FRONTEND_URL` values in Vercel Production/Preview and leave `DISABLE_LOCAL_LOGIN_RATE_LIMIT` unset in Vercel.
   - Verify `MONGODB_URI` points to the production replica-set cluster using least-privilege credentials, separate from local test runs.
2. **Optional Code Hardening (Non-Blocking, Post-Audit Approval):**
   - Unset/remove `DISABLE_LOCAL_LOGIN_RATE_LIMIT` from local `.env.local` once local login testing is finished.
   - Align `src/middleware.ts:51` with `src/lib/auth.ts:69` by rejecting `REPLACE_WITH` placeholder `JWT_SECRET` strings, and align `src/app/api/admin/emails/health/route.ts:19-21` to reject `whsec_your_` placeholder secrets.
   - Conditionally exclude `http://localhost:3000`/`3001` from `ALLOWED_ORIGINS` in `src/lib/cors.ts` when `NODE_ENV === 'production'`, and plan a future `Report-Only` CSP (`F-L4`) rollout phase.

---

## 13. Confirmation of Read-Only Execution & Validation Summary

- **Zero modifications:** No application source code, `package.json`, `package-lock.json`, `.env*` files, MongoDB Atlas records, or Vercel/Resend deployment settings were altered.
- **Zero external side effects:** No emails were sent, no webhooks triggered, and no Git commits, pushes, merges, or deployments were performed.

| Command | Exit Code | Result |
|---|---|---|
| `git status --short` / `git ls-files '.env*'` / `git check-ignore` | `0` | `.env*` and `.vercel` ignored and untracked; local working tree intact |
| Redacted `.env.local` inspection & secret scan | `0` | 11 env keys verified without exposing values; 0 hardcoded credentials in `src/` |
| `npx tsc --noEmit` | `0` | Zero TypeScript errors |
| `npm run lint` | `0` | ESLint passed cleanly |
| `npm audit` | `0` | `found 0 vulnerabilities` |
| `npm audit --omit=dev` | `0` | `found 0 vulnerabilities` |
