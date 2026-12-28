# SOFISAM Backend — Phase 2.1 Security Hardening & Reliability Report

**Phase:** Phase 2.1 — Security Hardening & Reliability Improvements  
**Date:** 2026-12-28  
**Reference Reports:** `SOFISAM_PHASE_1_IMPLEMENTATION_REPORT.md`, `SOFISAM_PHASE_2_IMPLEMENTATION_REPORT.md`, `SOFISAM_PHASE_2_SECURITY_VERIFICATION_REPORT.md`  
**Status:** Completed (local only; awaiting explicit approval before Phase 3)

---

## 1. Executive Summary

Phase 2.1 resolves every MEDIUM and LOW hardening finding identified in the Phase 2 independent security verification audit, plus an additional Mongoose reconnect reliability bug uncovered during cold-start/disconnect testing in `src/lib/mongodb.ts`. All Phase 1 and Phase 2 protections remain intact, and the expanded automated suite (`npm test`), `npx tsc --noEmit`, `npm run lint`, and `npm run build` all pass with exit code `0`.

---

## 2. Findings Verified Before Implementation

1. `AdminSchema` (`src/models/Admin.ts`) lacked Mongoose query middleware (`findOneAndUpdate`, `updateOne`, `updateMany`) and replacement guards (`findOneAndReplace`, `replaceOne`) to enforce `tokenVersion` / `passwordChangedAt` invalidation outside `auth.ts` helpers.
2. Public API routes (`src/app/api/public/enquiries/contact/route.ts`, `private/route.ts`, `newsletter/route.ts`) called `checkRateLimit()` before `connectToDatabase()` and had inaccurate `max 10 submissions` comments vs `MAX_ATTEMPTS = 5` / 15 min in `rateLimit.ts`.
3. `getClientIp()` (`src/lib/rateLimit.ts`) read `forwardedFor.split(',')[0].trim()` (trusting leftmost client-supplied IP without validation or Vercel edge header precedence).
4. `POST /api/admin/logout` (`src/app/api/admin/logout/route.ts`) deleted the browser cookie without incrementing `tokenVersion` server-side.
5. `GET /api/admin/me` (`src/app/api/admin/me/route.ts`) collapsed transient DB connectivity failures into `401` and cleared potentially valid session cookies.
6. `POST /api/admin/login` (`src/app/api/admin/login/route.ts`) skipped `bcrypt.compare` when an email did not exist.
7. `GET /api/health/database` (`src/app/api/health/database/route.ts`) exposed `category`, `diagnostic`, and `databaseName` publicly.
8. `.env.local` had `ADMIN_REGISTRATION_ENABLED=true` while a `super_admin` already existed.
9. *(Discovered during Phase 2.1 testing)* `connectToDatabase()` (`src/lib/mongodb.ts`) did not clear `cached.promise` / `cached.conn` when `mongoose.connection.readyState` transitioned to `0` (`disconnected`) or `3` (`disconnecting`), causing subsequent operations after a disconnect to fail with `MongoNotConnectedError`.

---

## 3. Findings Fixed

- Added query-update invalidation hooks and replacement/pipeline guards in `src/models/Admin.ts` without double-incrementing `auth.ts` helpers.
- Fixed `connectToDatabase()` stale-promise reconnect bug in `src/lib/mongodb.ts`.
- Moved `connectToDatabase()` before `checkRateLimit()` across all three public endpoints (and aliases) and corrected rate-limit comments.
- Hardened `getClientIp()` in `src/lib/rateLimit.ts` using `node:net` (`isIP`), `x-vercel-forwarded-for`, `x-real-ip`, rightmost valid `x-forwarded-for`, IPv4-mapped IPv6 normalization, and malformed-header rejection.
- Updated `POST /api/admin/logout` to revoke `tokenVersion` in MongoDB (revoking copied JWTs across concurrent sessions) while safely clearing the cookie even on DB failure or already-invalid sessions.
- Added `resolveCurrentAdminSession()` in `src/lib/auth.ts` and updated `GET /api/admin/me` to return `401` (+ clear cookie), `403`, or `503` (DB failure without deleting cookie).
- Added cost-12 `DUMMY_PASSWORD_HASH` timing equalization in `POST /api/admin/login`.
- Sanitized `GET /api/health/database` responses while retaining detailed server-side `console.error` diagnostics.
- Updated `ADMIN_REGISTRATION_ENABLED=false` in `.env.local`.

