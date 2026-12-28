# SOFISAM Backend — Phase 4.1 Implementation Report

**Phase:** Phase 4.1 — Reliability, Security & Concurrency Hardening  
**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Status:** Locally Implemented & Verified (`npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build` all exited `0`)  
**Git / Deployment Status:** Local workspace only — zero commits, zero pushes, zero merges, zero Vercel deployments, zero changes to production env/credentials/data.

---

## A. Executive Summary

Phase 4.1 resolves all **4 Medium** (`SEC-M1`–`SEC-M4`) and **6 Low** (`SEC-L1`–`SEC-L6`) findings identified in `SOFISAM_FINAL_SECURITY_AND_PRODUCTION_READINESS_AUDIT.md`, while preserving existing authentication, RBAC, session invalidation, rate-limiting safeguards (`SEC-I1`, `SEC-I2`), and backward compatibility across all SOFISAM public and admin APIs.

- **SEC-M1:** `FIXED` — Multi-document MongoDB transactions (`mongoose.startSession()` + `session.withTransaction()`) wrap token consumption and `Admin` persistence in both `accept-invitation` and `reset-password`.
- **SEC-M2:** `FIXED` — Non-blocking background emails in `forgot-password`, `reset-password`, and all three public form routes (`public/enquiries/contact`, `public/enquiries/private`, `public/newsletter`) use Next.js `after()` via `scheduleBackgroundTask()`.
- **SEC-M3:** `FIXED` — `invitations/[id]/resend` enforces a 60-second cooldown (`429` + `Retry-After`), expiry check (`409`), and optimistic `resendCount`/`lastSentAt` concurrency guard (`409`).
- **SEC-M4:** `FIXED` — Case-insensitive query-parameter sanitization (`sanitizeSensitiveUrl`, `sanitizeWebhookPayload`) strips `token`, `access_token`, `reset_token`, `invitation_token`, `password_token`, and `code` before persisting `EmailWebhookEvent.payload`, `EmailLog.eventHistory`, and `EmailLog.events.details`.
- **SEC-L1 through SEC-L6:** `FIXED` — Post-send `EmailLog` isolation, invitation activity `targetEmail` fallback, generic reconcile `500` error, safe `NaN`-immune pagination helper, narrowed public CORS helper, and environment-scoped HTTP security response headers in `next.config.ts` and `src/middleware.ts`.

---

## B. Files Inspected

- **Authentication & Security Core:** `src/lib/auth.ts`, `src/lib/csrf.ts`, `src/lib/rateLimit.ts`, `src/lib/tokens.ts`, `src/lib/validation.ts`, `src/lib/activityLog.ts`, `src/lib/cors.ts`, `src/lib/mongodb.ts`
- **Email & Webhooks:** `src/lib/email.ts`, `src/lib/email-reconciliation.ts`, `src/app/api/webhooks/resend/route.ts`, `src/models/EmailLog.ts`, `src/models/EmailWebhookEvent.ts`
- **Models & Middleware / Config:** `src/models/Admin.ts`, `src/models/AdminInvitation.ts`, `src/models/AdminPasswordReset.ts`, `src/models/AdminActivityLog.ts`, `src/middleware.ts`, `next.config.ts`, `package.json`
- **API Routes:** `src/app/api/admin/accept-invitation/route.ts`, `src/app/api/admin/forgot-password/route.ts`, `src/app/api/admin/reset-password/route.ts`, `src/app/api/admin/users/route.ts`, `src/app/api/admin/users/invitations/[id]/resend/route.ts`, `src/app/api/admin/emails/route.ts`, `src/app/api/admin/emails/reconcile/route.ts`, `src/app/api/admin/enquiries/route.ts`, `src/app/api/admin/newsletter/route.ts`, `src/app/api/public/enquiries/contact/route.ts`, `src/app/api/public/enquiries/private/route.ts`, `src/app/api/public/newsletter/route.ts`
- **Layout & Tests:** `src/app/layout.tsx`, `src/app/globals.css`, `tests/auth-rbac-session.test.ts`, `tests/phase3-user-management.test.ts`, `tests/phase4-invitations-recovery.test.ts`

