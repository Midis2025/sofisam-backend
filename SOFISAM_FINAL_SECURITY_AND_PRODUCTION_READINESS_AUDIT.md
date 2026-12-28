# SOFISAM Backend — Final Independent Security & Production-Readiness Audit

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Framework / Stack:** Next.js `16.4.6` (Turbopack), React `19.3.0`, Mongoose `9.12.2` (`mongodb@7.8.0`), `jose` `6.2.17` (HS256), `bcryptjs` `3.0.3`, `resend` `6.38.1`, `svix` `2.10.0`, `zod` `4.6.7`  
**Audit Mode:** Strictly Read-Only (zero code edits, zero env/database edits, zero emails sent, zero package changes, zero git commits/pushes/deployments)  
**Audit Date:** 2026-12-28  

> **Important Scope Note Regarding Phase 4.1:**  
> While the audit brief lists *Phase 4.1 (Reliability and concurrency hardening)* among completed phases, direct inspection of the current workspace source code confirms that **Phase 4.1 hardening changes are not yet present in the codebase on disk** (specifically: MongoDB multi-document transactions in `accept-invitation` / `reset-password`, `after()` scheduling from `next/server` for background emails, and optimistic concurrency checks in `resend`). This report evaluates the **actual source code currently on disk**.

---

## A. EXECUTIVE SUMMARY

- **Overall Audit Result:** Core authentication, RBAC, single-Superadmin enforcement, CSRF/Origin validation, cryptographic token hashing, rate-limiting isolation, and webhook signature verification are soundly architected and pass automated verification. Remaining gaps are medium-severity serverless email reliability, non-transactional partial failures on token consumption, webhook click-URL hygiene, and missing HTTP response security headers.
- **Production-Readiness Verdict:** **PRODUCTION READY WITH MINOR FIXES**
- **Findings Count:**
  - **Critical:** `0`
  - **High:** `0`
  - **Medium:** `4` (`SEC-M1` through `SEC-M4`)
  - **Low:** `6` (`SEC-L1` through `SEC-L6`)
  - **Informational:** `2` (`SEC-I1`, `SEC-I2`)

---

## B. PROJECT ARCHITECTURE REVIEWED

1. **Authentication (`src/lib/auth.ts`, `src/app/api/admin/login/route.ts`, `logout/route.ts`, `me/route.ts`, `register/route.ts`, `change-password/route.ts`, `src/middleware.ts`):**
   - Passwords are hashed with `bcryptjs` cost factor `12` and compared using `bcrypt.compare` with a constant-cost dummy hash (`DUMMY_PASSWORD_HASH`) on unknown emails to reduce login timing differences.
   - Sessions use `jose` HS256 JWTs signed with `process.env.JWT_SECRET` (7-day expiration) stored in HTTP-only `sofisam_admin_session` cookie (`sameSite: 'lax'`, `secure: NODE_ENV === 'production'`, `path: '/'`).
   - Every authenticated API request resolves against MongoDB via `resolveCurrentAdminSession()`, verifying account existence, `isActive`, `role`, `tokenVersion === dbTokenVersion`, and `iat >= floor(passwordChangedAt / 1000)`.
   - `logout` increments `tokenVersion` via `invalidateAdminSessions()` (if session present) and always deletes `sofisam_admin_session` even if MongoDB is unreachable.

2. **Authorisation (`src/lib/auth.ts`, `src/components/layout/DashboardLayout.tsx`, `Sidebar.tsx`):**
   - Three centralized server guards: `requireAdmin()`, `requireRole(allowedRoles)`, and `requireSuperAdmin()`.
   - `requireAdmin()` throws `403` (`PASSWORD_CHANGE_REQUIRED`) when `mustChangePassword: true` (requiring password rotation via `/api/admin/change-password`), `403` (`FORBIDDEN`) when role is invalid, and `401` (`UNAUTHORIZED`) on invalid/expired/missing session or database failure.
   - Single-Superadmin invariant is reinforced by `ADMIN_REGISTRATION_ENABLED !== 'true'` default blocking, `Admin.ts` partial unique index `{ role: 1 }` (`role: 'super_admin'`), `403` blocks on client-supplied `role` across creation/invitation/edit/acceptance endpoints, and `target.role === 'super_admin'` guards on mutation endpoints.

