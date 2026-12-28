# SOFISAM Backend — Phase 4.1 Independent Verification Audit

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Audit Type:** Strictly Read-Only Independent Security & Reliability Verification  
**Scope:** Phase 4.1 hardening (`SEC-M1`–`SEC-M4`, `SEC-L1`–`SEC-L6`) & Phases 1–4 security regression  
**Date:** 2026-12-28  

---

## 1. Executive Summary

An independent, read-only source-code, configuration, dependency, and validation review was performed against the Phase 4.1 implementation and earlier Phase 1–4 security controls in `sofisam-backend`.

- **Transactions (`SEC-M1`):** Independently **VERIFIED**. Both `POST /api/admin/accept-invitation` and `POST /api/admin/reset-password` execute token validation, single-use token claim, and `Admin` collection writes atomically within `mongoose.startSession()` + `session.withTransaction()`, with `bcrypt` computed before opening transactions, single `tokenVersion` increment verified, and activity/email side effects executed only post-commit.
- **Low Findings (`SEC-L1` through `SEC-L6`):** All 6 independently **VERIFIED** directly against actual code (`next.config.ts`, `src/middleware.ts`, `src/lib/email.ts`, `src/lib/cors.ts`, `src/lib/validation.ts`, `users/route.ts`, `reconcile/route.ts`).
- **Remaining Edge-Case Findings Identified (`PARTIALLY VERIFIED`):**
  1. **`SEC-M2` (Background Email Reliability):** Code wiring with `after()` from `'next/server'` (`src/lib/background.ts`) is **VERIFIED** in source, while automated unit tests exercise the injected scheduler spy and local fallback (`'outside a request scope'`); true Vercel serverless `waitUntil` lifetime behavior requires live runtime verification (`PARTIALLY VERIFIED`).
  2. **`SEC-M3` (Invitation Resend Concurrency):** Optimistic `resendCount`, 60-second cooldown (`429` + `Retry-After`), expired-invitation blocking (`409`), and non-dispatch on conflict are **VERIFIED**, **EXCEPT** `findOneAndUpdate` uses `lastSentAt: { $lte: cooldownCutoff }` and `resendCount: currentResendCount` (`resend/route.ts:97-103`), which under MongoDB type-bracketing semantics fails to match legacy or partial documents where `lastSentAt` is `null`/omitted (`409 Conflict` false positive) (`PARTIALLY VERIFIED`).
  3. **`SEC-M4` (Webhook Sanitisation):** Top-level `searchParams` and object keys matching `token`, `access_token`, `reset_token`, `invitation_token`, `password_token`, `code` are **VERIFIED** redacted case-insensitively with Svix raw-body verification and `svixId` idempotency intact, **EXCEPT** URL-encoded click-tracking URLs (e.g., Resend `CL0/.../https:%2F%2F...%3Ftoken%3DRAW`) or nested encoded redirect parameters bypass `value.includes('?')` and `parsed.searchParams` (`tokens.ts:31-98`) (`PARTIALLY VERIFIED`).

---

## 2. Overall Audit Verdict

**AUDIT VERDICT: `PASS WITH MINOR RECOMMENDATIONS` (Production Ready with Config & Two Minor Edge-Case Fixes Recommended)**

All critical authentication, authorization, single-Superadmin, transaction atomicity, CSRF, webhook cryptographic verification, rate-limit namespace isolation, and automated regression checks pass without Critical or High vulnerabilities. Addressing the two subtle edge cases uncovered in `SEC-M3` (`null`/missing `lastSentAt` query matching) and `SEC-M4` (percent-encoded / nested URL token stripping) — alongside live Vercel/Resend smoke testing — will close the remaining verification gaps cleanly.

---

## 3. Files & Modules Inspected

