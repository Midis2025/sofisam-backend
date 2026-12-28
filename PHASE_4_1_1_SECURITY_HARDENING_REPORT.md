# SOFISAM Backend — Phase 4.1.1 Security Hardening Report

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Phase:** Phase 4.1.1 — Invitation Resend Concurrency (`SEC-M3`) & Sensitive URL Sanitisation (`SEC-M4`)  
**Execution Scope:** Local workspace only  
**Status:** Complete & Locally Verified (`M3_EXIT=0`, `M4_EXIT=0`, `TEST_EXIT=0`, `TSC_EXIT=0`, `LINT_EXIT=0`, `BUILD_EXIT=0`)

---

## 1. Executive Summary

Phase 4.1.1 resolves the final two edge-case hardening findings identified in `SOFISAM_PHASE_4_1_INDEPENDENT_VERIFICATION_REPORT.md`:

- **SEC-M3:** Legacy or partially populated `AdminInvitation` records with `null` or missing `lastSentAt` / `resendCount` previously failed `POST /api/admin/users/invitations/[id]/resend` with false `409 Conflict` responses (or would error on `$inc` over BSON `null`). Updated the atomic compare-and-swap `findOneAndUpdate` filter and update operation to handle `null`, missing, `0`, and positive counters cleanly while preserving strict single-winner concurrency and the 60-second cooldown.
- **SEC-M4:** Multi-encoded click-tracking URLs, bare percent-encoded query strings (`%3Ftoken%3D...`), nested redirect URLs (`?next=https%3A%2F%2F...`), path-embedded tracking links (`CL0/.../1`), hash fragments, and case-insensitive sensitive keys (`token`, `access_token`, `refresh_token`, `resetToken`, `invitationToken`, `password`, `secret`, `authorization`, `api_key`, `code`) now undergo bounded recursive sanitisation (`MAX_URL_DECODE_DEPTH = 3`) in `sanitizeSensitiveUrl()` and `sanitizeWebhookPayload()`.

All automated unit tests (`SEC-M3` isolated, `SEC-M4` isolated), full 5-suite regression tests (`npm test`), TypeScript typechecking, ESLint, and Next.js production build exited `0`.

---

## 2. Initial Repository & Git Status

- **Active Git Branch:** `main` (local tracking `origin/main`).
- **Pre-existing Local Changes Preserved:** All Phase 1, Phase 2, Phase 2.1, Phase 3, Phase 4, and Phase 4.1 modified and untracked files were inspected and preserved intact without reverting, staging, committing, or altering unrelated modules.
- **Scope:** Strictly restricted to `src/app/api/admin/users/invitations/[id]/resend/route.ts`, `src/lib/tokens.ts`, `tests/phase4_1_1-security-hardening.test.ts`, `package.json` (`"test"` script), and this report.

---

## 3. `SEC-M3` Root Cause

In `src/app/api/admin/users/invitations/[id]/resend/route.ts`:
1. The atomic `AdminInvitation.findOneAndUpdate(...)` filter used `{ resendCount: currentResendCount, lastSentAt: { $lte: cooldownCutoff } }`. Under MongoDB query type-bracketing semantics, `{ lastSentAt: { $lte: Date } }` does **not** match `lastSentAt: null` or documents omitting `lastSentAt` (`$exists: false`), and `{ resendCount: 0 }` does **not** match `resendCount: null` or missing `resendCount`.
2. Additionally, applying `$inc: { resendCount: 1 }` to a document whose `resendCount` field holds BSON `null` raises MongoDB Error Code `14` (*Cannot apply `$inc` to a value of non-numeric type `null`*).

---

## 4. `SEC-M3` Implementation Details

**Modified file:** `src/app/api/admin/users/invitations/[id]/resend/route.ts` -> `POST`

