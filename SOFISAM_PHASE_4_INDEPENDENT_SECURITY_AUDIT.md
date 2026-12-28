# SOFISAM Backend — Phase 4 Independent Security & Reliability Audit

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Scope:** Phase 4 — Secure Admin Invitations, Account Activation & Password Recovery (and Phases 1–3 security foundations)  
**Audit Mode:** Strictly Read-Only (Zero code edits, zero `.env` / DB modifications, zero live emails sent, zero commits/pushes/deployments)  
**Audit Date:** 2026-12-28  

---

## 1. Executive Summary

An independent, read-only source-code and validation review was performed across all Phase 4 models, token utilities, API route handlers, frontend pages/modals, email dispatch templates, audit logging, and automated tests, together with their underlying Phase 1–3 security foundations.

**Conclusion:** The Phase 4 implementation satisfies all 11 critical security properties verified during the audit. Single-use tokens use 256-bit CSPRNG entropy and are stored exclusively as SHA-256 hex digests, invitation and reset consumption use atomic MongoDB `findOneAndUpdate` filters checking `status: 'pending'` and `expiresAt > now`, Superadmin-only boundaries (`requireSuperAdmin()`) and CSRF/Origin validation (`verifyAdminCsrf()`) are consistently enforced, and password resets atomically increment `tokenVersion` via `updateAdminPasswordWithInvalidation()`.

No Critical or High vulnerabilities were identified. Three **Medium** reliability/race-condition findings (non-transactional token consumption ahead of secondary writes, unawaited serverless background email dispatches via fire-and-forget promises, and concurrent resend races) and four **Low** findings were identified and are documented below with prioritized remediation steps.

**Final Verdict:** **PASS WITH MINOR RECOMMENDATIONS**

---

## 2. Verified Implementation Details

All critical security claims from `SOFISAM_PHASE_4_IMPLEMENTATION_REPORT.md` were independently verified against actual source files:

1. **Superadmin-Only Invitation Management:**
   - Verified in `src/app/api/admin/users/invitations/route.ts` (`GET`, `POST`), `src/app/api/admin/users/invitations/[id]/resend/route.ts` (`POST`), and `src/app/api/admin/users/invitations/[id]/revoke/route.ts` (`POST`): all four handlers execute `await requireSuperAdmin()`, which resolves the HTTP-only HS256 JWT via `resolveCurrentAdminSession()` in `src/lib/auth.ts`, verifies MongoDB existence, `isActive`, `tokenVersion`, `passwordChangedAt`, `!mustChangePassword`, and `role === 'super_admin'`. State-changing handlers enforce `verifyAdminCsrf(request)`. UI `/users` wraps `UsersManagementContent` in `<DashboardLayout requiredRole="super_admin">`.
2. **Role & Privileged Field Injection Blocked:**
   - `POST /api/admin/users/invitations` rejects `'role' in rawBody` (`403`), rejects `'tokenHash' | 'invitedBy' | 'status'` (`400`), and hardcodes `role: 'admin'`.
   - `POST /api/admin/accept-invitation` rejects `'role' in rawBody` (`403`), rejects `'isActive' | 'tokenVersion' | '_id' | 'adminId' | 'createdBy' | 'invitedBy'` (`400`), and hardcodes `role: 'admin'`, `isActive: true`, `mustChangePassword: false`.
   - `AdminSchema` (`src/models/Admin.ts`) maintains a partial unique index `{ role: 1 }` with `{ unique: true, partialFilterExpression: { role: 'super_admin' } }` and forbids `replaceOne`, `findOneAndReplace`, and aggregation pipeline updates.
   - `ADMIN_REGISTRATION_ENABLED` remains disabled (`POST /api/admin/register` returns `403` when `!== 'true'` or when a `super_admin` exists).
3. **Cryptographic Token Generation & Hash-Only Storage:**
   - `generateSecureToken()` (`src/lib/tokens.ts`) generates `crypto.randomBytes(32).toString('base64url')` and computes `hashToken()` via `crypto.createHash('sha256').update(rawToken).digest('hex')`.
   - `AdminInvitation` (`src/models/AdminInvitation.ts`) and `AdminPasswordReset` (`src/models/AdminPasswordReset.ts`) persist only `tokenHash` (unique index), strip `tokenHash` in `toJSON`, and routes exclude `-tokenHash` from queries/responses.