- **Phase 4.1 Hardened Core:** `src/lib/auth.ts`, `src/lib/tokens.ts`, `src/lib/background.ts`, `src/lib/email.ts`, `src/lib/cors.ts`, `src/lib/validation.ts`, `src/lib/csrf.ts`, `src/lib/rateLimit.ts`, `src/lib/activityLog.ts`, `src/lib/mongodb.ts`
- **Database Models:** `src/models/Admin.ts`, `src/models/AdminInvitation.ts`, `src/models/AdminPasswordReset.ts`, `src/models/AdminActivityLog.ts`, `src/models/EmailLog.ts`, `src/models/EmailWebhookEvent.ts`, `src/models/Enquiry.ts`, `src/models/NewsletterSubscriber.ts`
- **Routes & Config:** `src/app/api/admin/accept-invitation/route.ts`, `src/app/api/admin/reset-password/route.ts`, `src/app/api/admin/forgot-password/route.ts`, `src/app/api/admin/users/route.ts`, `src/app/api/admin/users/invitations/route.ts`, `src/app/api/admin/users/invitations/[id]/resend/route.ts`, `src/app/api/admin/users/invitations/[id]/revoke/route.ts`, `src/app/api/admin/emails/route.ts`, `src/app/api/admin/emails/reconcile/route.ts`, `src/app/api/admin/enquiries/route.ts`, `src/app/api/admin/newsletter/route.ts`, `src/app/api/webhooks/resend/route.ts`, `src/app/api/public/enquiries/contact/route.ts`, `src/app/api/public/enquiries/private/route.ts`, `src/app/api/public/newsletter/route.ts`, `next.config.ts`, `src/middleware.ts`, `package.json`, `package-lock.json`, `.env.example`
- **Test Suites:** `tests/auth-rbac-session.test.ts`, `tests/phase3-user-management.test.ts`, `tests/phase4-invitations-recovery.test.ts`, `tests/phase4_1-hardening.test.ts`

---

## 4. `SEC-M1` through `SEC-M4` Verification Results

### SEC-M1 — MongoDB Transaction Reliability — **`VERIFIED`**
- **Evidence:**
  - `src/app/api/admin/accept-invitation/route.ts:217-325`: Read-only pre-check runs lines 187–214, `bcrypt.hash` executes lines 217–218 **outside** the transaction, and `dbSession.withTransaction()` (lines 227–299) passes `{ session: dbSession }` / `.session(dbSession)` to `AdminInvitation.findOne`, `Admin.findOne`, `AdminInvitation.findOneAndUpdate`, `newAdmin.save`, and `AdminInvitation.updateOne`. `dbSession.endSession()` executes unconditionally in `finally` (line 314). `recordAdminActivity` executes only post-commit (lines 319–328).
  - `src/app/api/admin/reset-password/route.ts:187-285`: Read-only pre-check runs lines 165–184, `bcrypt.hash` executes lines 187–188, and `dbSession.withTransaction()` (lines 194–253) passes `{ session: dbSession }` to `AdminPasswordReset.findOneAndUpdate`, `Admin.findById`, `updateAdminPasswordWithInvalidation(..., { mustChangePassword: false, session: dbSession })` (`src/lib/auth.ts:390-419`), and `AdminPasswordReset.updateMany` (`_id: { $ne: consumedReset._id }`).
  - `src/models/Admin.ts:180-185`: `pre(['findOneAndUpdate', ...])` verifies `typeof existingInc !== 'number' || existingInc <= 0` before appending `$inc: { tokenVersion: 1 }`, confirming `tokenVersion` increments **exactly once** per password reset (tested `3 -> 4` in `tests/phase4_1-hardening.test.ts:313`).
  - `tests/phase4_1-hardening.test.ts:207-239 & 289-315` ran live Atlas replica-set abort/rollback tests proving aborted writes preserve `status: 'pending'` for both invitation and reset tokens.

### SEC-M2 — Background Email Reliability — **`PARTIALLY VERIFIED`**
- **Evidence:**
  - `src/lib/background.ts:1-34`: Imports `{ after } from 'next/server'`, delegates to `scheduler(runSafely)` (default `after`), logs exceptions via `[Background Task Error] ${label}:`, and catches only `'outside a request scope'` for direct CLI test fallback.
  - Wired outside transactions/post-commit in: `forgot-password/route.ts:103-112`, `reset-password/route.ts:278-285`, `public/enquiries/contact/route.ts:129-148`, `public/enquiries/private/route.ts:129-146`, and `public/newsletter/route.ts:88-90 & 110-112`.
  - Failed dispatches are recorded in `EmailLog` (`status: 'failed'`, `errorMessage`) by `dispatchAndLogEmail()` (`src/lib/email.ts`).