1. **Validated Cooldown Check (`hasValidLastSent`):** Treats valid timestamps (`!Number.isNaN(new Date(existing.lastSentAt).getTime())`) strictly under `RESEND_COOLDOWN_MS = 60_000` (`429` + `Retry-After` header), while treating `null` or missing `lastSentAt` as immediately eligible.
2. **Normalized Counter (`normalizedResendCount` & `nextResendCount`):** Normalizes `0`, `null`, missing, or non-finite counters cleanly to base `0`, computing deterministic `nextResendCount = normalizedResendCount + 1`.
3. **Compare-and-Swap Filter With Explicit `$and` Scoping:**
   - `resendCountFilter`: When `normalizedResendCount === 0`, matches `{ $or: [{ resendCount: 0 }, { resendCount: null }, { resendCount: { $exists: false } }] }`; otherwise matches exact `{ resendCount: normalizedResendCount }`.
   - `lastSentFilter`: When `hasValidLastSent` is true, strictly requires `{ lastSentAt: { $lte: cooldownCutoff } }`; when null/missing on read, matches `{ $or: [{ lastSentAt: null }, { lastSentAt: { $exists: false } }, { lastSentAt: { $lte: cooldownCutoff } }] }`.
4. **Atomic Write Without `$inc` Over Null:** Uses `$set: { tokenHash, expiresAt, lastSentAt: now, resendCount: nextResendCount }`. Because the winning concurrent writer atomically overwrites `lastSentAt` to `now` (> `cooldownCutoff`) and `resendCount` to `>= 1`, any concurrent loser immediately fails both filter clauses and receives `409 Conflict` with zero email dispatched.
5. **Ineligible Blocking Preserved:** `status !== 'pending'`, `expiresAt <= now`, and existing `Admin` conflicts continue returning `409`. Superadmin-only RBAC and CSRF validation remain unchanged.

---

## 5. `SEC-M3` Test Results

Command: `npx tsx --tsconfig tsconfig.json tests/phase4_1_1-security-hardening.test.ts --sec-m3` — **PASS (`M3_EXIT=0`)**

Verified cases (using isolated `@example.invalid` records and mocked `Emails.prototype.send`, cleaned up in `finally`):
- Existing invitation with valid `lastSentAt` (`> 60s`) & `resendCount: 0` -> `200`, `resendCount: 1`, rotates token (old link rejected `400`, new link accepted `200`).
- Resend within 60s cooldown window -> `429` + `Retry-After`, zero email dispatched.
- Resend after 60s cooldown window -> `200`, `resendCount: 2`.
- Invitation with missing `lastSentAt` (`$unset`) -> `200`, populates `lastSentAt` atomically.
- Invitation with `lastSentAt: null` -> `200`, populates `lastSentAt` atomically.
- Invitation with missing `resendCount` (`$unset`) -> `200`, `resendCount: 1`.
- Invitation with `resendCount: null` -> `200`, `resendCount: 1` (no BSON `null` `$inc` crash).
- Two simultaneous resend requests (`Promise.all`) on a legacy `lastSentAt: null, resendCount: null` record -> strictly `[200, 409]`, strictly 1 email sent.
- Expired (`expiresAt` past), revoked (`status: 'revoked'`), and accepted (`status: 'accepted'`) invitations -> `409`, zero emails sent.

---

## 6. `SEC-M4` Root Cause

In `src/lib/tokens.ts`:
1. `sanitizeWebhookPayload` gated URL inspection on literal `value.includes('?') && /(?:token|...)=/i.test(value)`, missing fully encoded URLs (`%3Ftoken%3D`), percent-encoded tracking wrappers (`CL0/https:%2F%2F...`), and multi-encoded nested redirects (`%253F`).
2. `sanitizeSensitiveUrl` decoded full strings prematurely when `hasProtocol && !trimmed.includes('?') && /%3F/i.test(trimmed)` (merging wrapper path segments with inner query params) and did not check nested parameters recursively, hash fragments, or additional keys (`refresh_token`, `password`, `secret`, `authorization`, `api_key`, `resetToken`, `invitationToken`).

---

## 7. `SEC-M4` Implementation Details

