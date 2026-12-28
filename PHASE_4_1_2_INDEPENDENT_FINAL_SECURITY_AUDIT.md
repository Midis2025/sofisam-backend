# SOFISAM Backend — Phase 4.1.2 Independent Final Security & Production-Readiness Audit

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Phase:** Phase 4.1.2 — Independent Final Verification Audit (Phases 1, 2, 2.1, 3, 4, 4.1, 4.1.1)  
**Audit Type:** Strictly Read-Only  
**Date:** 2026-12-28  

---

## 1. Executive Summary

An independent, strictly read-only security and production-readiness audit was conducted across the complete `sofisam-backend` codebase following completion of Phases 1 through 4.1.1. All authentication mechanisms, session invalidation paths, RBAC guards, MongoDB schemas/transactions, invitation resend concurrency semantics (`SEC-M3`), multi-layer URL/webhook sanitisation (`SEC-M4`), Svix webhook checks, CSRF/CORS controls, rate limiting, email/background tasks, security headers, dependencies, frontend authorization wrappers, and all 5 automated test suites were inspected directly from source code.

**Summary Conclusion:** Zero **Critical**, zero **High**, and zero unmitigated **Medium** code vulnerabilities remain. Authentication, single-Superadmin enforcement, server-side RBAC, MongoDB transaction boundaries, resend compare-and-swap semantics, bounded recursive URL/webhook sanitisation, and regression validations are sound. Four **Low** defense-in-depth hardening observations and two **Operational / Runtime Verification** prerequisites (custom Resend domain DNS + live Vercel `after()` smoke verification) are documented clearly.

---

## 2. Audit Scope

Reviewed every architectural layer across Phases 1–4.1.1:
- Authentication & session lifecycle (`src/lib/auth.ts`, `login/route.ts`, `logout/route.ts`, `me/route.ts`, `register/route.ts`, `change-password/route.ts`)
- RBAC & user/invitation management (`src/middleware.ts`, `src/models/*`, `src/app/api/admin/users/**`)
- Invitations, activation & password recovery (`accept-invitation/route.ts`, `forgot-password/route.ts`, `reset-password/route.ts`, `src/lib/tokens.ts`, `src/lib/background.ts`)
- Webhooks & email infrastructure (`src/app/api/webhooks/resend/route.ts`, `src/lib/email.ts`, `src/lib/email-templates/*`, `src/lib/email-reconciliation.ts`, `src/app/api/admin/emails/**`)
- CSRF, CORS, rate limiting & validation (`src/lib/csrf.ts`, `src/lib/cors.ts`, `src/lib/rateLimit.ts`, `src/lib/validation.ts`)
- Dashboard UI, headers, env config & dependencies (`next.config.ts`, `src/app/(dashboard)/*`, `src/app/(auth)/*`, `src/components/*`, `package.json`, `package-lock.json`, `.env.example`, `tests/*`)

---

## 3. Initial Git & Repository Status

- **Directory:** `C:\Users\pc\Desktop\soifsam-backend\sofisam-backend`
- **Active Git Branch:** `main` (tracking `origin/main`)
- **Working Tree State (`git status --short`):** Uncommitted local Phase 1–4.1.1 changes across `42` modified tracked files (`1,765` insertions, `470` deletions) plus untracked Phase 2–4.1.1 modules, reports, and `tests/`. Zero commits, zero pushes, zero merges, and all pre-existing user changes remain intact.

---

## 4. Authentication & Session Findings