---

## 4. Findings Deferred

- **User-management APIs & UI (`POST/GET/PATCH/DELETE /api/admin/users*`), onboarding/invitation emails, and password-change/reset workflows:** Intentionally deferred to Phases 3–4 per Phase 2.1 scope.
- **Per-session/device token revocation (Redis or `Sessions` collection):** Intentionally excluded; single-counter `tokenVersion` architecture is preserved without adding Redis.
- **Per-account (`email`) login throttling:** Deferred to avoid unauthenticated DoS lockout against the sole Superadmin before password-reset/unlock exists.

---

## 5. Admin Model Invalidation Strategy (`src/models/Admin.ts`)

- `pre('save')`: Updates `passwordChangedAt` on `passwordHash` modification and increments `tokenVersion` by `1` whenever `passwordHash`, `role`, or `isActive` is modified on non-new documents. Leaves `lastLoginAt`-only saves untouched.
- `pre(['findOneAndUpdate', 'updateOne', 'updateMany'])`:
  - Rejects aggregation pipeline updates (`Array.isArray(rawUpdate)`).
  - Rejects `$unset` or `$rename` on `tokenVersion` or `passwordChangedAt`.
  - Inspects both direct top-level fields (`update.passwordHash`, `update.role`, `update.isActive`) and operator blocks (`$set`, `$unset`, `$rename`, `$setOnInsert`).
  - When `passwordHash`, `role`, or `isActive` is touched: sets `$set.passwordChangedAt = new Date()` (if `passwordHash` touched), strips any explicit `tokenVersion` reset (`update.tokenVersion` / `$set.tokenVersion`), and adds `$inc: { tokenVersion: 1 }` **only if `$inc.tokenVersion` is not already positive** (preventing double increments from `auth.ts` helpers).
  - Leaves ordinary `lastLoginAt` updates completely untouched.
- `pre(['findOneAndReplace', 'replaceOne'])`: Rejects document replacement operations that could wipe or bypass `tokenVersion`.

---

## 6. MongoDB Update & Reconnect Safety

- **Update safety:** Verified all `Admin` write paths across `src/`: `login/route.ts` (`.save()` on `lastLoginAt`), `register/route.ts` (`.save()` on new doc), and `auth.ts` (`findByIdAndUpdate` with `$inc: { tokenVersion: 1 }`). None bypass invalidation and none double-increment.
- **Reconnect safety (`src/lib/mongodb.ts`):** `connectToDatabase()` now resets `cached.conn = null` and `cached.promise = null` whenever `mongoose.connection.readyState` is `0` (disconnected) or `3` (disconnecting), fixing `MongoNotConnectedError` after dropped connections or cold/reconnect transitions.

---

## 7. Public Rate-Limit Ordering

Updated `src/app/api/public/enquiries/contact/route.ts`, `src/app/api/public/enquiries/private/route.ts`, and `src/app/api/public/newsletter/route.ts` (along with aliases `/api/contact`, `/api/enquiries`, `/api/newsletter`):
- Calls `await connectToDatabase()` **before** `checkRateLimit(getRateLimitKey(...))`, returning `503` with `corsHeaders` on DB failure (no stack trace or diagnostic leakage).
- Uses unified `getClientIp(request)` and `getRateLimitKey('publicContact' | 'publicPrivateEnquiry' | 'publicNewsletter', clientIp)`.
- Updated comments to match `rateLimit.ts` (`max 5 invalid attempts per 15 minutes per IP`).

---

## 8. Proxy / IP Trust Improvements (`src/lib/rateLimit.ts`)

- **Vercel deployment assumption:** When `VERCEL` or `VERCEL_ENV` is set, Vercel's edge network sets `x-vercel-forwarded-for` and `x-real-ip` from the actual edge peer socket and prevents client spoofing of those headers.
- **Implementation:**
  1. On Vercel, prioritizes rightmost valid IP from `x-vercel-forwarded-for`.
  2. Next checks `x-real-ip` via `normalizeValidatedIp()` (`node:net` `isIP`).
  3. For `x-forwarded-for`, extracts the **rightmost** valid IP (`extractRightmostValidIp()`), preventing leftmost-IP spoofing (`X-Forwarded-For: 1.2.3.4, <proxy-peer-ip>`).
  4. Normalizes IPv4-mapped IPv6 (`::ffff:a.b.c.d` -> `a.b.c.d`) and strips optional IPv4 ports / IPv6 brackets.
  5. Rejects malformed headers (`'unknown'` bucket rather than storing arbitrary strings). Missing headers fall back to `'127.0.0.1'` in `development` and `'unknown'` otherwise.