---

## C. Files Created and Modified

### Created Files
- `src/lib/background.ts` — Shared `scheduleBackgroundTask()` scheduling via Next.js `after()` with request-scope fallback for direct CLI route tests.
- `tests/phase4_1-hardening.test.ts` — Dedicated automated test suite verifying all 10 Phase 4.1 findings (`SEC-M1`–`M4`, `SEC-L1`–`L6`).

### Modified Files
- `src/lib/auth.ts` — Added optional `session?: mongoose.ClientSession` support to `updateAdminPasswordWithInvalidation()`.
- `src/lib/tokens.ts` — Added `sanitizeSensitiveUrl()` and `sanitizeWebhookPayload()`.
- `src/lib/validation.ts` — Added `parsePaginationParams()`.
- `src/lib/email.ts` — Isolated provider dispatch from post-send `EmailLog` persistence inside `dispatchAndLogEmail()`.
- `src/lib/cors.ts` — Removed `Access-Control-Allow-Credentials`, narrowed `Access-Control-Allow-Methods` to `POST, OPTIONS`, and added `Vary: Origin`.
- `src/app/api/admin/accept-invitation/route.ts` — Wrapped invitation validation, consumption, `Admin` creation, and `acceptedAdminId` link inside `session.withTransaction()`.
- `src/app/api/admin/reset-password/route.ts` — Wrapped token consumption, `updateAdminPasswordWithInvalidation(..., { session })`, and sibling reset invalidation inside `session.withTransaction()`; scheduled confirmation email via `scheduleBackgroundTask()`.
- `src/app/api/admin/forgot-password/route.ts` — Switched password reset email dispatch to `scheduleBackgroundTask()`.
- `src/app/api/admin/users/invitations/[id]/resend/route.ts` — Added expiration rejection (`409`), 60-second resend cooldown (`429`), and optimistic `resendCount`/`lastSentAt` concurrency guard (`409`).
- `src/app/api/webhooks/resend/route.ts` — Applied `sanitizeWebhookPayload()` and `sanitizeSensitiveUrl()` before storing `EmailWebhookEvent.payload`, `EmailLog.eventHistory`, and `EmailLog.events.details`.
- `src/app/api/admin/users/route.ts` — Added `metadata.targetEmail` fallback for `formattedLogs` when `targetId` populates `null` (invitation events).
- `src/app/api/admin/emails/reconcile/route.ts` — Replaced leaked `err.message` with a generic `500` error response.
- `src/app/api/admin/emails/route.ts` — Switched to `parsePaginationParams()`.
- `src/app/api/admin/enquiries/route.ts` — Switched to `parsePaginationParams()`.
- `src/app/api/admin/newsletter/route.ts` — Switched to `parsePaginationParams()`.
- `src/app/api/public/enquiries/contact/route.ts` — Scheduled enquiry notification/acknowledgement + status update via `scheduleBackgroundTask()`.
- `src/app/api/public/enquiries/private/route.ts` — Scheduled enquiry notification/acknowledgement + status update via `scheduleBackgroundTask()`.
- `src/app/api/public/newsletter/route.ts` — Scheduled newsletter welcome emails via `scheduleBackgroundTask()`.
- `next.config.ts` — Added HTTP security headers (`headers()`) with production-only HSTS and `no-store` cache directives on admin/auth-token routes.
- `src/middleware.ts` — Added `applySecurityHeaders()` on `NextResponse.redirect()` and `NextResponse.next()` (omitting HSTS unless `NODE_ENV === 'production'`).
- `tests/phase4-invitations-recovery.test.ts` — Updated Section 4 to verify the 60s resend cooldown (`429`) before advancing synthetic `lastSentAt`.
- `package.json` — Added `tests/phase4_1-hardening.test.ts` to `"test"`.

---

## D. Detailed Finding Implementation Status