**Modified file:** `src/lib/tokens.ts` (`sanitizeSensitiveUrl`, `sanitizeWebhookPayload`, `isSensitiveKey`, `safeDecodePercentSequences`, `looksUrlOrQueryLike`)

1. **Expanded Case-Insensitive Sensitive Keys (`isSensitiveKey`):** Covers `token`, `access_token`, `refresh_token`, `reset_token`/`resetToken`, `invitation_token`/`invitationToken`, `password_token`/`passwordToken`, `code`, `password`, `secret`, `authorization`, and `api_key`/`apiKey` (plus `_token`/`_secret`/`_password`/`_api_key` suffixes).
2. **Segment-Safe Percent Decoding (`safeDecodePercentSequences`):** Decodes valid percent sequences cleanly while safely leaving malformed byte sequences (e.g., `%ZZ` or truncated `%E0%A4`) untouched without throwing `URIError`.
3. **Structured Bounded URL Sanitisation (`MAX_URL_DECODE_DEPTH = 3`):**
   - Only pre-decodes whole-string payloads when `!hasProtocol` (`https%3A%2F%2F...` or `%3Ftoken%3D...`).
   - Walks URL path segments containing `%` (such as Resend click-tracking wrappers `CL0/https:%2F%2F...%3Ftoken%3D.../1`), recurses up to depth 3, and preserves non-sensitive segments.
   - Strips sensitive query parameters via `URL.searchParams.delete()`, recursively sanitises nested URL/query values (up to depth 3), preserves safe parameters (`utm_source`, `v=1`, `ref`), and sanitises fragment `#key=value` / `#/path?token=...` pairs.
   - Enforces depth boundary guard: any over-encoded nested string remaining sensitive at `depth >= 3` returns `'[REDACTED]'` rather than looping or leaking encoded credentials.
4. **Raw-Body Svix Signature Preserved:** `src/app/api/webhooks/resend/route.ts` continues validating `wh.verify(rawBody, headers)` against the unmodified raw body before applying `sanitizeWebhookPayload` / `sanitizeSensitiveUrl` prior to MongoDB persistence.

---

## 8. `SEC-M4` Test Results

Command: `npx tsx --tsconfig tsconfig.json tests/phase4_1_1-security-hardening.test.ts --sec-m4` — **PASS (`M4_EXIT=0`)**

Verified cases:
- Plain (`?token=...`) and mixed-case (`?Token=...&ReSeT_ToKeN=...`) query redaction.
- Percent-encoded query string (`%3Ftoken%3D...&step=2`) and fully encoded URL (`https%3A%2F%2F...`) redaction with safe params retained.
- Nested redirect & multiple simultaneous nested redirects (`?next=...&redirect_uri=...&utm_source=portal`).
- Encoded password-reset and invitation click-tracking path wrappers (`CL0/https%3A%2F%2F.../1/...`).
- Safe URL (`https://www.sofisam.com/advisory?utm_source=email&lang=en#overview`) preserved verbatim.
- Mixed safe + all sensitive param families (`token`, `access_token`, `refresh_token`, `resetToken`, `invitationToken`, `password`, `secret`, `authorization`, `api_key`, `code`, `view=compact`).
- Malformed percent sequences (`%ZZ%E0%A4`) handled cleanly without throwing while removing adjacent token.
- Maximum decoding-depth boundary (4-pass nested encoding) bounded cleanly to `depth <= 3`, emitting `[REDACTED]` and leaking zero synthetic secret values.
- Nested webhook object key + URL redaction (`password`, `api_key`, `authorization`, `refresh_token`, `secret`, wrapped URLs).
- Full `POST /api/webhooks/resend` integration test verifying Svix raw signature tampering rejection (`401`) and clean redacted storage in `EmailLog` + `EmailWebhookEvent`.

---

## 9. Regression Test Results

Command: `npm test` — **PASS (`TEST_EXIT=0`)**