4. **Expiry, Revocation, Superseding & Single-Use Enforcement:**
   - Server queries explicitly require `expiresAt > now` (`new Date()`), never relying solely on MongoDB's asynchronous TTL monitor (`expires: 0`).
   - `resend` generates a fresh `tokenHash` and replaces it atomically, invalidating prior links; `revoke` atomically transitions `status: 'pending'` to `'revoked'`.
   - `POST /api/admin/accept-invitation` and `POST /api/admin/reset-password` atomically match `{ tokenHash, status: 'pending', expiresAt: { $gt: now } }` in `findOneAndUpdate`.
5. **Concurrent Acceptance & Duplicate Email Protection:**
   - Concurrent activation requests cannot both match `status: 'pending'` in `AdminInvitation.findOneAndUpdate`. `Admin.email` also has a schema-level `unique: true` index, and `AdminInvitation` enforces at most one pending invite per email via a partial unique index `{ email: 1 }` for `status: 'pending'`.
6. **Enumeration-Safe Forgot Password & Inactive Account Handling:**
   - `POST /api/admin/forgot-password` returns the exact same HTTP `200` message (`GENERIC_SUCCESS_MESSAGE`) for active, unknown, and inactive emails. Active accounts trigger a 30-minute reset token; inactive accounts (`!admin.isActive`) do not, and `GET`/`POST /api/admin/reset-password` re-verify `admin.isActive` before allowing completion.
7. **Session Invalidation on Password Reset:**
   - `POST /api/admin/reset-password` hashes the password with `bcrypt` cost `12` and calls `updateAdminPasswordWithInvalidation(targetAdmin._id.toString(), newPasswordHash, { mustChangePassword: false })` (`src/lib/auth.ts`), which atomically sets `passwordHash`, `passwordChangedAt`, `mustChangePassword: false`, and `$inc: { tokenVersion: 1 }`. `AdminSchema`'s `pre(['findOneAndUpdate', ...])` hook detects the positive `$inc.tokenVersion` and avoids double-incrementing.
8. **Audit Logging & Secret Sanitization:**
   - `recordAdminActivity()` (`src/lib/activityLog.ts`) filters out metadata keys matching `/password|hash|token|jwt|cookie|secret|authorization/i`. No passwords, hashes, raw tokens, JWTs, or Resend/Mongo secrets appear in API responses, `AdminActivityLog`, or `EmailLog`.

---

## 3. Security & Reliability Findings

No **Critical** or **High** findings were found.

### Medium Severity Findings

#### [M1] Non-Transactional Token Consumption Before Secondary Database Writes
- **Affected Files & Lines:**
  - `src/app/api/admin/accept-invitation/route.ts` lines 173–240
  - `src/app/api/admin/reset-password/route.ts` lines 129–171
- **Details:**
  - In `POST /api/admin/accept-invitation`, `AdminInvitation.findOneAndUpdate` marks the invitation `status: 'accepted'` *before* checking `Admin.findOne({ email })` (`409` duplicate email) and calling `await newAdmin.save()`. If an existing account exists or if `newAdmin.save()` throws a transient MongoDB error, the invitation remains permanently `'accepted'` with `acceptedAdminId: null` — blocking user retry and blocking Superadmin `Resend`/`Revoke` (both require `status: 'pending'`).
  - Similarly, in `POST /api/admin/reset-password`, `AdminPasswordReset.findOneAndUpdate` marks `status: 'used'` *before* invoking `updateAdminPasswordWithInvalidation()`. If MongoDB drops or `updateAdminPasswordWithInvalidation()` fails (`500`), the reset token is permanently consumed (`'used'`) while the old password and active JWT sessions remain valid until a fresh reset is requested.
- **Impact:** Under transient database failures during the 2nd write, users lose their single-use link without account creation or password reset completing (reliability gap; does not weaken security or allow replay).

#### [M2] Fire-and-Forget Email Promises May Be Dropped in Serverless Execution
- **Affected Files & Lines:**
  - `src/app/api/admin/forgot-password/route.ts` lines 102–110 (`sendPasswordResetEmail(...).catch(...)`)
  - `src/app/api/admin/reset-password/route.ts` lines 173–179 (`sendPasswordChangedConfirmationEmail(...).catch(...)`)
