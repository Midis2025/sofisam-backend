# SOFISAM Backend — Phase 4 Implementation Report

**Phase:** Phase 4 — Secure Admin Invitations, Account Activation & Password Recovery  
**Environment:** Local Development (`sofisam-backend`, MongoDB Atlas `sofisam_admin`)  
**Status:** Complete & Locally Verified (`npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` all exited `0`)  
**Git / Deployment Status:** Local workspace only — zero commits, zero GitHub pushes, zero Vercel deployments, zero changes to existing production/Superadmin credentials or records.

---

## 1. Initial Architecture Assessment

Phase 4 builds directly on the Phase 1, Phase 2, Phase 2.1, and Phase 3 security foundations:

- **Single Superadmin Invariant & RBAC (`src/lib/auth.ts`, `src/models/Admin.ts`):**
  - Central session resolution enforces HS256 JWT signature, expiry, MongoDB existence, `isActive`, `tokenVersion` equality, and `passwordChangedAt`.
  - Superadmin-only routes use `requireSuperAdmin()` + `verifyAdminCsrf(request)`.
  - Admin-created accounts are fixed at `role: 'admin'`; client-supplied `role` or security fields (`isActive`, `tokenVersion`, `invitedBy`, etc.) are rejected with `403`/`400`.
- **Middleware & Public Auth Routes (`src/middleware.ts`):**
  - `PROTECTED_PREFIXES` covers `['/dashboard', '/enquiries', '/newsletter', '/emails', '/users', '/settings', '/change-password']`.
  - `/forgot-password`, `/reset-password`, and `/accept-invitation` remain outside `PROTECTED_PREFIXES` so unauthenticated or password-recovering recipients can complete activation or recovery workflows safely.
- **Session Invalidation (`updateAdminPasswordWithInvalidation`):**
  - Password recovery reuses `updateAdminPasswordWithInvalidation` in `src/lib/auth.ts`, performing an atomic update (`passwordHash`, `passwordChangedAt`, optional `mustChangePassword: false`, `$inc: { tokenVersion: 1 }`) without double-incrementing `tokenVersion`.
- **MongoDB-Backed Rate Limiting (`src/lib/rateLimit.ts`):**
  - Extended `RATE_LIMIT_SCOPES` with three dedicated public scopes (`publicAdminInvitation`, `publicForgotPassword`, `publicResetPassword`) using `getClientIp(request)` and connecting to MongoDB before checking limits.

---

## 2. Existing Email Infrastructure Assessment

Inspection of `src/lib/email.ts`, `src/lib/email-branding.ts`, `src/models/EmailLog.ts`, and `src/components/emails/EmailTypeBadge.tsx` established:

- **Provider & Audit Pipeline:** `src/lib/email.ts` integrates Resend (`Resend` SDK v6) via `getResendClient()` and dispatches every message through `dispatchAndLogEmail()`, which records delivery state in the `EmailLog` MongoDB collection.
- **Sender Resolution (`getSenderEmail()`):** Reads `RESEND_FROM_EMAIL` from environment configuration and automatically falls back to `'SOFISAM <onboarding@resend.dev>'` when unset or when an unverified webmail domain (`gmail.com`, `googlemail.com`, `yahoo.com`, `hotmail.com`, `outlook.com`) is supplied.
  - **Production Domain Note:** In `.env.local`, `RESEND_FROM_EMAIL` currently uses a `@gmail.com` address, causing local dispatches to fall back to `onboarding@resend.dev` (Resend sandbox mode only delivers to the Resend account owner's verified email until a custom domain such as `sofisam.com` is verified in Resend).
- **Schema & UI Compatibility:** `EmailLog` (`src/models/EmailLog.ts`), `EmailType` (`src/types/index.ts`), and `EmailTypeBadge` (`src/components/emails/EmailTypeBadge.tsx`) previously only allowed `'admin_notification'`, `'customer_acknowledgement'`, and `'newsletter_welcome'`. Phase 4 extended all three to support `'admin_invitation'`, `'admin_password_reset'`, and `'admin_password_changed'`.
- **Base URL Resolution (`getAppBaseUrl()` in `src/lib/tokens.ts`):** Resolves `NEXT_PUBLIC_APP_URL`, falling back to `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL`, or `http://localhost:3000` with no hardcoded domain.

---

## 3. Files Created and Modified

### Created Files
- `src/models/AdminInvitation.ts` — Invitation persistence schema, indexes, and `toJSON` redaction.
- `src/models/AdminPasswordReset.ts` — Password-reset token schema, indexes, and `toJSON` redaction.
- `src/lib/tokens.ts` — CSPRNG token generator, SHA-256 hashing (`hashToken`), configurable expiry helpers, and canonical base URL resolver (`getAppBaseUrl`).
- `src/lib/email-templates/admin-auth.ts` — Responsive HTML & plain-text SOFISAM email templates for admin invitation, invitation resend, password reset, and password-changed confirmation.
- `src/app/api/admin/users/invitations/route.ts` — `GET` and `POST` handlers for Superadmin invitation listing and creation.
- `src/app/api/admin/users/invitations/[id]/resend/route.ts` — `POST` handler for regenerating token/expiry and resending a pending invitation.
- `src/app/api/admin/users/invitations/[id]/revoke/route.ts` — `POST` handler for atomically revoking a pending invitation.
- `src/app/api/admin/accept-invitation/route.ts` — `GET` token validation and `POST` atomic activation + `admin` account creation.
- `src/app/api/admin/forgot-password/route.ts` — `POST` enumeration-safe password recovery request handler.
- `src/app/api/admin/reset-password/route.ts` — `GET` token validation and `POST` atomic password reset + session invalidation.
- `src/components/users/PasswordStrengthMeter.tsx` — Shared password criteria validator and visual strength meter component.
- `src/components/users/InvitationModals.tsx` — `InviteAdminModal`, `ResendInvitationModal`, and `RevokeInvitationModal` UI components.
- `src/app/(auth)/forgot-password/page.tsx` — Public SOFISAM password recovery request page.
- `src/app/(auth)/reset-password/page.tsx` — Public token-validated password reset completion page.
- `src/app/(auth)/accept-invitation/page.tsx` — Public token-validated invitation acceptance and password setup page.
- `tests/phase4-invitations-recovery.test.ts` — Automated Phase 4 security, concurrency, expiry, rate-limit, and audit-log test suite.

### Modified Files
- `src/types/index.ts` — Added Phase 4 `EmailType`, `AdminActivityActionType`, `AdminInvitationStatus`, and `AdminInvitationItem` types.
- `src/models/EmailLog.ts` — Added `'admin_invitation' | 'admin_password_reset' | 'admin_password_changed'` to `emailType` enum.
- `src/components/emails/EmailTypeBadge.tsx` — Added badge rendering for Phase 4 email types.
- `src/models/AdminActivityLog.ts` — Added 6 Phase 4 audit actions to `AdminActivityAction` and enum.
- `src/lib/rateLimit.ts` — Added `publicAdminInvitation`, `publicForgotPassword`, and `publicResetPassword` scopes to `RATE_LIMIT_SCOPES`.
- `src/lib/validation.ts` — Added `inviteAdminSchema`, `acceptInvitationSchema`, `forgotPasswordSchema`, and `completePasswordResetSchema`.
- `src/lib/email.ts` — Added `sendAdminInvitationEmail`, `sendPasswordResetEmail`, and `sendPasswordChangedConfirmationEmail`.
- `src/components/users/UserModals.tsx` — Refactored to consume shared `PasswordStrengthMeter` and `getPasswordCriteria`.
- `src/app/(auth)/login/page.tsx` — Added `"Forgot password?"` link pointing to `/forgot-password`.
- `src/app/(dashboard)/users/page.tsx` — Added `"Invite Admin"` trigger, `Administrator Invitations` section (status badges, created/expiry timestamps, resend/revoke actions), and modals.
- `package.json` — Added `tests/phase4-invitations-recovery.test.ts` to the `"test"` script.

---

## 4. Database Models and Indexes Introduced

Existing `Admin` production/Superadmin records were not modified or migrated. Two dedicated MongoDB collections were introduced:

### `AdminInvitation` (`src/models/AdminInvitation.ts`)
- **Fields:** `email` (normalized lowercase), `tokenHash` (SHA-256 hex digest), `role` (`enum: ['admin']`), `status` (`'pending' | 'accepted' | 'revoked' | 'expired'`), `invitedBy` (`ObjectId` ref `Admin`), `acceptedAdminId` (`ObjectId | null`), `resendCount`, `lastSentAt`, `expiresAt`, `acceptedAt`, `revokedAt`, `revokedBy`, `createdAt`, `updatedAt`.
- **`toJSON` transform:** Strips `tokenHash` and `__v`.
- **Indexes:**
  - `tokenHash`: `{ unique: true, index: true }`
  - Partial unique index `{ email: 1 }` with `{ unique: true, partialFilterExpression: { status: 'pending' } }` — enforces at most one active pending invitation per email atomically.
  - Compound index `{ email: 1, status: 1 }` and `{ status: 1, createdAt: -1 }`.
  - `status`: `{ index: true }`, `invitedBy`: `{ index: true }`.
  - TTL index on `expiresAt`: `{ index: { expires: 0 } }`. Server queries always check `expiresAt > now` directly rather than waiting for MongoDB's background TTL monitor.

### `AdminPasswordReset` (`src/models/AdminPasswordReset.ts`)
- **Fields:** `adminId` (`ObjectId` ref `Admin`), `email`, `tokenHash` (SHA-256 hex digest), `status` (`'pending' | 'used' | 'invalidated'`), `expiresAt`, `usedAt`, `requestedIp`, `createdAt`, `updatedAt`.
- **`toJSON` transform:** Strips `tokenHash` and `__v`.
- **Indexes:**
  - `tokenHash`: `{ unique: true, index: true }`
  - Compound index `{ adminId: 1, status: 1 }`
  - `adminId`, `email`, `status`: indexed
  - TTL index on `expiresAt`: `{ index: { expires: 0 } }`. Server queries always enforce `status: 'pending'` and `expiresAt: { $gt: now }`.

---

## 5. Invitation Workflow

1. **Creation (`POST /api/admin/users/invitations`):**
   - Superadmin-only (`requireSuperAdmin()`, `verifyAdminCsrf()`).
   - Rejects client-supplied `role` (`403`) or internal fields `tokenHash`/`invitedBy`/`status` (`400`).
   - Validates & normalizes email; returns `409` if an `Admin` already exists for that email or if an unexpired `pending` invitation already exists (and catches MongoDB `11000` race conflicts cleanly).
   - Generates a 256-bit `base64url` token via `generateSecureToken()`, persists only `tokenHash` with `role: 'admin'` and 24-hour default expiry (`getInvitationExpiryMs()`), sends the activation email, and writes `ADMIN_INVITATION_CREATED`.
2. **Resend (`POST /api/admin/users/invitations/[id]/resend`):**
   - Superadmin-only + CSRF. Only permitted when `status === 'pending'` and no matching `Admin` exists yet.
   - Atomically rotates `tokenHash`, sets a fresh `expiresAt`, updates `lastSentAt`, increments `resendCount`, sends a reminder email (superseding any prior activation link), and logs `ADMIN_INVITATION_RESENT`.
3. **Revoke (`POST /api/admin/users/invitations/[id]/revoke`):**
   - Superadmin-only + CSRF. Atomically transitions `status` from `'pending'` to `'revoked'`, records `revokedAt`/`revokedBy`, and logs `ADMIN_INVITATION_REVOKED`.
4. **Validation & Acceptance (`GET` & `POST /api/admin/accept-invitation`):**
   - Rate-limited by IP (`publicAdminInvitation`). `GET` checks token hash, `status === 'pending'`, `expiresAt > now`, and non-existence of the email in `Admin`.
   - `POST` verifies CSRF, rejects `role` (`403`) and security fields (`400`), validates `acceptInvitationSchema`, and **atomically consumes** the invitation via `AdminInvitation.findOneAndUpdate({ tokenHash, status: 'pending', expiresAt: { $gt: now } }, { $set: { status: 'accepted', acceptedAt: now } })`.
   - Hashes the chosen password with `bcrypt` cost `12`, creates the `Admin` with `role: 'admin'`, `isActive: true`, `mustChangePassword: false`, `createdBy: consumedInvitation.invitedBy`, links `acceptedAdminId`, clears rate limits on success, and logs `ADMIN_INVITATION_ACCEPTED`.

---

## 6. Password Recovery Workflow

1. **Request (`POST /api/admin/forgot-password`):**
   - Verifies CSRF/Origin and applies MongoDB-backed IP rate limiting (`publicForgotPassword`, max 5 requests per 15-minute window).
   - Always returns HTTP `200` with the exact same generic message (`"If an eligible administrator account exists for that email address, password reset instructions have been sent."`) whether the email exists, does not exist, or belongs to an inactive account.
   - For active matching accounts: marks prior `'pending'` tokens `'invalidated'`, creates a new `AdminPasswordReset` with SHA-256 `tokenHash` and 30-minute default expiry (`getPasswordResetExpiryMs()`), dispatches `sendPasswordResetEmail()` asynchronously so timing stays uniform, and logs `ADMIN_PASSWORD_RESET_REQUESTED`.
2. **Validate & Complete (`GET` & `POST /api/admin/reset-password`):**
   - Rate-limited by IP (`publicResetPassword`). `GET` verifies unused, unexpired `tokenHash` and active target `Admin`.
   - `POST` verifies CSRF and `completePasswordResetSchema`, **atomically consumes** the reset record via `AdminPasswordReset.findOneAndUpdate({ tokenHash, status: 'pending', expiresAt: { $gt: now } }, { $set: { status: 'used', usedAt: now } })`, hashes the new password (`bcrypt` cost `12`), and invokes `updateAdminPasswordWithInvalidation(..., { mustChangePassword: false })` — updating `passwordHash`, `passwordChangedAt`, clearing `mustChangePassword`, and incrementing `tokenVersion` atomically.
   - Invalidates any remaining `'pending'` reset tokens for that user, logs `ADMIN_PASSWORD_RESET_COMPLETED`, and sends `sendPasswordChangedConfirmationEmail()`.

---

## 7. Security Safeguards

- **CSPRNG + SHA-256 At-Rest Hashing:** Raw 32-byte (`256-bit`) `base64url` tokens exist only in outbound URLs and email dispatch memory; MongoDB stores only the 64-char SHA-256 hex digest.
- **Single-Use Atomic Token Consumption:** Both `/api/admin/accept-invitation` and `/api/admin/reset-password` use `findOneAndUpdate` matching `status: 'pending'` and `expiresAt: { $gt: now }` so concurrent replay attempts yield at most one success and reject all losers (`400`).
- **Role-Escalation & Privilege Boundaries:** Invitation creation and acceptance reject client-supplied `role` (`403`) and hardcode `role: 'admin'`. Public registration (`ADMIN_REGISTRATION_ENABLED=false`) remains disabled. Only `requireSuperAdmin()` can invite, list, resend, or revoke invitations.
- **Enumeration Resistance:** `POST /api/admin/forgot-password` returns identical HTTP `200` status and JSON payload for unknown, inactive, and active emails and decouples outbound email sending from response timing.
- **Session Invalidation:** Completing a password reset increments `tokenVersion` and sets `passwordChangedAt`, immediately invalidating all previously issued JWTs (`401` on subsequent API requests) and requiring fresh login.
- **CSRF & Rate Limiting:** State-changing endpoints enforce `verifyAdminCsrf(request)`, and public invitation/recovery routes connect to MongoDB first and enforce dedicated IP rate-limit scopes (`publicAdminInvitation`, `publicForgotPassword`, `publicResetPassword`).

---

## 8. API Endpoint Inventory

| Method | Path | Auth / Role | CSRF | Rate Limit Scope | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/users/invitations` | `requireSuperAdmin()` (`401`/`403`) | No | Session-gated | List invitations (excludes `tokenHash`) & pending metrics |
| `POST` | `/api/admin/users/invitations` | `requireSuperAdmin()` (`401`/`403`) | Yes | Session-gated | Create single-use invitation & dispatch email |
| `POST` | `/api/admin/users/invitations/[id]/resend` | `requireSuperAdmin()` (`401`/`403`) | Yes | Session-gated | Rotate tokenHash/expiry & resend pending invitation |
| `POST` | `/api/admin/users/invitations/[id]/revoke` | `requireSuperAdmin()` (`401`/`403`) | Yes | Session-gated | Atomically revoke pending invitation |
| `GET` | `/api/admin/accept-invitation` | Public (token-gated) | No | `publicAdminInvitation` | Validate activation token & return invited email |
| `POST` | `/api/admin/accept-invitation` | Public (token-gated) | Yes | `publicAdminInvitation` | Consume token atomically & create active `admin` |
| `POST` | `/api/admin/forgot-password` | Public | Yes | `publicForgotPassword` | Enumeration-safe password reset request dispatch |
| `GET` | `/api/admin/reset-password` | Public (token-gated) | No | `publicResetPassword` | Validate password reset token |
| `POST` | `/api/admin/reset-password` | Public (token-gated) | Yes | `publicResetPassword` | Consume token, reset password, bump `tokenVersion` |

---

## 9. UI Changes

- **`src/app/(dashboard)/users/page.tsx` & `src/components/users/InvitationModals.tsx`:**
  - Added Superadmin `"Invite Admin"` button opening `InviteAdminModal` (with email validation, feedback banner, and sandbox delivery warning support).
  - Added `Administrator Invitations` section with status filter/badges (`Pending`, `Accepted`, `Revoked`, `Expired`), created/last-sent/expiry dates, resend count, and `Resend` / `Revoke` buttons backed by confirmation modals (`ResendInvitationModal`, `RevokeInvitationModal`).
- **`src/app/(auth)/login/page.tsx`:**
  - Added `"Forgot password?"` navigation link to `/forgot-password`.
- **`src/app/(auth)/forgot-password/page.tsx`:**
  - SOFISAM-branded email submission form displaying the generic privacy-preserving confirmation message and link back to `/login`.
- **`src/app/(auth)/reset-password/page.tsx`:**
  - Wrapped in React `<Suspense>`; validates query `token` asynchronously via `GET /api/admin/reset-password`, renders strong password inputs with visibility toggles and shared `PasswordStrengthMeter`, and guides the user to `/login` on completion.
- **`src/app/(auth)/accept-invitation/page.tsx`:**
  - Wrapped in React `<Suspense>`; validates query `token` asynchronously via `GET /api/admin/accept-invitation`, displays read-only invited email, captures full name and password with `PasswordStrengthMeter`, activates the `admin` account, and links to `/login`.
- **`src/components/users/PasswordStrengthMeter.tsx` & `src/components/users/UserModals.tsx`:**
  - Extracted shared password criteria validation (`getPasswordCriteria`) and UI strength bar (`PasswordStrengthMeter`) across user creation, invitation acceptance, and password reset.

---

## 10. Email Template Details

Implemented in `src/lib/email-templates/admin-auth.ts` and dispatched via `src/lib/email.ts`:

1. **Admin Invitation (`renderAdminInvitationEmailHtml` / `Text`):** `'admin_invitation'` — SOFISAM branding (`getEmailLogoHtml`), clear `"Activate Administrator Account"` button, URL fallback, explicit UTC expiry timestamp, and security notice. Never includes passwords.
2. **Invitation Resend (`isResend: true`):** Supersedes prior activation link messaging with updated expiry notice.
3. **Password Reset (`renderPasswordResetEmailHtml` / `Text`):** `'admin_password_reset'` — `"Reset Administrator Password"` CTA button, plain-text fallback, UTC expiry timestamp, and unauthorized-request security warning.
4. **Password Changed Confirmation (`renderPasswordChangedEmailHtml` / `Text`):** `'admin_password_changed'` — Notifies administrator with change timestamp and notes that all existing sessions were revoked.

---

## 11. Audit Logging Changes

Extended `AdminActivityAction` (`src/models/AdminActivityLog.ts`) and `AdminActivityActionType` (`src/types/index.ts`) with:

- `ADMIN_INVITATION_CREATED` — Logs `actorId` (Superadmin), `targetId` (invitation ID), `targetEmail`, `expiresAt`, `emailDispatched`.
- `ADMIN_INVITATION_RESENT` — Logs `actorId`, `targetId`, `targetEmail`, `resendCount`, `expiresAt`, `emailDispatched`.
- `ADMIN_INVITATION_REVOKED` — Logs `actorId`, `targetId`, `targetEmail`.
- `ADMIN_INVITATION_ACCEPTED` — Logs `actorId`/`targetId` (new Admin ID), `invitationId`, `invitedBy`, `email`.
- `ADMIN_PASSWORD_RESET_REQUESTED` — Logs `actorId`/`targetId` (target Admin ID), `expiresAt`.
- `ADMIN_PASSWORD_RESET_COMPLETED` — Logs `actorId`/`targetId` (target Admin ID), `email`.

No raw tokens, plaintext passwords, bcrypt hashes, JWTs, or email-provider secrets are recorded in audit metadata.

---

## 12. Automated Test Coverage

`tests/phase4-invitations-recovery.test.ts` executes directly against local Next.js route handlers and MongoDB Atlas (`sofisam_admin`), mocking `next/headers` cookies and intercepting `Resend` `Emails.prototype.send` so `EmailLog` and full HTML/text token extraction run without sending live network mail to `@example.invalid` synthetic addresses.

Verified assertions:
1. Cryptographic token generation (`>= 32` chars, unique, `hashToken` produces 64-char SHA-256 hex digest differing from raw token).
2. Unauthenticated (`401`) and regular Admin (`403`) rejection on invitation list, create, resend, and revoke endpoints.
3. Cross-origin CSRF (`403`) enforcement on invitation create, accept-invitation, forgot-password, and reset-password.
4. Privilege escalation protection: `role: 'super_admin'` rejected (`403`) on invitation creation and acceptance; duplicate existing Admin/Superadmin email rejected (`409`); duplicate active pending invitation rejected (`409`).
5. `tokenHash` excluded from `POST` and `GET` API responses; raw token never stored in MongoDB.
6. Resend invalidates previous invitation link (`400`) and activates new link (`200`), incrementing `resendCount`.
7. Successful activation creates `admin` with bcrypt cost-12 hash, `mustChangePassword: false`, allows immediate login (`POST /api/admin/login` -> `200`), and blocks token reuse (`400`).
8. Concurrent activation race (`Promise.all`) produces exactly one `201` and one `400`.
9. Revoked and expired invitations are rejected (`400`) on both `GET` and `POST`, even before MongoDB TTL cleanup.
10. `POST /api/admin/forgot-password` returns identical `200` JSON across active, nonexistent, and inactive emails; never dispatches reset emails to unknown/inactive accounts; enforces `429` after 5 requests.
11. Password reset rejects expired (`400`) and replayed (`400`) tokens, hashes new password with bcrypt, sets `passwordChangedAt`, increments `tokenVersion`, immediately invalidates prior JWT (`401` on `GET /api/admin/me`), logs out old sessions, and allows login with the new password.
12. Rate limiting (`429`) enforced on repeated invalid `accept-invitation` and `reset-password` verification requests.
13. All 6 `AdminActivityLog` event types verified present with zero token/password/hash leakage, and Phase 4 `EmailLog` types verified recorded; all synthetic records and test rate-limit keys cleaned up in `finally`.

---

## 13. Exact Command Results

All validation commands were executed locally in `sofisam-backend` after final edits:

| Command | Outcome | Notes |
| :--- | :--- | :--- |
| `npm test` | Passed (Exit `0`) | Ran `tests/auth-rbac-session.test.ts` (12/12 passed), `tests/phase3-user-management.test.ts` (passed), and `tests/phase4-invitations-recovery.test.ts` (passed) |
| `npx tsc --noEmit` | Passed (Exit `0`) | Zero TypeScript errors |
| `npm run lint` | Passed (Exit `0`) | ESLint exited `0` with zero warnings |
| `npm run build` | Passed (Exit `0`) | Next.js `16.4.6` (Turbopack) built all 22 static/dynamic routes including `/accept-invitation`, `/forgot-password`, `/reset-password`, `/users`, and all Phase 4 API routes |

---

## 14. Remaining Limitations

- **Resend Custom Domain Verification:** Until `RESEND_FROM_EMAIL` in production uses a domain verified in Resend DNS (rather than a `@gmail.com` address, which triggers the `onboarding@resend.dev` fallback), Resend restricts outbound delivery to the Resend account owner's verified test recipient.
- **No Built-In Email Delivery Queue / Retry Worker:** Outbound Resend failures are captured in `EmailLog` and surfaced via `emailWarning` on invitation creation/resend, with manual Superadmin `"Resend"` available on pending invitations.
- **Password Recovery Availability for Superadmin vs. Disabled Accounts:** Active Superadmin accounts can use `/forgot-password` cleanly if needed; deactivated accounts (`isActive: false`) intentionally do not trigger reset emails while returning the same generic HTTP `200` message.
- **Local Dev Login Bypass Flag:** `.env.local` still retains the Phase 1 temporary `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` flag strictly scoped to `NODE_ENV === 'development'`. Production enforcement remains active and independent.

---

## 15. Manual Verification Instructions

1. Start local server: `npm run dev` in `sofisam-backend`.
2. Sign in at `http://localhost:3000/login` with your Superadmin account.
3. Open **Users** (`/users`), click **Invite Admin**, and invite a controlled test email (note: if using `onboarding@resend.dev` sandbox, use your Resend-verified recipient address or inspect the dispatch in **Email Management** / MongoDB `EmailLog`).
4. Copy the activation URL (`http://localhost:3000/accept-invitation?token=...`), open it in a private browser window, enter name and strong password, submit, and confirm the form activates the account and allows signing in at `/login`.
5. Test **Resend** and **Revoke** from `/users` on a pending test invitation and confirm the superseded/revoked token renders an error on `/accept-invitation`.
6. Click **Forgot password?** on `/login`, submit an active test email and an unknown email on `/forgot-password` to verify identical confirmation banners, open `/reset-password?token=...`, set a new password, verify an open session for that user becomes invalid (`401` -> redirects to `/login`), and sign in with the new password.

---

## 16. Production Environment Variables Required (Values Omitted)

Ensure the following environment variables are configured in Vercel / production (without copying local dev flags):

- `MONGODB_URI` — MongoDB Atlas connection string (`sofisam_admin`)
- `JWT_SECRET` — Strong HMAC-SHA256 signing secret
- `NEXT_PUBLIC_APP_URL` — Canonical public backend/CRM URL (used to build `/accept-invitation` and `/reset-password` links)
- `RESEND_API_KEY` — Production Resend API key
- `RESEND_FROM_EMAIL` — Verified custom domain sender address (e.g., `SOFISAM <noreply@yourdomain.com>`)
- `ADMIN_NOTIFICATION_EMAIL` — Administrative notification email
- `RESEND_WEBHOOK_SECRET` — Resend webhook signature secret
- `ADMIN_REGISTRATION_ENABLED` — Set to `false` once initial Superadmin exists
- `ADMIN_INVITATION_EXPIRY_HOURS` *(optional, defaults to `24`)*
- `ADMIN_PASSWORD_RESET_EXPIRY_MINUTES` *(optional, defaults to `30`)*
- **Do NOT set `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in production.**

---

## 17. Production Deployment Checklist

- [ ] Verify custom sending domain DNS records (`SPF` / `DKIM`) in Resend and set verified `RESEND_FROM_EMAIL`.
- [ ] Confirm `NEXT_PUBLIC_APP_URL` matches the exact production HTTPS origin so emailed links and `verifyAdminCsrf()` align.
- [ ] Confirm `ADMIN_REGISTRATION_ENABLED=false` and `DISABLE_LOCAL_LOGIN_RATE_LIMIT` is unset in production.
- [ ] Confirm MongoDB Atlas indexes build cleanly on first deployment (`AdminInvitation` partial unique index and TTL indexes on `AdminInvitation` / `AdminPasswordReset`).
- [ ] Obtain explicit approval to commit, push, and deploy, then smoke-test one invitation and one password-reset flow on production using an isolated test Admin account (and deactivate/clean up afterwards).

---

## Phase 4 Completion Assessment

**Ready for Review & Approval:** All Phase 4 backend workflows, models, email templates, security controls, audit logs, frontend UI pages (`/users`, `/login`, `/forgot-password`, `/reset-password`, `/accept-invitation`), and automated tests are implemented and verified locally (`npm test`, `npx tsc --noEmit`, `npm run lint`, and `npm run build` all exited `0`). No commits, pushes, or deployments have been executed.