| Finding ID | Status | Affected File(s) & Function(s) | Implementation Summary |
| :--- | :--- | :--- | :--- |
| **SEC-M1** | **FIXED** | `src/lib/auth.ts` (`updateAdminPasswordWithInvalidation`), `src/app/api/admin/accept-invitation/route.ts` (`POST`), `src/app/api/admin/reset-password/route.ts` (`POST`) | Pre-checks read-only validity and runs `bcrypt` outside DB locks; then executes token claim, `Admin` write, and secondary updates inside `mongoose.startSession()` + `session.withTransaction()`. Ends session in `finally`. Preserves single `tokenVersion` increment. |
| **SEC-M2** | **FIXED** | `src/lib/background.ts` (`scheduleBackgroundTask`), `forgot-password/route.ts`, `reset-password/route.ts`, `public/enquiries/contact/route.ts`, `public/enquiries/private/route.ts`, `public/newsletter/route.ts` | Replaced unawaited Promises with `scheduleBackgroundTask()` delegating to Next.js `after()` (`next/server`) outside DB transactions. |
| **SEC-M3** | **FIXED** | `src/app/api/admin/users/invitations/[id]/resend/route.ts` (`POST`) | Rejects expired invitations (`409`), enforces `RESEND_COOLDOWN_MS = 60_000` (`429` + `Retry-After`), and guards `findOneAndUpdate` with `resendCount: currentResendCount`, `lastSentAt: { $lte: cooldownCutoff }`, and `expiresAt: { $gt: now }` (`409` on conflict) before emailing. |
| **SEC-M4** | **FIXED** | `src/lib/tokens.ts` (`sanitizeSensitiveUrl`, `sanitizeWebhookPayload`), `src/app/api/webhooks/resend/route.ts` (`POST`) | Removes `token`, `access_token`, `reset_token`, `invitation_token`, `password_token`, `code` case-insensitively while preserving Svix signature verification and `svixId` idempotency. |
| **SEC-L1** | **FIXED** | `src/lib/email.ts` (`dispatchAndLogEmail`) | Separates `options.executeSend()` from post-send `EmailLog.findByIdAndUpdate`; logs post-send DB errors without overwriting or misreporting a successful Resend dispatch. |
| **SEC-L2** | **FIXED** | `src/app/api/admin/users/route.ts` (`GET` -> `formattedLogs`) | Keeps `Admin` populate intact and falls back to `metadata.targetEmail` when `targetId` populates `null` for invitation events. |
| **SEC-L3** | **FIXED** | `src/app/api/admin/emails/reconcile/route.ts` (`POST`) | Returns fixed message `'Failed to reconcile email logs. Please try again later.'` on `500` while logging details server-side. |
| **SEC-L4** | **FIXED** | `src/lib/validation.ts` (`parsePaginationParams`), `admin/emails/route.ts`, `admin/enquiries/route.ts`, `admin/newsletter/route.ts` | Validates `page` (`>= 1`) and clamps `limit` (`1..100`, defaulting to `10`), preventing `NaN` or negative inputs from reaching `.skip()` / `.limit()`. |
| **SEC-L5** | **FIXED** | `src/lib/cors.ts` (`getCorsHeaders`, `handleCorsPreflight`) | Removed `Access-Control-Allow-Credentials: 'true'`, narrowed methods to `POST, OPTIONS`, added `Vary: Origin`, and retained exact `ALLOWED_ORIGINS` allowlist. |
| **SEC-L6** | **FIXED** | `next.config.ts` (`headers`), `src/middleware.ts` (`applySecurityHeaders`, `middleware`) | Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, production-only HSTS (`NODE_ENV === 'production'`), and `Cache-Control: no-store` on sensitive routes. Evaluated CSP cleanly without breaking inline Next.js/Tailwind hydration or `recharts`. |

---

## E. Database Transaction Design (`SEC-M1`)

Both `accept-invitation/route.ts` and `reset-password/route.ts` connect to the MongoDB Atlas 3-node replica set (`ac-9n9qoov-shard-00-{00,01,02}.mujg0bf.mongodb.net`), which natively supports multi-document ACID transactions:

1. **CPU Isolation:** Password hashing (`bcryptjs`, work factor `12`) and read-only pre-validation run **before** `await mongoose.startSession()`, avoiding long-lived write locks.
2. **Atomic Snapshot Operations:**
   - **Invitation Acceptance (`accept-invitation`):** Within `dbSession.withTransaction()`, re-validates invitation (`tokenHash`, `status === 'pending'`, `expiresAt > txNow`), verifies email uniqueness in `Admin` (`{ session: dbSession }`), transitions `AdminInvitation` to `status: 'accepted'` (`{ session: dbSession }`), saves the `role: 'admin'` `Admin` (`{ session: dbSession }`), and writes `acceptedAdminId` (`{ session: dbSession }`).
   - **Password Reset (`reset-password`):** Within `dbSession.withTransaction()`, claims `AdminPasswordReset` (`status: 'pending'` -> `'used'`), verifies target `Admin` is active, calls `updateAdminPasswordWithInvalidation(..., { mustChangePassword: false, session: dbSession })` (`tokenVersion` increments exactly once via atomic `$inc: { tokenVersion: 1 }`), and marks sibling pending reset tokens `'invalidated'`.
3. **Failure & Lifecycle Rules:** All errors trigger automatic MongoDB transaction rollback (leaving single-use tokens `'pending'` on transient save/update failures), `dbSession.endSession()` always executes in `finally`, and audit logs / background emails execute **only after** commit.

---

## F. Email Lifecycle Design (`SEC-M2`, `SEC-L1`)

- **Post-Response Execution:** `scheduleBackgroundTask(label, task)` calls Next.js `after()` from `next/server` so Vercel keeps the serverless execution context alive after HTTP `200`/`201` returns until Resend transmission and `EmailLog` persistence complete. When called directly outside Next.js AsyncLocalStorage (e.g., CLI tests returning `'outside a request scope'`), it falls back safely to a guarded Promise.
- **Affected Additional Routes:** Confirmed `src/app/api/public/enquiries/contact/route.ts`, `src/app/api/public/enquiries/private/route.ts`, and `src/app/api/public/newsletter/route.ts` shared the same unawaited-Promise risk; all three now schedule via `scheduleBackgroundTask()`.
- **Send vs. Log Separation (`dispatchAndLogEmail`):** Provider execution (`options.executeSend()`) runs independently from post-send `EmailLog.findByIdAndUpdate()`. Once Resend accepts the email and returns `data.id`, any transient MongoDB failure updating `EmailLog` is logged server-side and `dispatchAndLogEmail` returns `{ success: true, resendEmailId }` accurately.

---

## G. Webhook Sanitisation Design (`SEC-M4`)

- `sanitizeSensitiveUrl(rawUrl)` removes `token`, `access_token`, `reset_token`, `invitation_token`, `password_token`, and `code` case-insensitively using `URL` + `searchParams.delete()` (with regex fallback for partial URLs), keeping safe query params such as `src=btn` or `utm_source=resend`.
- `sanitizeWebhookPayload(value)` walks webhook JSON payloads recursively, stripping sensitive keys and scrubbing any URL strings matching sensitive query parameters before saving to `EmailWebhookEvent.payload`, `EmailLog.eventHistory`, and `EmailLog.events.details`.
- Svix signature verification still checks the exact unmodified raw request body (`wh.verify(rawBody, headers)`).

---

## H. Security & Dependency Audit Assessment (Sections 12–14)

- **Dependency Inspection (`npm audit` / `npm audit --omit=dev` — zero packages altered):**
  - `mongodb` `7.8.0` (via `mongoose` `9.12.2`): Moderate advisory `GHSA-c5cf-gf4q-92vj` (OIDC `ENVIRONMENT` confusion). Safe compatible fix available cleanly via `mongoose` / `mongodb >=7.9.0`. Vulnerable OIDC human-callback code path is **not used** by SOFISAM (`MONGODB_URI` uses standard Atlas SCRAM authentication).
  - `cross-spawn` `7.0.6` (via devDependency `eslint` `9.39.5`): Critical Windows command/argument injection advisory (`GHSA-ghv9-86vm-4v8m` et al.). Dev-only ESLint dependency; **not bundled** in Next.js runtime output.
  - `minimatch` `11.0.9` (via devDependency `@typescript-eslint/typescript-estree`): Low cache-key advisory. Dev-only lint dependency.
  - *Recommended future action (upon approval):* Run `npm audit fix` during maintenance/deployment prep and verify tests afterwards.