- **Details:** Both routes invoke Resend dispatch without `await` so HTTP response timing stays uniform in `forgot-password`. However, on Vercel / AWS Lambda serverless runtimes, returning `NextResponse.json(...)` freezes or terminates the function isolate immediately unless scheduled via `after()` (`next/server`), risking dropped reset/confirmation emails or `EmailLog` records stuck indefinitely in `status: 'queued'`.
- **Note:** Automated tests masked this runtime behavior by delaying `150ms` in `finally` before disconnecting Mongoose; serverless production environments do not keep sockets open post-response without `after()`.

#### [M3] Concurrent Resend Race Can Deliver Out-of-Order Activation Links
- **Affected Files & Lines:**
  - `src/app/api/admin/users/invitations/[id]/resend/route.ts` lines 66–96
- **Details:** Two concurrent `POST /resend` calls (e.g., rapid Superadmin double-click) both pass `existing.status === 'pending'`, sequentially overwrite `tokenHash` via `findOneAndUpdate`, and send two emails with different raw tokens. Whichever Resend HTTP call/SMTP delivery lands second in the recipient inbox can contain the *first* (now superseded) token, causing the invitee's activation attempt to fail with `400`.

### Low Severity Findings

#### [L1] Post-Send `EmailLog` Update Exception Overwrites Send Outcome
- **Affected File & Lines:** `src/lib/email.ts` lines 168–243 (`dispatchAndLogEmail`)
- **Details:** After `options.executeSend()` succeeds (`data.id` returned by Resend), `await EmailLog.findByIdAndUpdate(...)` (lines 195–214) runs inside the same `try` block as the Resend call. If MongoDB throws while updating `EmailLog` to `'sent'`, the `catch` block attempts to mark `EmailLog` `'failed'` and returns `{ success: false }`, misreporting an already-dispatched email as failed.

#### [L2] Invitation Activity Logs Display Generic `"Administrator"` in `/users`
- **Affected File & Lines:** `src/app/api/admin/users/route.ts` lines 113–140; `src/models/AdminActivityLog.ts` line 32; `src/app/(dashboard)/users/page.tsx` line 483
- **Details:** `AdminActivityLogSchema.targetId` has `ref: 'Admin'`. For `ADMIN_INVITATION_CREATED`, `ADMIN_INVITATION_RESENT`, and `ADMIN_INVITATION_REVOKED`, `targetId` stores the `AdminInvitation` ObjectId. `.populate('targetId', 'name email')` therefore resolves to `null`, making `format` output `targetName: 'Administrator'` and `targetEmail: ''` rather than surfacing `metadata.targetEmail` in the `/users` Recent Activity panel.

#### [L3] IP Rate-Limit Header Trust Assumptions & Shared Corporate NAT Buckets
- **Affected Files & Lines:** `src/lib/rateLimit.ts` lines 116–143 (`getClientIp`); `src/app/api/admin/forgot-password/route.ts` lines 49–75
- **Details:** Outside Vercel (`!VERCEL && !VERCEL_ENV`), `getClientIp()` checks `x-real-ip` before `x-forwarded-for`, relying on an upstream reverse proxy to overwrite spoofed `x-real-ip` headers. Additionally, `POST /api/admin/forgot-password` counts *every* POST (including valid resets) against a 5-attempts/15-minute IP limit, which can temporarily lock out distinct admins behind a shared corporate NAT IP.

#### [L4] Minor Non-Network DB Timing Delta in `forgot-password` & Local Resend Sandbox Mode
- **Affected Files & Lines:** `src/app/api/admin/forgot-password/route.ts` lines 81–118; `src/lib/email.ts` lines 35–48
- **Details:**
  - While slow Resend network calls are decoupled, active emails run two extra MongoDB writes (`AdminPasswordReset.updateMany`/`create` and `AdminActivityLog.create`) synchronously before HTTP `200`, introducing a small DB-roundtrip timing difference relative to unknown/inactive emails.
  - `.env.local` sets `RESEND_FROM_EMAIL` to a `@gmail.com` address, causing `getSenderEmail()` to fall back to `'SOFISAM <onboarding@resend.dev>'` (Resend sandbox-only). Real-recipient delivery requires verifying a custom SOFISAM domain in Resend for production.