- **Password Hashing & Timing Protection (`src/app/api/admin/login/route.ts:19-20, 86-96`):** Uses `bcryptjs` cost factor `12`. When email lookup returns `null`, runs `bcrypt.compare(password, DUMMY_PASSWORD_HASH)` using a valid `$2b$12$` hash and returns identical HTTP `401` (`'Invalid email or password.'`) to mitigate account-enumeration timing differences.
- **JWT Signing, Algorithm & Validation (`src/lib/auth.ts:68-107`):** Restricted exclusively to `'HS256'` (`setProtectedHeader({ alg: 'HS256' })`, `jwtVerify(token, secret, { algorithms: ['HS256'] })`) with 7-day expiry (`SESSION_DURATION = 7 * 24 * 60 * 60`). Rejects missing/placeholder `JWT_SECRET`, invalid ObjectId `adminId`, or non-integer/negative `tokenVersion`.
- **Database-Authoritative Session Resolution (`src/lib/auth.ts:173-233`):** `resolveCurrentAdminSession()` queries MongoDB (`Admin.findById`) checking record existence, `isActive === true`, valid role in `['super_admin', 'admin']`, `session.tokenVersion === dbTokenVersion`, and `session.iat >= floor(passwordChangedAt / 1000)`. `db_unavailable` returns `503` on `/api/admin/me` without clearing valid cookies (`me/route.ts:11-18`) and `401` fail-closed on protected APIs (`requireAdmin()`, `auth.ts:249-261`).
- **Cookie Security (`src/lib/auth.ts:138-145`):** `sofisam_admin_session` is set with `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`, `maxAge: SESSION_DURATION`, and `secure: process.env.NODE_ENV === 'production'`.
- **Session Invalidation Hooks (`src/models/Admin.ts:115-193`):** Both `.save()` and query updates (`findOneAndUpdate`, `updateOne`, `updateMany`) automatically increment `tokenVersion` when `passwordHash`, `role`, or `isActive` change (preventing double increment when `auth.ts` helpers already pass `$inc: { tokenVersion: 1 }`), while blocking `replaceOne`, `findOneAndReplace`, and aggregation pipeline updates. `logout/route.ts:23-41` increments `tokenVersion` when a valid session exists and clears the cookie even on DB outage.
- **Minor Observation (`SEC-L4` below):** Malformed non-JSON payloads in `login/route.ts:74`, `register/route.ts:66`, and `public/*` routes hit generic `catch` -> `500` instead of returning `400` via `.catch(() => null)`.

---

## 5. RBAC Findings

- **Superadmin Enforcement (`src/lib/auth.ts:266-277`, `src/models/Admin.ts:95-103`):** Partial unique index `{ role: 1 }` (`role: 'super_admin'`) prevents creation of a second Superadmin at the database layer. `ADMIN_REGISTRATION_ENABLED !== 'true'` closes `/api/admin/register` (`register/route.ts:29-34, 57-62`).
- **Server-Side Authorization Across Routes:**
  - `super_admin`-only (`requireSuperAdmin()`): `/api/admin/users/**`, `/api/admin/users/invitations/**`, `/api/admin/emails/**`, `/api/admin/email-logs/**`.
  - Authenticated `admin` / `super_admin` (`requireAdmin()`): `/api/admin/dashboard/**`, `/api/admin/enquiries/**`, `/api/admin/newsletter/**` (requiring `!mustChangePassword`, returning `403 PASSWORD_CHANGE_REQUIRED` otherwise).
  - Profile/password mutations (`users/[id]/route.ts`, `status/route.ts`, `users/[id]/reset-password/route.ts`, `invitations/route.ts`, `accept-invitation/route.ts`) explicitly reject client-supplied `role` (`403`) and security fields (`400`) and block modifying any `super_admin` target or calling `status` on self (`target._id.toString() === superAdmin._id`).
- **Confirmed:** Zero privilege escalation, zero client-only authorization bypasses, and zero IDOR issues identified across route handlers.

---

## 6. Invitation & Password Recovery Findings

- **Token Generation & Storage (`src/lib/tokens.ts:10-21`, `AdminInvitation.ts:36-41, 90-98`, `AdminPasswordReset.ts:31-63`):** Uses 256-bit CSPRNG (`crypto.randomBytes(32).toString('base64url')`), stores only 64-char SHA-256 hex digest `tokenHash` (unique index), strips `tokenHash` in `toJSON`, excludes `-tokenHash` on queries, enforces `expiresAt > now` server-side alongside TTL indexes, and sanitizes audit metadata in `src/lib/activityLog.ts:4-37`.
- **Generic Forgot Password (`forgot-password/route.ts:23-125`):** Always returns identical `200` `GENERIC_SUCCESS_MESSAGE` regardless of account existence or active state; deactivated targets never generate reset tokens (`lines 79-81`) and are also rejected in `GET`/`POST /api/admin/reset-password`.
- **Transactions (`accept-invitation/route.ts:217-325`, `reset-password/route.ts:187-285`):**
  - `bcrypt.hash(..., 12)` executes **before** opening `mongoose.startSession()`.
  - `dbSession.withTransaction()` binds `dbSession` to every invitation claim, `Admin` existence check, `newAdmin.save`, `acceptedAdminId` update, `AdminPasswordReset` claim, `updateAdminPasswordWithInvalidation`, and sibling `AdminPasswordReset.updateMany` invalidation.
  - `dbSession.endSession()` executes unconditionally in `finally`.
  - Audit logging (`recordAdminActivity`) and background confirmation email (`scheduleBackgroundTask`) execute strictly **post-commit**, preventing duplicate side effects during WiredTiger transaction retries.