3. **Database (`src/lib/mongodb.ts`, `src/models/*`):**
   - Singleton `global.mongooseCache` connection manager (`bufferCommands: false`, `serverSelectionTimeoutMS: 10000`, `maxPoolSize: 10`, `socketTimeoutMS: 45000`) with credential redaction in `classifyMongoError`.
   - Collections reviewed: `Admin`, `AdminInvitation`, `AdminPasswordReset`, `AdminActivityLog`, `EmailLog`, `EmailWebhookEvent`, `Enquiry`, `NewsletterSubscriber`, and `LoginAttempt` (`rateLimit.ts`).
   - `AdminSchema` attaches `pre('save')`, `pre(['findOneAndUpdate', 'updateOne', 'updateMany'])`, and blocking `pre(['findOneAndReplace', 'replaceOne'])` hooks so `passwordHash`, `role`, or `isActive` updates automatically bump `tokenVersion` without double-incrementing helpers.

4. **Email (`src/lib/email.ts`, `src/lib/email-templates/*`, `src/lib/email-reconciliation.ts`, `src/app/api/webhooks/resend/route.ts`):**
   - Uses Resend SDK (`RESEND_API_KEY` server-only) through `dispatchAndLogEmail()`, logging lifecycle events to `EmailLog`.
   - `getSenderEmail()` automatically substitutes `'SOFISAM <onboarding@resend.dev>'` if `RESEND_FROM_EMAIL` is unset or uses a free webmail domain (`gmail.com`, `yahoo.com`, `hotmail.com`, `outlook.com`).
   - Webhook handler `/api/webhooks/resend` verifies Svix cryptographic signatures (`Webhook.verify(rawBody, headers)`) with `RESEND_WEBHOOK_SECRET`, enforces idempotency via unique `EmailWebhookEvent.eventId` (`svix-id`), and safely resolves out-of-order delivery states.

5. **Dashboard & UI (`src/app/(dashboard)/*`, `src/app/(auth)/*`, `src/app/setup/page.tsx`, `src/components/*`):**
   - Edge middleware (`src/middleware.ts`) checks HS256 JWT presence, `adminId`, and `tokenVersion` format on `['/dashboard', '/enquiries', '/newsletter', '/emails', '/users', '/settings', '/change-password']`, redirecting unauthenticated requests to `/login?redirect=...`.
   - Authoritative RBAC & `mustChangePassword` enforcement occurs server-side on all API handlers (`requireAdmin` / `requireSuperAdmin`) and client-side via `DashboardLayout` polling `GET /api/admin/me` (never rendering dashboard content while unauthenticated or unauthorized).

6. **APIs (`src/app/api/**`):**
   - Clear separation between public form endpoints (`/api/public/enquiries/contact`, `/api/public/enquiries/private`, `/api/public/newsletter` and legacy aliases `/api/contact`, `/api/enquiries`, `/api/newsletter`), webhook ingestion (`/api/webhooks/resend`), health check (`/api/health/database`), public token-gated auth flows (`/api/admin/accept-invitation`, `forgot-password`, `reset-password`, `login`, `logout`, `register`, `setup-status`), authenticated admin endpoints (`me`, `change-password`, `dashboard/*`, `enquiries/*`, `newsletter/*`), and Superadmin-only endpoints (`users/**`, `emails/**`, `email-logs/**`).

---

## C. SECURITY VERIFICATION MATRIX