---

## 4. Key Code & File References

| Finding | File | Function / Symbol / Lines |
| :--- | :--- | :--- |
| `[M1]` | `src/app/api/admin/accept-invitation/route.ts` | `POST` (lines 173–240) |
| `[M1]` | `src/app/api/admin/reset-password/route.ts` | `POST` (lines 129–171) |
| `[M2]` | `src/app/api/admin/forgot-password/route.ts` | `POST` -> `sendPasswordResetEmail` (lines 102–110) |
| `[M2]` | `src/app/api/admin/reset-password/route.ts` | `POST` -> `sendPasswordChangedConfirmationEmail` (lines 173–179) |
| `[M3]` | `src/app/api/admin/users/invitations/[id]/resend/route.ts` | `POST` (lines 66–96) |
| `[L1]` | `src/lib/email.ts` | `dispatchAndLogEmail` (lines 195–243) |
| `[L2]` | `src/app/api/admin/users/route.ts` | `GET` -> `formattedLogs` (lines 113–140) |
| `[L3]` | `src/lib/rateLimit.ts` | `getClientIp` (lines 116–143) |
| `[L4]` | `src/lib/email.ts` | `getSenderEmail` (lines 35–48) |

---

## 5. Concurrency & Failure-Path Analysis

| Scenario | Current Handling | Assessment |
| :--- | :--- | :--- |
| **Invitation consumed, `Admin.save()` fails** | `AdminInvitation` stays `status: 'accepted'` with `acceptedAdminId: null`; returns `500` (or `409` on duplicate). | **Needs hardening (`[M1]`)** — add MongoDB session transaction or compensating revert to `'pending'` on transient save failure. |
| **Reset token consumed, password update fails** | `AdminPasswordReset` stays `status: 'used'`; password/`tokenVersion` unchanged; returns `500`. | **Needs hardening (`[M1]`)** — wrap in MongoDB transaction or restore `'pending'` on transient update error. |
| **Email provider rejects or times out** | `dispatchAndLogEmail` catches errors/rejections, marks `EmailLog` `'failed'`, returns `{ success: false }`; `invitations` creation/resend returns `201`/`200` with `emailWarning`. (`forgot-password` / `reset-password` swallow async `.catch()` logs.) | **Acceptable on invite/resend; serverless caveat (`[M2]`) on recovery**. |
| **Email succeeds, `EmailLog` update fails** | Initial `EmailLog` failure is non-blocking (`catch` at line 133). Post-send `EmailLog` update failure triggers outer `catch` at line 217 and returns `{ success: false }`. | **Minor gap (`[L1]`)** — isolate post-send `EmailLog` update `try/catch`. |
| **Email succeeds, `recordAdminActivity()` fails** | `recordAdminActivity` catches DB errors cleanly and logs via `console.error` without aborting the response. | **Adequate** (non-blocking audit write). |
| **Two concurrent `resend` requests** | Both execute `findOneAndUpdate` against `status: 'pending'` and dispatch separate emails with different tokens. | **Race condition (`[M3]`)** — add optimistic `resendCount` check / short cooldown. |
| **Concurrent invitation acceptance (`Promise.all`)** | Atomic `AdminInvitation.findOneAndUpdate({ tokenHash, status: 'pending', expiresAt: { $gt: now } })` + `Admin.email` unique index. Verified in `tests/phase4-invitations-recovery.test.ts` (`[201, 400]`). | **Strong** — prevents duplicate accounts and replay. |
| **Concurrent password-reset requests / completions** | `forgot-password` marks prior `'pending'` tokens `'invalidated'`; `reset-password` uses atomic `findOneAndUpdate` on `status: 'pending'` and invalidates remaining pending tokens afterwards. | **Strong** — single-use replay prevented. |
| **MongoDB connection loss before token checks** | Public routes connect to MongoDB *before* `checkRateLimit` and catch connection failures cleanly with HTTP `503`. | **Strong** — fails closed without leaking diagnostics. |
| **Duplicate-key `11000` & partial unique index** | `AdminInvitation` partial unique index `{ email: 1 }` (`status: 'pending'`) and `Admin.email` unique index catch `11000` and return HTTP `409`. | **Strong**. |