---

## 7. `SEC-M3` Independent Verification (`resend/route.ts`)

Direct verification of `src/app/api/admin/users/invitations/[id]/resend/route.ts` (lines 28–165):
1. **Access & State Pre-Checks (`lines 29-70`):** Enforces `verifyAdminCsrf()` + `requireSuperAdmin()`; rejects `status !== 'pending'` (`409`) and `expiresAt <= now` (`409`, syncing `status: 'expired'`).
2. **Legacy `lastSentAt` Handling (`lines 72-88`):** `parsedLastSent` guards null/missing/`NaN`; valid timestamps within `60_000ms` return `429` + `Retry-After` without touching DB or sending mail. Null/missing timestamps bypass cooldown cleanly.
3. **Counter Normalisation (`lines 98-103`):** Missing, `null`, negative, or non-finite `resendCount` normalizes cleanly to base `0`; `nextResendCount = normalizedResendCount + 1`.
4. **MongoDB Atomic Filter (`lines 106-143`):** Combines `resendCountFilter` (`{ $or: [{ resendCount: 0 }, { resendCount: null }, { resendCount: { $exists: false } }] }` when base `0`; exact integer equality when `> 0`) and `lastSentFilter` via explicit top-level `$and`, alongside `status: 'pending'` and `expiresAt: { $gt: now }`.
5. **Safe Atomic Write (`lines 136-143`):** Writes `$set: { tokenHash, expiresAt, lastSentAt: now, resendCount: nextResendCount }` rather than `$inc` (eliminating BSON `null` Error Code `14`). Concurrent winner sets `lastSentAt: now` and `resendCount >= 1`, forcing any simultaneous request to miss the filter and receive `409` cleanly without dispatching email.

**Status: `VERIFIED`** (Notice: if `sendAdminInvitationEmail` fails provider-side after commit, `emailSent: false` + `emailWarning` are returned while keeping the rotated `tokenHash` active and cooldown intact for 60s.)

---

## 8. `SEC-M4` Independent Verification (`tokens.ts` & `webhooks/resend/route.ts`)

Direct verification of `src/lib/tokens.ts` (lines 23–230) and `src/app/api/webhooks/resend/route.ts` (lines 75–240):
1. **Svix Raw-Body Verification (`webhooks/resend/route.ts:75-87`):** `wh.verify(rawBody, headers)` validates cryptographic HMAC-SHA256 signatures & timestamps directly against the raw unparsed request string **before** `JSON.parse` or sanitisation.
2. **Pre-Persistence Sanitisation (`webhooks/resend/route.ts:94-99, 198-206, 229-240`):** `sanitizeWebhookPayload(eventPayload)` and `sanitizeWebhookPayload(rawData)` strip sensitive keys and URL tokens across `EmailWebhookEvent.payload`, `EmailLog.eventHistory.data`, and `EmailLog.events.details` (`email.clicked` calls `sanitizeSensitiveUrl(data.click.link)`).
3. **Parameter & Encoding Coverage:** `isSensitiveKey` matches `token`, `access_token`, `refresh_token`, `reset_token`/`resetToken`, `invitation_token`/`invitationToken`, `password_token`/`passwordToken`, `code`, `password`, `secret`, `authorization`, and `api_key`/`apiKey` case-insensitively across query params, percent-encoded strings, Resend `CL0/...` wrapper paths, nested redirect params, fragments (`#token=...`), arrays, and nested objects.
4. **Decoding-Depth Boundary (`MAX_URL_DECODE_DEPTH = 3`, `tokens.ts:44, 96-106`):**
   - Whole-string decoding runs only when `!hasProtocol`, avoiding wrapper path/query merging.
   - `safeDecodePercentSequences` decodes valid `%XX` segments safely around malformed `%ZZ` sequences without throwing.
   - At `depth >= 3`, if `ENCODED_TOKEN_MARKER_PATTERN`, `looksUrlOrQueryLike && SENSITIVE_TEXT_PATTERN`, or `/%[0-9A-Fa-f]{2}/.test(trimmed) && SENSITIVE_TEXT_PATTERN.test(trimmed)` holds, `sanitizeSensitiveUrl` fails closed returning `'[REDACTED]'`.