- **Preserved Informational Controls:**
  - `SEC-I1`: Vercel `x-vercel-forwarded-for` trust and IPv4/IPv6 normalization preserved in `src/lib/rateLimit.ts`. Non-Vercel reverse proxies must strip untrusted `x-real-ip` / `x-forwarded-for` upstream.
  - `SEC-I2`: Temporary `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` bypass remains strictly gated to `NODE_ENV === 'development' && !process.env.VERCEL && !process.env.VERCEL_ENV`. Resend `onboarding@resend.dev` fallback remains intact locally until custom domain DNS is verified in production.

---

## I. Automated Validation Results

All checks ran cleanly in local `sofisam-backend` after final Phase 4.1 edits:

| Command | Exit Code | Status | Observed Details |
| :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| `npm run lint` | `0` | **PASS** | ESLint finished with zero errors and zero warnings |
| `npm test` | `0` | **PASS** | All 4 suites passed: `tests/auth-rbac-session.test.ts` (12/12 passed), `tests/phase3-user-management.test.ts` (passed), `tests/phase4-invitations-recovery.test.ts` (passed), `tests/phase4_1-hardening.test.ts` (passed). Resend `Emails.prototype.send` stubbed in-process; temporary synthetic DB records cleaned in `finally`. |
| `npm run build` | `0` | **PASS** | Next.js `16.4.6` (Turbopack) built all 22 static/dynamic routes without errors |
| `npm audit --omit=dev` | `1` | **REPORTED** | 2 moderate advisories (`mongodb@7.8.0` via `mongoose@9.12.2`; unused OIDC path) |
| `npm audit` | `1` | **REPORTED** | 4 advisories total (2 moderate runtime + `cross-spawn` critical / `minimatch` low dev-only) |

---

## J. Remaining Known Limitations

1. Live end-to-end delivery through the external Resend API with a verified custom SOFISAM domain requires completing Resend DNS verification (`SPF`/`DKIM`) in production and setting a non-webmail `RESEND_FROM_EMAIL`.
2. Direct CLI `tsx` tests verify Next.js `after()` integration via unit scheduler spy + source inspection because `tsx` runs outside a live Next.js App Router HTTP server request AsyncLocalStorage; live Next.js server invocation (`next start`) was compiled/built (`npm run build`) cleanly and handles `after()` natively at runtime.
3. Headless browser E2E testing of UI flows (`/users`, `/accept-invitation`, `/forgot-password`, `/reset-password`) remains a manual smoke-test step.

---

## K. Production Configuration Requirements

Before production rollout in Vercel:
- Configure verified custom sender in `RESEND_FROM_EMAIL` and **ensure Resend Click Tracking is OFF** (complementing `SEC-M4` webhook sanitization).
- Set `NODE_ENV=production` (enables HSTS and `Secure` session cookie), strong `JWT_SECRET`, `NEXT_PUBLIC_APP_URL`, `FRONTEND_URL`, `MONGODB_URI`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `ADMIN_NOTIFICATION_EMAIL`, and `ADMIN_REGISTRATION_ENABLED=false`.
- Ensure `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is **not set** in production (and remove from `.env.local` once local login testing is finished).
- Optionally run `npm audit fix` (with explicit approval) to update `mongodb >=7.9.0`.

---

## L. Confirmation of Git & Deployment Status

- No Git commits created (`git status --short` confirms uncommitted local changes only).
- No code pushed to GitHub or merged.
- No Vercel deployment executed.
- No real emails sent and no production environment variables or production user/database records altered.

**Stopping here for your review and explicit approval before any commit, deployment, or further phase.**