| Domain | Verification Scope | Status | Notes |
| :--- | :--- | :--- | :--- |
| **3. Authentication & Session Security** | Bcrypt-12, HS256 `jose`, HTTP-only cookie, `tokenVersion`, `passwordChangedAt`, fail-closed DB | **PASS** | Server DB check authoritative; transient DB loss returns `503` on `/me` without deleting valid cookie, and `401` on protected routes. |
| **4. Superadmin & Admin Permissions** | Single Superadmin invariant, server-side `requireSuperAdmin`, escalation blocks, session invalidation on status/role change | **PASS** | Backed by code guards + MongoDB partial unique index on `role: 'super_admin'`. |
| **5. Invitation & Activation** | Superadmin-only creation, CSPRNG + SHA-256 hashes, expiry/revoke/single-use checks, atomic consumption, transactions | **PARTIAL** | Single-use atomic claim prevents duplicate accounts; fails to roll back or wrap `Admin.save()` in a MongoDB transaction (`SEC-M1`), and `resend` lacks concurrent lock/cooldown (`SEC-M3`). |
| **6. Password Recovery Security** | Generic non-enumerating response, CSPRNG + SHA-256, inactive check, `tokenVersion` bump, serverless scheduling | **PARTIAL** | Enumeration-safe responses & session invalidation work cleanly; unawaited email Promises risk serverless drops (`SEC-M2`), and reset consumption + password write is non-transactional (`SEC-M1`). |
| **7. CSRF & API Security** | `verifyAdminCsrf()` Origin/Referer/Sec-Fetch-Site checks excluding `FRONTEND_URL`, Zod validation, safe error handling | **PASS** | All admin & public-auth POST/PATCH/DELETE handlers enforce CSRF; one raw error leak on `/api/admin/emails/reconcile` (`SEC-L3`) and CORS credential header note (`SEC-L5`). |
| **8. Rate Limiting & IP Handling** | Namespaced keys, DB-before-limit ordering, IPv4/IPv6 normalization, Vercel headers, local dev bypass isolated | **PASS** | Dev bypass strictly gated on `NODE_ENV === 'development' && !VERCEL && !VERCEL_ENV`. Non-Vercel proxies must strip `x-real-ip` upstream (`SEC-I1`). |
| **9. MongoDB Security & Reliability** | Connection pooling, schema validation, unique/TTL indexes, transactions, duplicate-key handling | **PARTIAL** | Indexes and `11000` handling are solid; `accept-invitation` and `reset-password` perform multi-document state changes outside a transaction (`SEC-M1`). |
| **10. Email Delivery & Resend Audit** | Server-only API key, HTML escaping, URL construction, Svix webhook verification, `after()`, token hygiene | **PARTIAL** | Server-only keys & Svix signatures verified; missing `after()` in recovery (`SEC-M2`), post-send `EmailLog` catch bug (`SEC-L1`), webhook `click.link` token risk (`SEC-M4`), and sandbox domain pending (`SEC-I2`). |
| **11. Dashboard & Protected Routes** | Middleware + `DashboardLayout` + server APIs, search escaping, user pagination, immutable activity logs | **PASS** | Escaped regex search; minor `NaN` page edge case on `emails/enquiries/newsletter` (`SEC-L4`) and `'Administrator'` label on invitation audit rows (`SEC-L2`). |
| **12. Environment & Config Audit** | `.env.example`, server/client separation, cookies, security headers | **PARTIAL** | Zero secrets leaked to client bundles; missing explicit HTTP security headers in `next.config.ts` / `middleware.ts` (`SEC-L6`). |
| **13. Dependency Security** | `npm audit --omit=dev` & `npm audit` | **PARTIAL** | Runtime deps have 1 moderate `mongodb@7.8.0` OIDC advisory (unused OIDC path); devDeps have 1 critical `cross-spawn` (not shipped in prod bundle). |
| **14. Automated Validation** | `tsc`, `lint`, `npm test`, `build` | **PASS** | All 4 commands exited `0` (Phase 4 tests stub Resend in-process). |

---

## D. DETAILED SECURITY FINDINGS

### Medium Severity Findings

#### SEC-M1 — Non-Transactional Token Consumption Preceding Secondary Database Writes
- **Severity:** Medium
- **Affected Files & Endpoints:**
  - `src/app/api/admin/accept-invitation/route.ts` -> `POST` (lines 173–240)
  - `src/app/api/admin/reset-password/route.ts` -> `POST` (lines 129–171)
- **Technical Issue:** Both handlers atomically mark the single-use token consumed (`status: 'accepted'` or `status: 'used'`) *before* performing the dependent `Admin` collection write (`newAdmin.save()` or `updateAdminPasswordWithInvalidation()`), without a MongoDB multi-document transaction (`mongoose.startSession()`) or compensating rollback.
- **Evidence from Source Code:**
  - `accept-invitation/route.ts:174-184` executes `AdminInvitation.findOneAndUpdate(..., { $set: { status: 'accepted', acceptedAt: now } })`, then checks `Admin.findOne({ email })` (`line 195`) and calls `await newAdmin.save()` (`line 218`).
  - `reset-password/route.ts:130-142` executes `AdminPasswordReset.findOneAndUpdate(..., { $set: { status: 'used', usedAt: now } })`, then calls `updateAdminPasswordWithInvalidation(...)` (`line 158`).