- **Reverse-proxy assumption outside Vercel:** If ever hosted outside Vercel, an upstream reverse proxy must strip/overwrite client-supplied `x-real-ip` and append the real peer to `x-forwarded-for`.

---

## 9. Logout Security (`src/app/api/admin/logout/route.ts`)

- Retains `verifyAdminCsrf(request)` (`403` on cross-site/missing-origin requests).
- Reads `verifySession()` prior to cookie deletion; if valid `adminId` exists, increments `tokenVersion` in MongoDB via `invalidateAdminSessions(session.adminId)`, revoking previously copied/exfiltrated JWTs across **all concurrent sessions** for that account.
- Catches DB errors during logout so a DB outage never prevents clearing the HTTP-only `sofisam_admin_session` cookie (`200`).
- Works cleanly even when the incoming cookie is already missing, expired, or invalid (`200`).

---

## 10. Current-User API Error Handling (`src/lib/auth.ts`, `src/app/api/admin/me/route.ts`)

- Added `resolveCurrentAdminSession()` returning `'authenticated' | 'unauthenticated' | 'forbidden' | 'db_unavailable'`.
- `GET /api/admin/me`:
  - Invalid/missing/expired JWT, inactive/missing account, `tokenVersion` mismatch, or `passwordChangedAt` mismatch -> HTTP `401` **and deletes `sofisam_admin_session` cookie**.
  - Invalid/disallowed DB role -> HTTP `403`.
  - MongoDB connectivity failure -> HTTP `503` **without deleting potentially valid session cookies** and without leaking DB diagnostics.
- `getCurrentAdmin()` and `requireAdmin()` continue to fail closed (`null` / `AuthError(401)` or `AuthError(403)`).

---

## 11. Login Timing Protection (`src/app/api/admin/login/route.ts`)

- Added static precomputed cost-12 bcrypt hash `DUMMY_PASSWORD_HASH` (matching `bcrypt.genSalt(12)` in `register/route.ts`).
- Runs `bcrypt.compare(password, admin?.passwordHash || DUMMY_PASSWORD_HASH)` on every format-valid login request, ensuring missing emails, inactive accounts, and wrong passwords all execute the same bcrypt cost-12 comparison and return the identical `401` `{ error: 'Invalid email or password.' }` response.

---

## 12. Database Health Sanitization (`src/app/api/health/database/route.ts`)

- Removed `databaseName`, `category`, and `diagnostic` from public JSON responses.
- `200`: `{ success: true, database: 'connected', message: 'Database connection healthy' }`.
- `503`: `{ success: false, database: 'disconnected', message: 'Database service unavailable' }`.
- Full categorized diagnostics (`classifyMongoError`) remain logged server-side via `console.error`.

---

## 13. Environment Review (`.env.local`)

- `ADMIN_REGISTRATION_ENABLED` updated to `false` in `.env.local` (verified `super_admin` already exists in MongoDB; blocks `/setup` even faster).
- `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local`: **retained for pending manual local Superadmin login testing**, strictly gated by `isLocalLoginRateLimitDisabled()` (`NODE_ENV === 'development' && !VERCEL && !VERCEL_ENV`). Production lockout protection remains permanently enforced. Once manual login testing is finished, set `DISABLE_LOCAL_LOGIN_RATE_LIMIT=false` (or remove it).
- Production environment variables and Superadmin credentials were not modified.

---

## 14. Modified and Created Files