---

## 6. Email Reliability & Configuration Assessment

- **Sender Resolution (`getSenderEmail()` in `src/lib/email.ts`):** When `RESEND_FROM_EMAIL` is unset or matches `@(gmail|googlemail|yahoo|hotmail|outlook).com`, it automatically substitutes `'SOFISAM <onboarding@resend.dev>'`. This avoids Resend `403` domain-verification failures in local development, **but** restricts outbound delivery to the Resend account owner's verified test inbox until a verified custom domain (e.g., `@sofisam.com`) is configured in production.
- **Link Construction (`getAppBaseUrl()` in `src/lib/tokens.ts`):** Reads `NEXT_PUBLIC_APP_URL` first, then `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`, then `http://localhost:3000`. No domain is hardcoded.
- **Template Hygiene (`src/lib/email-templates/admin-auth.ts`):** Dynamically interpolated fields pass through `escapeHtml()`. Invitation, resend, reset, and confirmation emails omit passwords/hashes and provide both HTML CTA buttons and plain-text URL fallbacks plus UTC expiration notices.
- **`EmailLog` Schema & UI (`src/models/EmailLog.ts`, `src/components/emails/EmailTypeBadge.tsx`):** Properly extended for `'admin_invitation'`, `'admin_password_reset'`, and `'admin_password_changed'`, with no secret leakage (though note `[L1]` and `[M2]` for post-send update and serverless completion reliability).

---

## 7. Rate-Limit & CSRF Assessment

- **Rate-Limit Isolation:** `RATE_LIMIT_SCOPES` (`src/lib/rateLimit.ts`) cleanly isolates Phase 4 endpoints (`public_invite_ip`, `public_forgot_ip`, `public_reset_ip`) from `admin_login_ip` (`MAX_ATTEMPTS = 5`, `WINDOW_MS = 15 min`). `DISABLE_LOCAL_LOGIN_RATE_LIMIT` applies solely to `POST /api/admin/login` and strictly requires `NODE_ENV === 'development' && !VERCEL && !VERCEL_ENV`.
- **Proxy IP Handling:** On Vercel (`VERCEL` / `VERCEL_ENV`), `getClientIp()` prioritizes `x-vercel-forwarded-for`, falling back to normalized `x-real-ip` and rightmost valid `x-forwarded-for`. Non-Vercel proxy deployments must strip untrusted `x-real-ip` headers upstream (`[L3]`).
- **CSRF / Origin Enforcement (`src/lib/csrf.ts`):** `verifyAdminCsrf()` deliberately excludes `FRONTEND_URL`, rejects `sec-fetch-site: cross-site`, and validates exact `Origin` / `Referer` equality against the backend origin on every Phase 4 `POST` endpoint (`invitations`, `resend`, `revoke`, `accept-invitation`, `forgot-password`, `reset-password`). Safe `GET` token-validation endpoints rely on high-entropy tokens + rate limiting rather than CSRF headers.

---

## 8. Independent Validation Command Results

Executed in read-only mode in `sofisam-backend` without altering source files, `.env.local`, or database records:

| Command | Result | Observed Details |
| :--- | :--- | :--- |
| `npx tsc --noEmit` | **Passed** (Exit `0`) | Zero TypeScript errors across app and tests |
| `npm run lint` | **Passed** (Exit `0`) | `eslint` completed with zero errors and zero warnings |
| `npm test` | **Passed** (Exit `0`) | Executed `tests/auth-rbac-session.test.ts` (`✓ Automated authentication tests (12/12) passed`), `tests/phase3-user-management.test.ts` (`ALL PHASE 3 ... TESTS PASSED`), and `tests/phase4-invitations-recovery.test.ts` (`ALL PHASE 4 ... TESTS PASSED.`); Phase 4 stubbed `Emails.prototype.send` in-process so `EmailLog` and HTML/text extraction ran without sending external mail |
| `npm run build` | **Passed** (Exit `0`) | Next.js `16.4.6` (Turbopack) built all 22 static/dynamic routes (Note: existing framework warning about `middleware` convention deprecation vs. `proxy`, non-fatal) |