- **Impact:** Under a transient MongoDB error, connection drop, or conflict during the second write, the user's single-use token is permanently burned (`'accepted'`/`'used'`), preventing retry while account activation or password reset + session invalidation did not complete. (Does not allow token replay.)
- **Recommended Remediation:** Execute token consumption and `Admin` write inside a MongoDB Atlas replica-set transaction (`session.withTransaction(...)`), passing `{ session }` to every query/save, or add explicit compensating revert to `status: 'pending'` on transient save/update errors after checking `Admin` eligibility first.
- **Blocks Production Deployment?** Recommended to fix before heavy production traffic (non-blocking for initial controlled launch if Superadmin can reissue invitations/resets on rare transient DB failures, though strongly recommended under Phase 4.1).

#### SEC-M2 — Fire-and-Forget Async Email Dispatch Can Be Dropped in Serverless Execution
- **Severity:** Medium
- **Affected Files & Endpoints:**
  - `src/app/api/admin/forgot-password/route.ts` -> `POST` (lines 102–110)
  - `src/app/api/admin/reset-password/route.ts` -> `POST` (lines 173–179)
  - *(Also pre-existing CRM: `src/app/api/public/enquiries/contact/route.ts`, `private/route.ts`, `newsletter/route.ts`)*
- **Technical Issue:** Recovery emails (`sendPasswordResetEmail`, `sendPasswordChangedConfirmationEmail`) are invoked without `await` and without `after()` from `next/server`. Returning `NextResponse.json(...)` allows serverless platforms (Vercel) to freeze or terminate the function execution context before the Resend HTTPS request or final `EmailLog` `'sent'`/`'failed'` update finishes.
- **Evidence from Source Code:**
  - `forgot-password/route.ts:103-110`: `sendPasswordResetEmail({ ... }).catch(...)` unawaited right before returning HTTP `200`.
  - `reset-password/route.ts:173-179`: `sendPasswordChangedConfirmationEmail({ ... }).catch(...)` unawaited before returning HTTP `200`.
- **Impact:** Password-reset links or security confirmation emails may silently fail to dispatch on Vercel serverless production deployments, leaving `EmailLog` rows stuck in `'queued'`.
- **Recommended Remediation:** Wrap non-blocking background dispatches in Next.js `after(async () => { ... })` (from `next/server`) so Vercel extends isolate lifetime cleanly after returning HTTP `200` without introducing timing differences on `/api/admin/forgot-password`.
- **Blocks Production Deployment?** **Yes (Reliability Blocker on Vercel Serverless for Password Recovery)** if users rely on self-service password reset in production.

#### SEC-M3 — Concurrent Invitation `Resend` Race Can Deliver Out-of-Order Activation Links
- **Severity:** Medium
- **Affected File & Endpoint:** `src/app/api/admin/users/invitations/[id]/resend/route.ts` -> `POST` (lines 66–96)
- **Technical Issue:** `POST /resend` reads `existing` (`line 46`), then calls `AdminInvitation.findOneAndUpdate({ _id: id, status: 'pending' }, ...)` (`lines 66-74`) without optimistic concurrency (`resendCount: existing.resendCount`) or a resend cooldown.
- **Evidence from Source Code:** Two concurrent resend requests from a double-click both match `status: 'pending'`, execute sequentially in MongoDB (overwriting `tokenHash`), and send two distinct emails via `sendAdminInvitationEmail`.
- **Impact:** Network/SMTP delivery order is non-deterministic; if email #1 arrives after email #2, the recipient holds a superseded token and sees a broken activation link (`400`).
- **Recommended Remediation:** Add optimistic concurrency `{ _id: id, status: 'pending', resendCount: existing.resendCount }` in `findOneAndUpdate` (returning `409 Conflict` on race) and enforce a minimum resend cooldown (e.g., 30–60 seconds via `lastSentAt`).
- **Blocks Production Deployment?** No.