Executed all 5 test suites sequentially:
1. `tests/auth-rbac-session.test.ts` — **PASS** (`✓ Automated authentication tests (12/12) passed`).
2. `tests/phase3-user-management.test.ts` — **PASS** (`ALL PHASE 3 USER MANAGEMENT, PASSWORD WORKFLOW, ACTIVITY LOG & RBAC TESTS PASSED`).
3. `tests/phase4-invitations-recovery.test.ts` — **PASS** (`ALL PHASE 4 INVITATION & PASSWORD RECOVERY SECURITY TESTS PASSED.`).
4. `tests/phase4_1-hardening.test.ts` — **PASS** (`ALL PHASE 4.1 RELIABILITY, CONCURRENCY & SECURITY TESTS PASSED.`).
5. `tests/phase4_1_1-security-hardening.test.ts` — **PASS** (`ALL PHASE 4.1.1 HARDENING TESTS PASSED.`).

---

## 10. TypeScript, Lint & Build Results

| Command | Exit Code | Status | Notes |
| :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | `0` | **PASS** | Zero TypeScript errors |
| `npm run lint` | `0` | **PASS** | Zero ESLint errors and zero warnings |
| `npm run build` | `0` | **PASS** | Next.js `16.4.6` (Turbopack) built all 22 routes cleanly |

---

## 11. Files Changed & Why

- `src/app/api/admin/users/invitations/[id]/resend/route.ts` — Updated cooldown normalization and atomic compare-and-swap `$and` filter + `$set` counter update so missing/`null` `lastSentAt` and `resendCount` behave reliably (`SEC-M3`).
- `src/lib/tokens.ts` — Replaced shallow URL sanitization with bounded multi-pass structured URL/path/fragment/nested-param sanitization (`SEC-M4`).
- `tests/phase4_1_1-security-hardening.test.ts` — Added dedicated automated test suite runnable via `--sec-m3`, `--sec-m4`, or full suite (`npm test`).
- `package.json` — Added `tests/phase4_1_1-security-hardening.test.ts` to the `"test"` script (`+1` line change; verified via `git diff --stat -- package.json`).
- `PHASE_4_1_1_SECURITY_HARDENING_REPORT.md` — Created this Phase 4.1.1 verification and implementation report.

---

## 12. Security Considerations & Remaining Limitations

- Local tests mock Resend `Emails.prototype.send` in-process and invoke Next.js `after()` fallback outside Vercel request AsyncLocalStorage; live Resend domain delivery, live Vercel serverless `after()` execution, and production behavior are not exercised by offline CLI tests.
- Resend Click Tracking should remain explicitly disabled in Resend dashboard settings for production as defense-in-depth alongside `SEC-M4`.
- Pre-existing dependency audit items (`mongodb@7.8.0` moderate OIDC advisory unused by Atlas SCRAM, plus dev-only `cross-spawn`/`minimatch`) remain untouched per Phase 4.1.1 restrictions.

---

## 13. Confirmation of Production Database & Environment

- Zero production environment variables were modified.
- Zero existing Admin/Superadmin accounts, passwords, sessions, or database schemas/indexes were modified. All automated test records used synthetic `@example.invalid` addresses and were deleted cleanly in `finally` blocks.
- Zero live emails were sent.

---

## 14. Confirmation of Git & Deployment Status

- Zero Git commits created.
- Zero pushes to GitHub or branch merges performed.
- Zero Vercel deployments executed.
- All Phase 4.1.1 changes remain strictly local and uncommitted.

---

## 15. Recommended Next Step

Review `PHASE_4_1_1_SECURITY_HARDENING_REPORT.md` alongside the local diff. When ready for release (after explicit approval):
1. Verify custom sending domain DNS (`SPF`/`DKIM`) in Resend, ensure Click Tracking is OFF, and configure Vercel production environment variables (`DISABLE_LOCAL_LOGIN_RATE_LIMIT` unset, `ADMIN_REGISTRATION_ENABLED=false`).
2. Commit & deploy to Vercel, then smoke-test one invitation flow and one password-reset flow live.