- **Why `PARTIALLY VERIFIED`:** CLI test `tests/phase4_1-hardening.test.ts:323-351` proves `scheduleBackgroundTask` source imports `after` from `'next/server'` and handles callback errors cleanly via an injected scheduler function, **but** live Next.js App Router / Vercel `waitUntil` execution cannot be observed in offline `tsx` CLI tests and requires deployed runtime smoke verification.

### SEC-M3 — Invitation Resend Concurrency — **`PARTIALLY VERIFIED`**
- **Evidence (`src/app/api/admin/users/invitations/[id]/resend/route.ts`):**
  - Superadmin-only (`requireSuperAdmin()`, line 36), CSRF-verified (`verifyAdminCsrf()`, line 31), rejects expired invitations (`expiresAt <= now` -> `409`, lines 62–70), enforces 60s cooldown (`429` + `Retry-After`, lines 73–86), guards `findOneAndUpdate` with `status: 'pending'`, `expiresAt: { $gt: now }`, `resendCount: currentResendCount`, and `lastSentAt: { $lte: cooldownCutoff }` (`409`, lines 97–119), and calls `sendAdminInvitationEmail` only after `updated` succeeds (line 125).
- **Gap Identified (Item 8 — Null / Missing `lastSentAt` or `resendCount`):**
  - Line 73 safely treats null/missing `existing.lastSentAt` as `0` (`elapsedMs >= 60s`), **but** line 102 filters `{ lastSentAt: { $lte: cooldownCutoff } }` (and line 101 filters `{ resendCount: currentResendCount }`). In MongoDB, neither `$lte: Date` nor `0` matches documents where the field is `null` or missing (`$exists: false`), causing `findOneAndUpdate` to return `null` (`409 Conflict`) for any legacy/seeded record lacking `lastSentAt` or `resendCount`. (Normal invitations created via `POST /api/admin/users/invitations` explicitly set both fields, so standard invitations work.)

### SEC-M4 — Webhook Sensitive Data Sanitisation — **`PARTIALLY VERIFIED`**
- **Evidence:**
  - `src/app/api/webhooks/resend/route.ts:75-99`: Svix `wh.verify(rawBody, ...)` verifies the **original raw body** before `JSON.parse`; `EventId` idempotency (`lines 103-112`) remains intact; `sanitizeWebhookPayload` (`tokens.ts:76-105`) sanitizes `eventPayload` and `data` before constructing `EmailWebhookEvent.payload` and pushing `EmailLog.eventHistory`; `sanitizeSensitiveUrl` strips top-level `token`, `access_token`, `reset_token`, `invitation_token`, `password_token`, `code` case-insensitively on `email.clicked` (`lines 190-198`).
- **Gap Identified (Item 4 — URL-Encoded & Nested Redirect URLs):**
  - `sanitizeWebhookPayload` (`tokens.ts:78-85`) checks `value.includes('?') && /(?:token|...)=/i.test(value)` before calling `sanitizeSensitiveUrl`. A Resend click-tracking wrapper URL or percent-encoded nested redirect such as `https://resend-clicks.example/CL0/https:%2F%2Fsofisam.example%2Freset-password%3Ftoken%3DRAW/1` contains `%3Ftoken%3D` rather than literal `?` and `=`, bypassing sanitization cleanly. Similarly, nested encoded redirect parameters (`?next=https%3A%2F%2F...%3Ftoken%3DRAW`) are not decoded/inspected by `parsed.searchParams`.

---

## 5. `SEC-L1` through `SEC-L6` Verification Results