#### SEC-M4 — Webhook `email.clicked` Persists Raw `click.link` and Full Webhook `data` Payload Unsanitized
- **Severity:** Medium *(conditional on Resend Click Tracking configuration)*
- **Affected File & Endpoint:** `src/app/api/webhooks/resend/route.ts` -> `POST` (lines 110–116, 189–196, 224–228)
- **Technical Issue:** Resend webhook ingestion persists the full `eventPayload` in `EmailWebhookEvent.payload` (`line 113`), `data` in `EmailLog.eventHistory` (`line 227`), and interpolates `${data.click.link}` into `EmailLog.events.details` (`line 191`).
- **Evidence from Source Code:** `webhooks/resend/route.ts:191`: ``timelineDetail = `Recipient clicked link in email${data?.click?.link ? `: ${data.click.link}` : ''}`;``
- **Impact:** If Resend Click Tracking is enabled at the Resend domain/account level, clicking an `/accept-invitation?token=...` or `/reset-password?token=...` link triggers an `email.clicked` webhook containing the full `?token=` URL, persisting single-use raw tokens in `EmailLog` and `EmailWebhookEvent` (accessible to Superadmin in `/emails`). Even though tokens are single-use, unused/in-flight tokens should never be persisted in webhook logs.
- **Recommended Remediation:** Explicitly disable Resend click tracking in the Resend dashboard for `sofisam.com`, AND sanitize `data.click.link` / `payload` / `data` in `webhooks/resend/route.ts` to redact `?token=` / `query` parameters before storing to MongoDB.
- **Blocks Production Deployment?** Mitigated if Click Tracking is verified OFF in Resend before launch; sanitization recommended either way.

---

### Low Severity Findings

#### SEC-L1 — Post-Send `EmailLog` Database Error Masquerades as Email Transmission Failure
- **Severity:** Low
- **Affected File & Function:** `src/lib/email.ts` -> `dispatchAndLogEmail` (lines 195–243)
- **Technical Issue:** `await EmailLog.findByIdAndUpdate(...)` after `options.executeSend()` succeeds (`lines 195-214`) is inside the same `try` block as the Resend call. A MongoDB error during that update falls into `catch (sendErr)` (`line 217`), returns `{ success: false }`, and tries to overwrite `EmailLog` to `'failed'`.
- **Impact:** Superadmin UI shows `emailWarning` / failed status even though Resend already sent the email.
- **Recommended Remediation:** Wrap the post-send `EmailLog` update in its own `try/catch` and return `{ success: true, resendEmailId }` whenever `data?.id` was returned by Resend.
- **Blocks Production Deployment?** No.

#### SEC-L2 — Invitation Activity Log Rows Populate `targetId` Against `Admin` Instead of Displaying Invitee Email
- **Severity:** Low
- **Affected File & Endpoint:** `src/app/api/admin/users/route.ts` -> `GET` (lines 113–140); `src/models/AdminActivityLog.ts` (line 32)
- **Technical Issue:** `.populate('targetId', 'name email')` queries the `Admin` collection (`ref: 'Admin'`). For `ADMIN_INVITATION_CREATED`, `RESENT`, and `REVOKED`, `targetId` is an `AdminInvitation` ObjectId, resolving to `null` and defaulting to `targetName: 'Administrator'`.
- **Impact:** `/users` activity log shows generic `"Target: Administrator"` instead of `metadata.targetEmail` on pending invitation events.
- **Recommended Remediation:** Fall back to `log.metadata?.targetEmail` when `target` is null in `formattedLogs`.
- **Blocks Production Deployment?** No.

#### SEC-L3 — `/api/admin/emails/reconcile` Exposes Raw Caught Exception `err.message`
- **Severity:** Low
- **Affected File & Endpoint:** `src/app/api/admin/emails/reconcile/route.ts` -> `POST` (lines 31–36)
- **Technical Issue:** Returns `{ error: err?.message || 'Failed to reconcile email logs' }` with status `500` on unexpected errors, potentially surfacing internal driver/Resend messages to Superadmin UI.
- **Impact:** Minor diagnostic exposure restricted to authenticated `super_admin`.
- **Recommended Remediation:** Return a fixed generic 500 error string and keep `err.message` in server logs only.
- **Blocks Production Deployment?** No.