**Test Coverage Limitations Noted:**
- `tests/phase4-invitations-recovery.test.ts` stubs `Emails.prototype.send` (so live Resend HTTP delivery is not exercised by automated tests), does not test HTTP calls to the React client pages (`/users`, `/accept-invitation`, `/forgot-password`, `/reset-password`) in a headless browser, and does not inject a mid-request MongoDB failure between `findOneAndUpdate` token consumption and secondary `Admin` writes (`[M1]`).

---

## 9. Manual Verification Still Required

1. **Real Resend Custom-Domain Delivery:** Verify DNS (`SPF`/`DKIM`) in Resend, set a verified custom sender in `RESEND_FROM_EMAIL`, and test live delivery of invitation, resend, reset, and password-changed confirmation emails from the UI/deployed environment.
2. **End-to-End Browser UI Walkthrough:**
   - Log in as Superadmin at `/login`, open `/users`, send/resend/revoke invitations via modals, and inspect the Activity Log and `/emails` dashboard.
   - Open `/accept-invitation?token=...` in a fresh browser context, verify strength meter and activation, and sign in.
   - Test `/forgot-password` -> `/reset-password?token=...`, confirming an active parallel browser session is logged out (`401`) on completion.
3. **Production Deployment Verification:** Confirm `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is absent in Vercel, `ADMIN_REGISTRATION_ENABLED=false`, and `NEXT_PUBLIC_APP_URL` matches the exact production HTTPS origin.

---

## 10. Recommended Fixes (Prioritised by Severity)

1. **[Priority 1 — Medium (`[M1]`)] Wrap Token Consumption + Account/Password Writes in MongoDB Transactions or Compensating Rollback:**
   - In `accept-invitation/route.ts` and `reset-password/route.ts`, use `mongoose.startSession()` (`session.withTransaction(...)`) on MongoDB Atlas replica sets (or catch transient errors on `newAdmin.save()` / `updateAdminPasswordWithInvalidation()` to restore `status: 'pending'` safely). Pre-check `Admin` email conflicts on `accept-invitation` cleanly.
2. **[Priority 2 — Medium (`[M2]`)] Use `next/server` `after()` for Non-Blocking Email Dispatch:**
   - Wrap `sendPasswordResetEmail(...)` and `sendPasswordChangedConfirmationEmail(...)` in `after(() => ...)` from `next/server` so Next.js/Vercel serverless isolates keep execution alive until Resend dispatch and `EmailLog` updates finish while preserving constant-time response privacy.
3. **[Priority 3 — Medium (`[M3]`)] Prevent Concurrent `Resend` Races:**
   - Filter `AdminInvitation.findOneAndUpdate` in `resend/route.ts` by `{ _id: id, status: 'pending', resendCount: existing.resendCount }` (returning `409` on race collision) and enforce a brief resend cooldown (e.g., 30–60s).
4. **[Priority 4 — Low (`[L1]`, `[L2]`, `[L3]`, `[L4]`)] Reliability & UX Polish:**
   - Wrap the post-send `EmailLog.findByIdAndUpdate` in `src/lib/email.ts` in an isolated `try/catch` so a database hiccup after Resend accepts a message does not report `success: false`.
   - Update `formattedLogs` in `src/app/api/admin/users/route.ts` to read `log.metadata?.targetEmail` when `target` is null (invitation events).
   - Document upstream reverse-proxy `x-real-ip` stripping for non-Vercel hosts, consider composite email+IP rate limiting for shared NAT environments on `forgot-password`, and configure a verified Resend sending domain before production launch.

---

## 11. Final Verdict

**VERDICT: `PASS WITH MINOR RECOMMENDATIONS`**

The Phase 4 invitation, activation, and password-recovery implementation is cryptographically sound, enforces Superadmin-only boundaries and CSRF checks consistently, prevents privilege escalation and account enumeration at the HTTP boundary, invalidates sessions cleanly on password reset, and passes `npm test`, `npx tsc --noEmit`, `npm run lint`, and `npm run build` cleanly. Addressing `[M1]`–`[M3]` before or alongside production deployment is recommended for maximum serverless reliability under transient database errors or rapid concurrent requests.