| ID | Status | Source Code Evidence | Verification Notes |
| :--- | :--- | :--- | :--- |
| **SEC-L1** | **VERIFIED** | `src/lib/email.ts:164-259` (`dispatchAndLogEmail`) | Provider send (`lines 166-229`) and post-send `EmailLog.findByIdAndUpdate` (`lines 232-257`) are in separate `try/catch` blocks; Resend errors still return `{ success: false }`, whereas post-send DB errors log cleanly and return `{ success: true, resendEmailId }`. |
| **SEC-L2** | **VERIFIED** | `src/app/api/admin/users/route.ts:121-143` (`GET`) | Keeps `populate('targetId', 'name email')` for `Admin` targets and falls back to `metadata.targetEmail` for `targetName` / `targetEmail` when `target` populates `null` on invitation activity events. |
| **SEC-L3** | **VERIFIED** | `src/app/api/admin/emails/reconcile/route.ts:32-38` (`POST`) | Logs full error server-side (`console.error`) and returns fixed message `'Failed to reconcile email logs. Please try again later.'` with status `500`. |
| **SEC-L4** | **VERIFIED** | `src/lib/validation.ts:173-195` (`parsePaginationParams`), `emails/route.ts:22-25`, `enquiries/route.ts:21-24`, `newsletter/route.ts:18-21` | `Number.parseInt` + `Number.isFinite` defaults invalid, `0`, negative, and `NaN` inputs to `page: 1` / `defaultLimit: 10` and clamps `limit <= 100`. |
| **SEC-L5** | **VERIFIED** | `src/lib/cors.ts:13-29` (`getCorsHeaders`, `handleCorsPreflight`) | Removes `Access-Control-Allow-Credentials`, restricts methods to `POST, OPTIONS`, adds `Vary: Origin`, and checks exact `ALLOWED_ORIGINS` without `*` reflection. Verified unused by any authenticated `/api/admin/**` route. |
| **SEC-L6** | **VERIFIED** | `next.config.ts:1-67`, `src/middleware.ts:8-90` | Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`; adds `Strict-Transport-Security` strictly when `NODE_ENV === 'production'`; sets `Cache-Control: no-store` only on admin APIs, dashboard paths, and token-bearing auth pages (`/accept-invitation`, `/reset-password`, `/change-password`), preserving static caching and UI assets. |

---

## 6. Earlier-Phase Security Regression Results

All Phase 1–4 security controls were inspected in source and verified via regression suites:

- **Centralised Guards & Superadmin Boundaries (`src/lib/auth.ts`, `Admin.ts`):** `VERIFIED` — `requireAdmin()`, `requireRole()`, `requireSuperAdmin()` perform MongoDB-authoritative checks; `mustChangePassword: true` enforces `403` except `/change-password`; partial unique index enforces single `super_admin`; `AdminSchema` hooks block `replaceOne`/`findOneAndReplace`/pipeline updates and force `tokenVersion` bumps.
- **Session, Password & Activation Lifecycle (`auth.ts`, `login/route.ts`, `logout/route.ts`, `change-password/route.ts`, `status/route.ts`):** `VERIFIED` — HS256 JWT + expiry + `tokenVersion` + `passwordChangedAt` checks intact; HTTP-only cookie settings preserved (`httpOnly: true`, `sameSite: 'lax'`, `secure: NODE_ENV === 'production'`); `bcryptjs` cost `12` with dummy timing comparison preserved; `lastLoginAt` saves cleanly without double-bumping `tokenVersion`.
- **CSRF, Rate Limiting & Local Bypass (`csrf.ts`, `rateLimit.ts`):** `VERIFIED` — `verifyAdminCsrf()` excludes `FRONTEND_URL` and rejects cross-site/missing Origin on mutations; scopes cleanly namespaced (`admin_login_ip`, `admin_register_ip`, `public_*`); `isLocalLoginRateLimitDisabled()` requires `NODE_ENV === 'development' && !process.env.VERCEL && !process.env.VERCEL_ENV`.
- **One-Time Tokens, Expiry, Generic Recovery & Dashboard Protection:** `VERIFIED` — SHA-256 `tokenHash` only in DB, `expiresAt > now` enforced on every query, generic HTTP `200` on `/forgot-password`, protected prefixes (`/dashboard`, `/enquiries`, `/newsletter`, `/emails`, `/users`, `/settings`, `/change-password`) gated in `middleware.ts` + `DashboardLayout.tsx` + API guards, secrets absent from `next.config` client exposure.

---

## 7. Transaction & Concurrency Analysis

- **Multi-Document Atomicity:** `accept-invitation` and `reset-password` use `mongoose.startSession()` + `session.withTransaction()` cleanly, passing `session` to all reads and writes. `bcrypt.hash` is executed outside transactions, keeping lock hold times short.
- **Retry Safety (`withTransaction`):** Only idempotent/rollback-protected MongoDB reads and writes execute inside the transaction callback; `recordAdminActivity` and `scheduleBackgroundTask` sit strictly outside/post-commit, preventing duplicate audit logs or duplicate emails upon WiredTiger `TransientTransactionError` retries.
- **Resend Concurrency:** Works cleanly for standard invitations with populated `lastSentAt` and `resendCount`; legacy null/missing fields hit `SEC-M3`'s filter caveat.

---

## 8. Background Email Reliability Analysis

- Moving unawaited Promises into `scheduleBackgroundTask()` (`after()` from `'next/server'`) eliminates post-response serverless freeze issues in `forgot-password`, `reset-password`, and all three public form handlers at the code level.
- Locally in CLI test runners, `after()` throws `'outside a request scope'` and intentionally runs the fallback promise, meaning live `after()` execution inside Vercel's edge/serverless runtime must still be confirmed on a deployed preview/production smoke test.

---

## 9. Webhook Token Sanitisation Analysis

- Raw webhook signatures (`wh.verify(rawBody, headers)`) are verified prior to sanitization, preserving Svix security.
- Top-level sensitive keys and plain query strings (`?token=...`) are sanitized consistently across `EmailWebhookEvent.payload`, `EmailLog.eventHistory`, and `EmailLog.events.details`.
- Remaining encoded-URL exposure vector (`SEC-M4` gap): Percent-encoded tracking wrappers (`%3Ftoken%3D`) or nested redirect params (`?next=https%3A%2F%2F...%3Ftoken%3D...`) bypass both `value.includes('?')` in `sanitizeWebhookPayload` and top-level `searchParams` in `sanitizeSensitiveUrl`. Mitigation in production requires both keeping Resend Click Tracking disabled and enhancing URL sanitization in a small patch if click tracking is ever enabled.

---

## 10. Dependency & Environment Review

Locked versions verified in `package-lock.json` (no packages altered):

- **Runtime Dependencies:** `next@16.4.6`, `react@19.3.0`, `mongoose@9.12.2` -> `mongodb@7.8.0`, `jose@6.2.17`, `bcryptjs@3.0.3`, `resend@6.38.1`, `svix@2.10.0`.
  - **MongoDB Advisory (`GHSA-c5cf-gf4q-92vj`, Moderate):** Affects `mongodb >=6.7.0 <7.9.0` via `mongoose@9.12.2` (OIDC `ENVIRONMENT` confusion). Vulnerable OIDC authentication path is **unused** by SOFISAM (`MONGODB_URI` uses standard Atlas SCRAM credentials); upgradable via `npm audit fix` (`mongodb >=7.9.0`).
- **Development-Only Dependencies:**
  - `cross-spawn@7.0.6` *(via `eslint`)*: Critical Windows batch/command injection (`GHSA-ghv9-86vm-4v8m` et al.) — **dev-only** linter dependency, not shipped in Next.js production bundles.
  - `minimatch@11.0.9` *(via `@typescript-eslint/typescript-estree`)* / `3.1.5`: Low matcher-cache advisory — **dev-only** linter dependency.
- **Environment & Secret Separation (`.env.example` / code inspection):** No secrets exposed in `src/app`, `src/components`, or client bundles. `.env.local` dev flag `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is strictly blocked outside local dev; `RESEND_FROM_EMAIL` still relies on local sandbox fallback (`onboarding@resend.dev`) until production custom domain DNS is verified.