5. **Minor Edge Cases Noted (`Low`):**
   - **Query-less bare key-value string (`tokens.ts:116-168`):** If a raw non-URL string like `'token=SYNTH_SECRET&a=1'` (lacking scheme, `?`, `#`, and `%`) matches `looksUrlOrQueryLike` via `ENCODED_TOKEN_MARKER_PATTERN`, `new URL('token=SYNTH_SECRET&a=1', 'https://placeholder.local')` treats it as pathname rather than query string and returns it unchanged. Standard HTTP click URLs always carry scheme/`?`/`%3F`, so practical Resend impact is minimal.
   - **Unbounded JSON object nesting in `sanitizeWebhookPayload` (`tokens.ts:216-238`):** URL decoding depth is bounded to `3`, whereas recursive object/array traversal has no explicit object-depth cap (mitigated in practice because webhooks require a valid Svix signature from Resend).

**Status: `VERIFIED` (with 2 minor Low edge-case observations documented)**

---

## 9. Webhook Security Findings

- Svix signature verification (`webhooks/resend/route.ts:55-87`) rejects missing Svix headers (`400`) and invalid/expired signatures (`401`).
- Event deduplication (`EmailWebhookEvent.findOne({ eventId: svixId })` + `unique: true` schema index on `eventId`) prevents replay/duplicate updates cleanly.
- Out-of-order event state transitions (`STATUS_PRIORITY`) ensure delayed/sent webhooks never downgrade `delivered`, `bounced`, `failed`, or `opened`.
- Missing `RESEND_WEBHOOK_SECRET` returns `500` without processing; MongoDB outage returns `503`.

---

## 10. CSRF & CORS Findings

- **CSRF (`src/lib/csrf.ts:19-109`):** `verifyAdminCsrf()` deliberately omits `FRONTEND_URL` from `getAllowedAdminOrigins()`, blocks `sec-fetch-site: cross-site`, and validates `Origin` or `Referer` against backend host/env URLs on all state-changing (`POST`, `PATCH`, `DELETE`) admin & public-auth routes (`login`, `logout`, `register`, `change-password`, `users/**`, `invitations/**`, `accept-invitation`, `forgot-password`, `reset-password`, `emails/reconcile`, `emails/test-contact`, `enquiries/[id]`, `newsletter/[id]`).
- **CORS (`src/lib/cors.ts:1-29`):** Used exclusively by `/api/public/**` (and legacy `/api/contact`, `/api/enquiries`, `/api/newsletter`). Restricts `Access-Control-Allow-Origin` to `ALLOWED_ORIGINS` (never `*`), omits `Access-Control-Allow-Credentials`, limits `Access-Control-Allow-Methods` to `'POST, OPTIONS'`, and emits `'Vary': 'Origin'`.
- **Method Separation:** Next.js App Router only exports intended HTTP methods per `route.ts`, returning automatic `405` on unsupported methods.

---

## 11. Rate Limiting & IP Handling

- **Namespacing & Storage (`src/lib/rateLimit.ts:44-63, 148-261`):** Scopes `admin_login_ip`, `admin_register_ip`, `public_cnt`, `public_enq`, `public_news`, `public_invite_ip`, `public_forgot_ip`, and `public_reset_ip` are isolated with `MAX_ATTEMPTS = 5`, `WINDOW_MS = 15 * 60 * 1000`, and MongoDB TTL auto-expiry (`expires: 0`) plus in-memory fallback. All checked routes connect to MongoDB *before* `checkRateLimit()`.
- **IP Extraction (`src/lib/rateLimit.ts:65-142`):** Validates IPv4/IPv6 with `node:net` `isIP()`, strips ports/IPv4-mapped prefixes, prioritizes `x-vercel-forwarded-for` (rightmost valid) on Vercel, normalizes `x-real-ip` / rightmost `x-forwarded-for`, and falls back malformed headers into `'unknown'`.
- **Local Bypass Guard (`src/lib/rateLimit.ts:164-171`):** `isLocalLoginRateLimitDisabled()` requires `NODE_ENV === 'development' && !process.env.VERCEL && !process.env.VERCEL_ENV && process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT === 'true'`, making production activation impossible.