#### SEC-L4 — Unchecked `NaN` Fallback in `parseInt` Pagination on Enquiries, Newsletter & Emails APIs
- **Severity:** Low
- **Affected Files & Endpoints:** `src/app/api/admin/emails/route.ts` (`lines 21-22`), `src/app/api/admin/enquiries/route.ts` (`lines 20-21`), `src/app/api/admin/newsletter/route.ts` (`lines 17-18`)
- **Technical Issue:** `Math.max(parseInt(searchParams.get('page') || '1', 10), 1)` produces `NaN` if a non-numeric `page=abc` query string is supplied (unlike `users/route.ts` which uses `|| 1`). Passing `NaN` to `.skip(skip)` triggers an exception -> HTTP `500`.
- **Impact:** Malformed query parameters from authenticated users trigger `500` instead of defaulting cleanly to page `1`.
- **Recommended Remediation:** Guard with `|| 1` / `|| 10` (as implemented in `src/app/api/admin/users/route.ts`).
- **Blocks Production Deployment?** No.

#### SEC-L5 — Unnecessary `Access-Control-Allow-Credentials: 'true'` on Unauthenticated Public CORS Helper
- **Severity:** Low
- **Affected File & Function:** `src/lib/cors.ts` -> `getCorsHeaders` (lines 13–24)
- **Technical Issue:** Sets `'Access-Control-Allow-Credentials': 'true'` and lists `'GET, POST, PATCH, DELETE, OPTIONS'` on responses returned by public enquiry/newsletter endpoints (`/api/public/**`), even though those routes neither read nor set auth cookies. (`allowOrigin` strictly restricts to allowlisted origins, defaulting to `ALLOWED_ORIGINS[0]`, so arbitrary origin reflection is NOT present.)
- **Impact:** Overly broad CORS metadata on public unauthenticated endpoints.
- **Recommended Remediation:** Omit `Access-Control-Allow-Credentials` on public CORS helper and narrow `Access-Control-Allow-Methods` to `'POST, OPTIONS'`.
- **Blocks Production Deployment?** No.