**Modified:**
- `src/models/Admin.ts` — Query-update invalidation hooks (`findOneAndUpdate`, `updateOne`, `updateMany`) + replacement/pipeline guards.
- `src/lib/mongodb.ts` — Reset stale `cached.promise`/`cached.conn` when Mongoose is disconnected/disconnecting.
- `src/lib/auth.ts` — Added `AdminSessionResolution` and `resolveCurrentAdminSession()`.
- `src/lib/rateLimit.ts` — Hardened `getClientIp()` with `node:net` IP validation, Vercel headers, rightmost `x-forwarded-for`, and `returnDocument: 'after'`.
- `src/app/api/admin/me/route.ts` — `401` (clear cookie), `403`, `503` (preserve cookie, no diagnostics).
- `src/app/api/admin/logout/route.ts` — Account-wide `tokenVersion` revocation + resilient cookie clearing.
- `src/app/api/admin/login/route.ts` — Cost-12 `DUMMY_PASSWORD_HASH` timing equalization.
- `src/app/api/health/database/route.ts` — Sanitized public health responses.
- `src/app/api/public/enquiries/contact/route.ts`, `private/route.ts`, `newsletter/route.ts` — `connectToDatabase()` before `checkRateLimit()`, `getClientIp`/`getRateLimitKey`, accurate comments, `503` DB-failure handling.
- `tests/auth-rbac-session.test.ts` — Expanded with Phase 2.1 verification suites.
- `.env.local` (gitignored, local only) — Set `ADMIN_REGISTRATION_ENABLED=false`.

**Created:**
- `SOFISAM_PHASE_2_1_SECURITY_HARDENING_REPORT.md` — This report.

---

## 15–19. Tests Added & Validation Results

- **Tests added in `tests/auth-rbac-session.test.ts` (Section 5A–5G):**
  - `5A`: `Admin` model `save()`, `findByIdAndUpdate`, `findOneAndUpdate`, `updateOne`, `updateMany`, `lastLoginAt` non-invalidation, zero double increment across all `auth.ts` helpers, `tokenVersion: 0` reset override, and rejection of `replaceOne`, pipeline updates, and `$unset tokenVersion`.
  - `5B`: `getClientIp()` missing, leftmost-spoofed, malformed, IPv4-mapped IPv6, and Vercel `x-vercel-forwarded-for` tests.
  - `5C`: Logout revoking copied JWTs, working with invalid sessions, and surviving DB outage.
  - `5D`: `/api/admin/me` `503` preserving cookie without diagnostics vs `401` clearing `Set-Cookie` vs `403` invalid DB role.
  - `5E`: `bcrypt.compare` spy verifying equal execution & identical `401` output for unknown email vs wrong password.
  - `5F`: Public API cold-start MongoDB rate limiting (`429` + CORS), honeypot (`200`), validation (`400`), aliases, and `503` DB failure.
  - `5G`: `/api/health/database` `200` & `503` response sanitization.
- **Actual Command Results (run after final code edits):**
  - `npm test`: **PASSED** (exit code `0`, `ALL PHASE 2.1 SECURITY HARDENING, AUTH, RBAC, SESSION & REGRESSION TESTS PASSED`)
  - `npx tsc --noEmit`: **PASSED** (exit code `0`)
  - `npm run lint`: **PASSED** (exit code `0`)
  - `npm run build`: **PASSED** (exit code `0`, all 17 static/dynamic pages and routes built)

---

## 20. Remaining Risks

- **Real Superadmin credentialed login** remains a manual verification item because the plaintext password is unknown and safeguarded (Case 1 in `tests/auth-rbac-session.test.ts` uses an in-memory stub).
- **Single-counter `tokenVersion` on logout** revokes all concurrent sessions for the same user (acceptable trade-off without Redis/session table; documented).
- **Temporary `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` in `.env.local`** should be set to `false` once local manual login verification is completed.
- **Public-form timing/volume:** Public form rate limiting currently increments only on invalid/malformed inputs (`recordFailedAttempt`), not valid submissions (preserved per existing design).

---

## 21. Manual Verification Instructions

1. Restart `npm run dev` inside `sofisam-backend` so `.env.local` (`ADMIN_REGISTRATION_ENABLED=false`) is loaded.
2. Open `http://localhost:3000/login` and sign in with your real Superadmin email and password -> verify `/dashboard`, `/emails`, and `/settings` load cleanly.
3. Click **Sign Out** -> confirm redirect to `/login` and verify any previously copied `sofisam_admin_session` cookie now returns `401` on `GET /api/admin/me` (because `tokenVersion` was incremented).
4. Once manual login testing succeeds, set `DISABLE_LOCAL_LOGIN_RATE_LIMIT=false` (or remove it) in `.env.local` and restart `npm run dev`.

---

## 22. Phase 3 Readiness Assessment

**Ready for Phase 3** upon explicit user approval: centralized RBAC, atomic session invalidation across all Mongoose update paths without double increments, proxy/IP hardening, public cold-start rate limiting, login timing protection, logout revocation, `/api/admin/me` error differentiation, and `/api/health/database` sanitization are all implemented and verified.