---

## 12. Database Security Findings

- Unique/partial indexes verified: `Admin.email` (`unique`), `Admin.role` partial unique (`role: 'super_admin'`), `AdminInvitation.tokenHash` (`unique`), `AdminInvitation.email` partial unique (`status: 'pending'`) + `{ email: 1, status: 1 }`, `AdminPasswordReset.tokenHash` (`unique`), `EmailWebhookEvent.eventId` (`unique`), `EmailLog.resendEmailId` (`unique, sparse`), `Enquiry.enquiryReference` (`unique`), `NewsletterSubscriber.email` (`unique`).
- Searches escape RegExp metacharacters (`replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')`), ObjectIds validate via `mongoose.Types.ObjectId.isValid()`, pagination is bounded cleanly by `parsePaginationParams()` (`limit <= 100`), and raw user JSON objects are never passed directly into Mongoose update/filter objects (`zod` schemas strip unapproved keys).

---

## 13. Email & Background Task Findings

- **Templates & Injection (`src/lib/email-templates/*`):** HTML entities escaped via `escapeHtml()`; `inviteAdminSchema`/`forgotPasswordSchema`/`resend` validate email via Zod; Resend transmits JSON over HTTPS (avoiding raw SMTP header injection).
- **Provider Separation (`src/lib/email.ts:164-259`):** `dispatchAndLogEmail()` cleanly separates Resend transmission from post-send `EmailLog` DB updates so DB hiccups never misreport a sent email as failed.
- **Background Scheduling (`src/lib/background.ts`):** Uses `after()` from `'next/server'`; forgot-password/reset-password/public routes schedule tasks outside transactions. Live Vercel `waitUntil` survival requires deployed runtime testing (`SEC-M2` runtime caveat).
- **Sender Sandbox Note:** `.env.local` sets a `@gmail.com` `RESEND_FROM_EMAIL`, triggering `getSenderEmail()` fallback `'SOFISAM <onboarding@resend.dev>'` until production custom-domain DNS is verified in Resend.

---

## 14. Security Headers & Environment Configuration

- **`next.config.ts:1-67` & `src/middleware.ts:8-90`:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, `X-DNS-Prefetch-Control: off` set on `/:path*` and middleware responses.
- **Production-Only HSTS:** `Strict-Transport-Security: max-age=31536000; includeSubDomains` applied strictly when `NODE_ENV === 'production'`.
- **`Cache-Control: no-store`:** Applied on `/api/admin/:path*`, `/accept-invitation`, `/reset-password`, `/change-password`, and dashboard routes without disabling caching on public static assets.
- **CSP Intentionally Omitted (`Low`):** No `Content-Security-Policy` header is set so Next.js inline hydration, Tailwind v4 styles, `recharts`, and external brand CDN logos render cleanly.

---

## 15. Dependency Security Findings

Verified from `package.json` & `package-lock.json` (`npm audit` read-only):

| Package | Installed Version | Severity | Dependency Path | Exposed Code Path Used? | Fix / Recommendation | Blocks Prod? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `mongodb` (via `mongoose@9.12.2`) | `7.8.0` | **Moderate** (`GHSA-c5cf-gf4q-92vj`) | Direct runtime (`mongoose` -> `mongodb`) | **No** — OIDC `ENVIRONMENT` confusion affects OIDC auth; SOFISAM connects with Atlas SCRAM `mongodb+srv://` credentials. | Upgradable (`mongodb >=7.9.0`) via approved `npm audit fix`. | No |
| `cross-spawn` | `7.0.6` | **Critical** (`GHSA-ghv9-86vm-4v8m` et al.) | Dev-only (`eslint@9.39.5` -> `cross-spawn`) | **No** — ESLint dev tool; not bundled into Next.js server/client runtime. | Upgradable via approved `npm audit fix`. | No |
| `minimatch` | `11.0.9` / `3.1.5` | **Low** (`GHSA-3924-r96c-gp9w`) | Dev-only (`@typescript-eslint/typescript-estree`, `eslint`) | **No** — Linter dev dependency only. | Upgradable via approved `npm audit fix`. | No |