---

## 11. Automated Validation Results

Executed cleanly in read-only mode on the unmodified workspace:

| Command | Exit Code | Status | Observed Output |
| :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| `npm run lint` | `0` | **PASS** | ESLint exited `0` (zero errors, zero warnings) |
| `npm test` | `0` | **PASS** | `tests/auth-rbac-session.test.ts` (`12/12 passed`), `tests/phase3-user-management.test.ts` (passed), `tests/phase4-invitations-recovery.test.ts` (passed), `tests/phase4_1-hardening.test.ts` (passed; Resend mocked in-process, synthetic DB docs deleted in `finally`) |
| `npm run build` | `0` | **PASS** | Next.js `16.4.6` (Turbopack) built all 22 static/dynamic routes (existing Next.js notice on `middleware` vs `proxy` convention only) |
| `npm audit --omit=dev` | `1` | **REPORTED** | 2 moderate runtime advisories (`mongodb@7.8.0` via `mongoose@9.12.2` — unused OIDC path) |
| `npm audit` | `1` | **REPORTED** | 4 advisories (2 moderate runtime + `cross-spawn` critical & `minimatch` low in devDependencies) |

---

## 12. Remaining Limitations

1. Legacy/partial `AdminInvitation` rows with `lastSentAt: null`/missing or missing `resendCount` will trigger a false `409 Conflict` in `POST /resend` (`SEC-M3` gap).
2. Percent-encoded URLs (`%3Ftoken%3D...`) and nested encoded URL parameters bypass `sanitizeWebhookPayload` / `sanitizeSensitiveUrl` if Resend Click Tracking is turned on (`SEC-M4` gap).
3. Live Next.js/Vercel `after()` runtime execution, real Resend custom-domain email delivery, and browser E2E UI verification are not directly testable in offline CLI runs.