#### SEC-L6 — Missing Explicit HTTP Security Response Headers in `next.config.ts` / `src/middleware.ts`
- **Severity:** Low
- **Affected Files:** `next.config.ts`, `src/middleware.ts`
- **Technical Issue:** Neither `next.config.ts` (`headers()`) nor `src/middleware.ts` explicitly sets standard defense-in-depth HTTP security headers (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Strict-Transport-Security`).
- **Impact:** Relies on Vercel edge defaults rather than explicit application-level clickjacking/MIME-sniffing protections.
- **Recommended Remediation:** Add `headers()` configuration in `next.config.ts` for all routes (`/:path*`), including `Cache-Control: no-store` on `/api/admin/:path*` and `/accept-invitation`, `/reset-password`.
- **Blocks Production Deployment?** No.

---

### Informational Findings

#### SEC-I1 — Reverse-Proxy IP Assumption & Shared Corporate NAT Rate-Limit Bucket
- **Affected Files:** `src/lib/rateLimit.ts` (`getClientIp`), `src/app/api/admin/forgot-password/route.ts` (line 74)
- **Technical Detail:** When `VERCEL` / `VERCEL_ENV` is set, `getClientIp()` prioritizes Vercel-enforced `x-vercel-forwarded-for`. Outside Vercel, `x-real-ip` is trusted before rightmost `x-forwarded-for` (requiring an upstream proxy to strip client-supplied `x-real-ip`). Also, `forgot-password` increments the 5-attempt/15-min IP bucket on all requests (valid and invalid), which can throttle teams behind a single shared office NAT IP. Meanwhile `npm audit --omit=dev` flags `mongodb@7.8.0` (`GHSA-c5cf-gf4q-92vj`, OIDC environment confusion) — **not exploitable** with standard Atlas SCRAM `mongodb+srv://` credentials, though upgradable via `npm audit fix` when approved (`cross-spawn` Critical CVE is dev-only via `eslint` and not included in the production bundle).

#### SEC-I2 — Local Resend Sandbox Sender Fallback & Dev Login Bypass Guard
- **Affected Files:** `src/lib/email.ts` (`getSenderEmail`), `src/lib/rateLimit.ts` (`isLocalLoginRateLimitDisabled`)
- **Technical Detail:** In `.env.local`, `RESEND_FROM_EMAIL` triggers the `@gmail.com` fallback to `'SOFISAM <onboarding@resend.dev>'` (sandbox mode — delivers only to the Resend account owner's email until a custom domain is verified). Separately, `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` is present in `.env.local`, which is strictly blocked from running in production by `NODE_ENV === 'development' && !process.env.VERCEL && !process.env.VERCEL_ENV`. Both require clean production configuration in Vercel (`RESEND_FROM_EMAIL` verified custom domain; do NOT set `DISABLE_LOCAL_LOGIN_RATE_LIMIT`).

---

## E. AUTOMATED VALIDATION RESULTS

Tests were inspected prior to execution and confirmed safe: they operate exclusively against isolated synthetic `@example.invalid` / timestamped test records, clean up created documents in `finally` blocks without altering real Admin/Superadmin records, and stub Resend's `Emails.prototype.send` in-process so no external emails are sent. Commands ran against the unmodified workspace:

| Command | Exit Code | Status | Relevant Output |
| :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| `npm run lint` | `0` | **PASS** | `eslint` finished with zero errors and zero warnings |
| `npm test` | `0` | **PASS** | `tests/auth-rbac-session.test.ts` (`✓ Automated authentication tests (12/12) passed`), `tests/phase3-user-management.test.ts` (`ALL PHASE 3 USER MANAGEMENT, PASSWORD WORKFLOW, ACTIVITY LOG & RBAC TESTS PASSED`), `tests/phase4-invitations-recovery.test.ts` (`ALL PHASE 4 INVITATION & PASSWORD RECOVERY SECURITY TESTS PASSED.`) |
| `npm run build` | `0` | **PASS** | Next.js `16.4.6` (Turbopack) compiled TypeScript and generated 22 static/dynamic routes (framework notice only regarding `middleware` vs `proxy` convention) |
| `npm audit --omit=dev` | `1` | **PARTIAL** | 2 moderate advisories (`mongodb >=6.7.0 <7.9.0` via `mongoose@9.12.2` — OIDC auth unused by SOFISAM Atlas SCRAM URI) |
| `npm audit` | `1` | **PARTIAL** | 4 advisories total: `cross-spawn` (critical, dev-only via `eslint`), `minimatch` (low, dev-only via `typescript-eslint`), `mongodb`/`mongoose` (moderate) |

**Validation Limitations:** No browser/E2E Playwright run was executed against the React client pages (`/users`, `/login`, `/forgot-password`, `/reset-password`, `/accept-invitation`), and live Resend API transmission was stubbed during automated tests.

---

## F. PRODUCTION ENVIRONMENT CHECKLIST

Ensure the following variable names are properly configured in Vercel (never expose or reuse local values; never copy `DISABLE_LOCAL_LOGIN_RATE_LIMIT` to production):

- `MONGODB_URI` *(Atlas SRV URI pointing to `sofisam_admin`)*
- `JWT_SECRET` *(high-entropy ≥32-byte random secret)*
- `NEXT_PUBLIC_APP_URL` *(exact production HTTPS origin, used for activation/reset URLs and `verifyAdminCsrf()`)*
- `FRONTEND_URL` *(public marketing site origin for `/api/public/**` CORS allowlist)*
- `ADMIN_REGISTRATION_ENABLED` *(must be `'false'`)*
- `RESEND_API_KEY` *(production Resend API key)*
- `RESEND_FROM_EMAIL` *(verified custom SOFISAM domain sender — not Gmail/webmail)*
- `ADMIN_NOTIFICATION_EMAIL` *(target mailbox for enquiry alerts)*
- `RESEND_WEBHOOK_SECRET` *(Svix signing secret `whsec_...` for production `/api/webhooks/resend`)*
- `ADMIN_INVITATION_EXPIRY_HOURS` *(optional, defaults to `24`)*
- `ADMIN_PASSWORD_RESET_EXPIRY_MINUTES` *(optional, defaults to `30`)*
- **MUST BE UNSET / `false` IN PRODUCTION:** `DISABLE_LOCAL_LOGIN_RATE_LIMIT` (and remove from `.env.local` once local login testing is finished).

---

## G. PRODUCTION DEPLOYMENT BLOCKERS

1. **Email Infrastructure Config (Hard Deployment Prerequisite):** Verify the custom SOFISAM sending domain (`SPF`/`DKIM`) in Resend, set a verified `RESEND_FROM_EMAIL` in Vercel, and confirm **Click Tracking is disabled** on transactional auth traffic (or deploy `[SEC-M4]` sanitization). Otherwise, invitations and password recovery emails fail domain validation or fall back to sandbox delivery.
2. **Serverless Background Recovery Dispatch (`[SEC-M2]` — Reliability Fix Recommended Before Rollout):** Convert unawaited `sendPasswordResetEmail` and `sendPasswordChangedConfirmationEmail` calls in `forgot-password/route.ts` and `reset-password/route.ts` to Next.js `after()` so Vercel serverless containers do not freeze before Resend transmission completes.
3. **Production Env Hygiene:** Confirm `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is not defined in Vercel and `ADMIN_REGISTRATION_ENABLED=false` is set.

---

## H. RECOMMENDED NEXT ACTIONS

1. **Priority 1 (Serverless Reliability & Concurrency — Phase 4.1 Hardening):**
   - Switch unawaited email calls in `forgot-password/route.ts` and `reset-password/route.ts` (and optionally public enquiry routes) to `after()` (`next/server`) `[SEC-M2]`.
   - Wrap `accept-invitation/route.ts` and `reset-password/route.ts` token consumption + `Admin` writes in MongoDB transactions (`mongoose.startSession()` / `withTransaction`), verifying Atlas replica-set transaction support in your cluster `[SEC-M1]`.
   - Add optimistic `resendCount` check and cooldown to `invitations/[id]/resend/route.ts` `[SEC-M3]`.
   - Strip query parameters (`?token=...`) from `data.click.link` and `payload` in `src/app/api/webhooks/resend/route.ts`, and verify Click Tracking is disabled in Resend `[SEC-M4]`.
2. **Priority 2 (Defense-in-Depth & API Polish):**
   - Fix `EmailLog` post-send `try/catch` isolation in `src/lib/email.ts` `[SEC-L1]`.
   - Add `metadata.targetEmail` fallback in `src/app/api/admin/users/route.ts` `[SEC-L2]`.
   - Sanitize `reconcile/route.ts` 500 error `[SEC-L3]`, guard `NaN` pagination params `[SEC-L4]`, narrow `src/lib/cors.ts` `[SEC-L5]`, and configure security headers in `next.config.ts` `[SEC-L6]`.
   - Remove `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` from `.env.local` once local login testing is no longer needed, and run `npm audit fix` (for `mongodb@>=7.9.0`) when updating dependencies.
3. **Priority 3 (Live Verification Post-Domain Config):**
   - Verify Resend custom domain DNS, deploy to preview/production only after approval, and run live E2E smoke tests for login, Admin invitation creation/resend/revocation/activation, forgot-password, and session invalidation across two browsers.

---

## I. FINAL PRODUCTION READINESS VERDICT

**2. PRODUCTION READY WITH MINOR FIXES**

**Reasoning:** Zero Critical and zero High security vulnerabilities were found across authentication, authorization, session security, Superadmin protection, CSRF, or token cryptography. All automated TypeScript, ESLint, test (`auth-rbac-session`, `phase3-user-management`, `phase4-invitations-recovery`), and Next.js production build checks pass. Resolving the Vercel serverless `after()` email lifecycle (`SEC-M2`), Resend custom domain verification (`SEC-I2` / `SEC-M4`), and transactional token-consumption hardening (`SEC-M1` / `SEC-M3`) will raise operational reliability to full production standards.

---

## 18. FINAL CONFIRMATION

- **No source code was modified.**
- **No database records were modified.** *(Automated test suites ran read/cleanup checks solely on temporary isolated synthetic records removed in `finally`, leaving existing Superadmin/user collections untouched.)*
- **No database indexes were modified.**
- **No emails were sent.** *(Automated tests stubbed Resend `Emails.prototype.send` in-process.)*
- **No dependencies were installed or updated.**
- **No Git commits were created.**
- **No code was pushed.**
- **No deployment occurred.**

**Checks Not Completed in This Read-Only Audit:**
- Live end-to-end delivery through the external Resend API with a verified production domain.
- Headless browser UI automation against React frontend routes (`/users`, `/accept-invitation`, `/forgot-password`, `/reset-password`).
- Live Atlas replica-set multi-document transaction runtime verification (no transaction code is currently implemented in the repository on disk).