---

## 16. Frontend Security Findings

- **Auth & Role Boundaries (`DashboardLayout.tsx:31-125`, `Sidebar.tsx:48-55`, `users/page.tsx:597-609`, `emails/page.tsx:13-17`):** Protected pages are gated by Edge `middleware.ts` redirect (`/login?redirect=...`) plus `DashboardLayout` polling `GET /api/admin/me`, redirecting to `/change-password` when `mustChangePassword: true` and hiding restricted UI before authentication resolves. Restricted pages (`/emails`, `/users`) also wrap in `requiredRole="super_admin"` and every backing API independently enforces `requireSuperAdmin()` (`403`).
- **Error & Token Handling:** React JSX escapes all rendered user inputs (`EmailDetailModal`, `EnquiryDetails`); reset/invitation pages fetch token status with `cache: 'no-store'` and never reflect tokens in client error banners.

---

## 17. Test Coverage Assessment

All 5 automated suites were inspected and verified safe (mocking `next/headers` cookies and `Emails.prototype.send`, running transactions & reads against isolated synthetic `@example.invalid` records on local/Atlas test DB, and cleaning up created records in `finally`):
- `auth-rbac-session.test.ts`: Real JWT, expiry, `tokenVersion`, deactivation, `Admin` hook coverage, timing dummy compare, proxy IP, health sanitization, public cold-start rate limits (12 assertions + Phase 2.1 checks).
- `phase3-user-management.test.ts`: Superadmin vs Admin RBAC, escalation blocks, password change rotation, activity logging.
- `phase4-invitations-recovery.test.ts`: CSPRNG/SHA-256, concurrent activation (`Promise.all` `[201, 400]`), generic forgot-password parity, reset session invalidation, activity logs.
- `phase4_1-hardening.test.ts`: Real MongoDB Atlas replica-set rollback tests (`Admin.prototype.save` / `Admin.findByIdAndUpdate` injected exceptions), `after()` scheduler spy verification, webhook Svix verification & idempotency, `SEC-L1`–`SEC-L6` assertions.
- `phase4_1_1-security-hardening.test.ts`: Real MongoDB unset/null legacy invitation concurrency (`Promise.all` `[200, 409]`), all `SEC-M4` encoded/nested/boundary test cases + Svix tampering rejection (`401`).

**Honest Coverage Limitations:** Resend API HTTP delivery and Vercel serverless `after()` persistence cannot be tested offline without live deployment; no headless browser E2E test runs against React UI forms.

---

## 18. Commands Executed & Exact Results

| Command | Exit Code | Status | Observed Result |
| :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| `npm run lint` | `0` | **PASS** | ESLint exited `0` (zero errors/warnings) |
| `npm test` | `0` | **PASS** | All 5 suites passed sequentially (`12/12` auth + Phase 3 + Phase 4 + Phase 4.1 + Phase 4.1.1) |
| `npm run build` | `0` | **PASS** | Next.js `16.4.6` (Turbopack) built all 22 static/dynamic routes (framework middleware deprecation notice only) |
| `npm audit --omit=dev` | `1` | **REPORTED** | 2 moderate runtime advisories (`mongodb@7.8.0` OIDC advisory — unused) |
| `npm audit` | `1` | **REPORTED** | 4 advisories total (above + dev-only `cross-spawn` critical & `minimatch` low) |

---

## 19. All Findings Classified by Severity

### Critical / High / Medium
- **None (`0` Critical, `0` High, `0` Medium code vulnerabilities remaining).**