---

## 13. Production-Readiness Assessment

`sofisam-backend` has **no Critical or High security vulnerabilities** and passes all static analysis, regression security suites (`auth-rbac-session`, `phase3-user-management`, `phase4-invitations-recovery`, `phase4_1-hardening`), and production build checks cleanly. Once `SEC-M3`'s null-`lastSentAt` query edge case and `SEC-M4`'s encoded-URL edge case are optionally patched (or Resend click tracking confirmed disabled) and production Resend custom domain / Vercel env vars are configured, the backend is ready for production deployment.

---

## 14. Exact Recommended Next Actions

1. **Before Production Deployment (Recommended Small Patch upon Approval):**
   - Update `src/app/api/admin/users/invitations/[id]/resend/route.ts` `findOneAndUpdate` filter to handle missing/`null` `lastSentAt` (`$or: [{ lastSentAt: { $lte: cooldownCutoff } }, { lastSentAt: null }, { lastSentAt: { $exists: false } }]`) and missing `resendCount` (`currentResendCount === 0 ? { $in: [0, null] } : currentResendCount`).
   - Enhance `sanitizeSensitiveUrl()` and `sanitizeWebhookPayload()` in `src/lib/tokens.ts` to decode/inspect percent-encoded `%3F...%3D` strings and nested URL parameter values cleanly.
2. **Production Infrastructure Setup:**
   - Verify Resend custom sending domain (`SPF`/`DKIM`), set verified `RESEND_FROM_EMAIL`, confirm **Click Tracking is disabled** in Resend, confirm `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is unset in Vercel, and set `ADMIN_REGISTRATION_ENABLED=false`.
   - Optionally approve running `npm audit fix` to bump `mongodb >=7.9.0`.
3. **Post-Deployment Smoke Test:**
   - Test one Admin invitation (create, cooldown check, resend, accept, login), one forgot/reset password flow (verifying `after()` delivery and pre-reset JWT `401` invalidation), and confirm security headers via `curl -I`.

---

*End of strictly read-only Phase 4.1 Independent Verification Audit. No source files, `.env` configs, dependencies, or database records were modified, and no commits, pushes, or deployments occurred.*