### Low (`4`)
- **F-L1 (`src/lib/tokens.ts:116-168`):** *Bare query-less key-value string (`token=RAW&a=1` without `?`/scheme/`:`)* is parsed as `URL.pathname` and returned unstripped by `sanitizeSensitiveUrl()` (does not affect HTTP click URLs, which carry protocol/`?`/`%3F`; optional improvement: pass bare `key=val` strings containing `=` directly to regex fallback). *Blocks deployment? No.*
- **F-L2 (`src/lib/tokens.ts:216-238`):** *Missing recursion depth limit on JSON object/array traversal* inside `sanitizeWebhookPayload` (mitigated because webhook ingestion requires valid Resend Svix signature; optional max depth e.g. `20`). *Blocks deployment? No.*
- **F-L3 (`src/app/api/admin/login/route.ts:74`, `register/route.ts:66`, `public/*`):** *Unwrapped `await request.json()`* throws syntax error into catch `500` instead of returning `400` cleanly on malformed JSON. *Blocks deployment? No.*
- **F-L4 (`next.config.ts`, `src/middleware.ts`):** *No `Content-Security-Policy` header configured* (intentionally omitted to avoid breaking Next.js inline hydration/styles/charts; consider `Report-Only` CSP post-launch). *Blocks deployment? No.*

### Informational (`3`)
- **F-I1 (Runtime Validation Boundary):** Resend external email transmission (`RESEND_FROM_EMAIL` verified custom domain) and Vercel serverless `after()` execution require live smoke verification post-deploy.
- **F-I2 (Environment Prerequisites):** Ensure Resend Click Tracking is OFF in Resend dashboard, custom domain DNS (`SPF`/`DKIM`) is verified, `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is unset in Vercel (and cleaned from `.env.local` once local login testing finishes), and `ADMIN_REGISTRATION_ENABLED=false`.
- **F-I3 (Dependency Maintenance):** Consider approving `npm audit fix` during release prep to update `mongodb >=7.9.0` and `eslint` dev tools.

---

## 20. Production-Readiness Assessment

The `sofisam-backend` application satisfies all core institutional security controls: bcrypt-12 + timing-safe login comparison, HS256 JWT + DB-authoritative `tokenVersion`/`passwordChangedAt` validation, single-Superadmin database invariant + server RBAC, transactional invitation/reset token consumption, compare-and-swap legacy-safe invitation resends, bounded multi-layer webhook URL sanitisation, Svix signature verification, CSRF/Origin isolation, namespaced rate limiting, and production-scoped HTTP security headers. Automated validation suites (`tsc`, `lint`, all 5 test suites, and `next build`) pass cleanly with exit `0`.

---

## 21. Outstanding Limitations

1. External Resend delivery using a verified custom sender domain (`RESEND_FROM_EMAIL`) is not yet tested live (`.env.local` relies on `onboarding@resend.dev` sandbox fallback).
2. Live Vercel serverless post-response `after()` execution cannot be observed in offline Node CLI tests.
3. No browser UI E2E suite runs against React components in Chrome/Playwright.

---

## 22. Recommended Next Steps

1. **Approve & Prepare Release:** Leave source code untouched for audit sign-off, optionally approve minor cleanups (`npm audit fix` for `mongodb >=7.9.0`, optional `.catch(() => null)` on `request.json()` / `F-L1`–`F-L2` tweaks if desired).
2. **Configure Production Environment in Vercel & Resend:** Verify `sofisam` domain (`SPF`/`DKIM`) in Resend, set verified `RESEND_FROM_EMAIL`, turn Click Tracking OFF, confirm `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is unset and `ADMIN_REGISTRATION_ENABLED=false`.
3. **Commit, Deploy & Smoke Test:** After explicit approval, commit, deploy, and execute live smoke tests for Admin invitation/resend/activation, forgot/reset password (`after()` delivery + pre-reset `401`), and HTTP response headers (`curl -I`).

---

## 23. Final Verdict

**`PASS WITH MINOR RECOMMENDATIONS`**

Zero Critical, zero High, and zero unmitigated Medium code findings remain. All four Low findings are non-blocking defence-in-depth improvements, and the backend is ready for controlled production deployment once Resend custom-domain DNS and production environment variables are configured and live smoke tests are completed.

---

### Audit Completion Verification (Section 21)

- Source files modified during this audit: **None**
- Test files modified during this audit: **None**
- Package / lockfiles modified during this audit: **None**
- Production database changes: **None**
- Live emails sent: **None**
- Git commits, pushes, merges, or deployments: **None**
- Only new file created in this audit: `PHASE_4_1_2_INDEPENDENT_FINAL_SECURITY_AUDIT.md`
