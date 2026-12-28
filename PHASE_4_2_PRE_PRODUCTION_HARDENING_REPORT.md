# SOFISAM Backend — Phase 4.2 Pre-Production Hardening Report

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Framework:** Next.js 16.4.6 (Turbopack)  
**Scope:** Phase 4.2 — Final Pre-Production Hardening (`F-L1`, `F-L2`, `F-L3`, and Dependency Advisory Review)  
**Execution Scope:** Local workspace only (uncommitted, unpushed, undeployed)

---

## 1. Executive Summary

Phase 4.2 resolves the three low-severity defence-in-depth findings (`F-L1`, `F-L2`, `F-L3`) identified in `PHASE_4_1_2_INDEPENDENT_FINAL_SECURITY_AUDIT.md`, expands automated regression coverage in `tests/phase4_1_1-security-hardening.test.ts`, and documents existing `npm audit` dependency advisories without modifying `package.json` or `package-lock.json`.

All Phase 4.2 changes are verified locally:
- **F-L1 (Bare key-value URL sanitisation):** `sanitizeSensitiveUrl()` in `src/lib/tokens.ts` now detects and redacts bare `key=value` query strings (such as `token=RAW_SECRET&a=1`) without requiring a scheme, leading `?`, `#`, or percent-encoding.
- **F-L2 (Bounded webhook payload recursion):** `sanitizeWebhookPayload()` in `src/lib/tokens.ts` now enforces `MAX_WEBHOOK_OBJECT_DEPTH = 20` across objects and arrays (failing closed with `'[REDACTED]'` beyond the depth limit) and detects circular references via `WeakSet` (`'[REDACTED_CIRCULAR]'`).
- **F-L3 (Consistent HTTP 400 on malformed JSON):** `safeParseJsonObject()` in `src/lib/validation.ts` replaces unguarded `request.json()` calls across `login`, `register`, `public/enquiries/contact`, `public/enquiries/private`, and `public/newsletter`, returning HTTP `400` cleanly for malformed JSON, empty bodies, JSON `null`, arrays, and primitives rather than throwing into HTTP `500` catch handlers.
- **Validation:** Phase 4.2 regression tests, the full 5-suite test run, TypeScript typechecking, ESLint, and Next.js production build all exit `0`.

---

## 2. Initial Git Status

At Phase 4.2 start:
- Active branch: `main` (tracking `origin/main`).
- Existing local uncommitted changes from Phases 1–4.1.1 were present in the working tree and preserved untouched.
- No Git commits, pushes, merges, or deployments were performed.

---

## 3. F-L1 Root Cause

In `src/lib/tokens.ts`, `looksUrlOrQueryLike()` and `sanitizeSensitiveUrl()` previously relied on URL schemes, leading `?` / `#`, or percent-encoded characters to recognise query strings. When passed a bare key-value string such as `token=SYNTH_SECRET&a=1` (no scheme, no `?`, no `#`, no `%`), the string either bypassed URL-like detection or was interpreted as a URL pathname instead of query parameters, leaving sensitive parameter values unredacted.

---

## 4. F-L1 Implementation

File: [src/lib/tokens.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts)

- Added `isBareQueryString(value)` ([lines 76-82](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts#L76-L82)) to identify bare `key=value` / `&`-delimited query-like strings safely without matching ordinary prose.
- Updated `looksUrlOrQueryLike()` to recognise bare query strings alongside full URLs, leading `?`/`#` strings, and percent-encoded URLs.
- Updated `sanitizeSensitiveUrl()` so bare query strings are parsed structurally via `'/?' + trimmed`, matching sensitive keys case-insensitively (`token`, `access_token`, `refresh_token`, `resetToken`, `invitationToken`, `password`, `secret`, `authorization`, `api_key`, `code`, and existing sensitive key patterns), stripping/redacting sensitive values, preserving safe parameters, safely handling malformed percent sequences without throwing, and returning stripped query pairs (or an empty/redacted form) cleanly.

---

## 5. F-L1 Tests

File: [tests/phase4_1_1-security-hardening.test.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/tests/phase4_1_1-security-hardening.test.ts#L568-L827) (`runPhase42Tests`)

Verified assertions include:
- Bare `token=RAW_SECRET` and `token=RAW_SECRET&a=1` / `a=1&token=RAW_SECRET`.
- Mixed-case keys and multiple sensitive parameters (`access_token`, `refresh_token`, `resetToken`, `invitationToken`, `password`, `secret`, `authorization`, `api_key`, `code`).
- Safe parameter preservation alongside sensitive keys.
- Empty sensitive values and percent-encoded / nested redirect URLs.
- Malformed percent sequences (`%ZZ`) handled without throwing.
- Ordinary non-URL prose preserved unchanged.
- Existing HTTPS URLs and Resend click-tracking wrapper sanitisation intact.
- No synthetic secret strings survive sanitisation or are printed to test output.

---

## 6. F-L2 Root Cause

In `src/lib/tokens.ts`, `sanitizeWebhookPayload()` previously traversed nested objects and arrays recursively without an explicit depth boundary or cycle guard. While incoming webhook payloads require Svix signature verification before persistence, unbounded recursion posed a defence-in-depth stack-exhaustion and resource-consumption risk on unusually deep or cyclic object structures.

---

## 7. F-L2 Implementation

File: [src/lib/tokens.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts#L222-L265)

- Defined `MAX_WEBHOOK_OBJECT_DEPTH = 20`.
- Updated `sanitizeWebhookPayload<T>(value: T, depth = 0, activeAncestors = new WeakSet<object>()): T`:
  - **Fail-closed depth guard:** When `depth > MAX_WEBHOOK_OBJECT_DEPTH`, object/array traversal halts immediately and returns `'[REDACTED]'` so uninspected nested data is never silently preserved.
  - **Cycle guard:** Tracks active object/array references in `activeAncestors` (`WeakSet<object>`), returning `'[REDACTED_CIRCULAR]'` when a cycle is encountered and cleaning up in a `finally { activeAncestors.delete(objRef) }` block so sibling shared references remain unaffected.
  - **Preserved behaviour:** Continues case-insensitive key redaction and `sanitizeSensitiveUrl()` string redaction across objects and arrays up to the maximum allowed depth, without rejecting valid Svix-verified Resend events.

---

## 8. F-L2 Tests

File: [tests/phase4_1_1-security-hardening.test.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/tests/phase4_1_1-security-hardening.test.ts#L568-L827) (`runPhase42Tests`)

Verified assertions include:
- Shallow objects, nested objects, nested arrays, and mixed object/array structures.
- Sensitive keys and sensitive URLs inside nested objects and arrays.
- Payloads at `MAX_WEBHOOK_OBJECT_DEPTH` (`20`) remain intact with sensitive fields redacted.
- Payloads exceeding `MAX_WEBHOOK_OBJECT_DEPTH` (`> 20`) fail closed with `'[REDACTED]'`.
- Circular object references return `'[REDACTED_CIRCULAR]'` without stack overflow, while non-cyclic shared object references work normally.

---

## 9. F-L3 Root Cause

An audit of `request.json()` call sites across API routes identified five required-JSON endpoints where `await request.json()` executed outside Zod validation without a JSON-parse guard:
1. `src/app/api/admin/login/route.ts` (around line 75)
2. `src/app/api/admin/register/route.ts` (around line 71)
3. `src/app/api/public/enquiries/contact/route.ts` (around line 64)
4. `src/app/api/public/enquiries/private/route.ts` (around line 65)
5. `src/app/api/public/newsletter/route.ts` (around line 52)

Malformed JSON or empty request bodies caused `SyntaxError` inside the outer `try/catch`, returning HTTP `500` instead of HTTP `400`. In addition, the three public routes (`contact`, `private`, `newsletter`) accessed `body._hp` immediately after `request.json()`, throwing `TypeError` (`500`) when given JSON `null`.

Conversely, `src/app/api/admin/emails/reconcile/route.ts` and `src/app/api/admin/emails/test-contact/route.ts` intentionally accept optional/empty request bodies and were left unchanged.

---

## 10. F-L3 Implementation

Shared helper in [src/lib/validation.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/validation.ts#L200-L233):
- Added `JsonObjectParseResult` and `safeParseJsonObject(request, invalidMessage)`.
- Rejects malformed JSON, empty bodies, JSON `null`, arrays, and non-object primitives with `{ success: false, error }`, without leaking parser error messages or stack traces.

Updated endpoints:
- [src/app/api/admin/login/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/login/route.ts): Uses `safeParseJsonObject(request, 'Invalid JSON request payload.')`, returning HTTP `400` before `loginSchema.safeParse()`.
- [src/app/api/admin/register/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/register/route.ts): Uses `safeParseJsonObject(request, 'Invalid JSON request payload.')`, returning HTTP `400` before `registerSuperAdminSchema.safeParse()`.
- [src/app/api/public/enquiries/contact/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/enquiries/contact/route.ts): Uses `safeParseJsonObject(...)`, returning HTTP `400` with `corsHeaders`, and guards honeypot checks with `typeof body._hp === 'string'`.
- [src/app/api/public/enquiries/private/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/enquiries/private/route.ts): Uses `safeParseJsonObject(...)`, returning HTTP `400` with `corsHeaders`, and guards honeypot checks with `typeof body._hp === 'string'`.
- [src/app/api/public/newsletter/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/newsletter/route.ts): Uses `safeParseJsonObject(...)`, returning HTTP `400` with `corsHeaders`, and guards honeypot checks with `typeof body._hp === 'string'`.

---

## 11. F-L3 Tests

File: [tests/phase4_1_1-security-hardening.test.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/tests/phase4_1_1-security-hardening.test.ts#L568-L827) (`runPhase42Tests`)

Verified assertions include:
- Malformed JSON syntax, empty bodies, JSON `null`, JSON arrays (`[]`), and JSON primitives (`"str"`, `123`) return HTTP `400` on all 5 updated endpoints rather than HTTP `500`.
- Public route `400` responses preserve CORS headers.
- Existing `503` database-outage behaviour remains preserved where DB checks apply (verified non-regression alongside malformed-input `400` handling).

---

## 12. Dependency Advisory Review

Audited via read-only `npm audit --json` and `package-lock.json` inspection (`package.json` and `package-lock.json` were **not** modified; `npm audit fix` was **not** run):

1. **`mongodb@7.8.0`** (transitive runtime dependency via `mongoose@9.12.2`, `isDirect: false`)
   - **Advisory:** `GHSA-c5cf-gf4q-92vj` (source `1252655`, CWE-923, CVSS `6.5`, Severity: **Moderate**) — *OIDC ENVIRONMENT confusion bypasses ALLOWED_HOSTS and leaks human-callback bearer tokens*.
   - **Affected range:** `mongodb >=6.7.0 <7.9.0` (affects `mongoose 0.0.3 - 0.0.6 || 8.5.0 - 9.12.3`).
   - **Patched version:** `mongodb >=7.9.0` (`fixAvailable: true`).
   - **SOFISAM exposure:** Runtime dependency, but SOFISAM connects to MongoDB Atlas using standard `MONGODB_URI` (`mongodb+srv://` SCRAM authentication) and does **not** use the MongoDB OIDC authentication flow.
   - **Safe upgrade option (deferred post-approval):** Updating `mongoose` / refreshing the `mongodb` driver to `>=7.9.0`.

2. **`cross-spawn@7.0.6`** (transitive **dev-only** dependency via `eslint@9.39.5`, `isDirect: false`)
   - **Advisories:** `GHSA-ghv9-86vm-4v8m` (Critical, CWE-78, `>=7.0.0 <7.1.0`), `GHSA-m6qr-m48x-3xhh` (High, CWE-88, `>=7.0.4 <7.1.0`), `GHSA-w3gc-668g-rf8f` (High, CVSS `8.1`, CWE-78, `>=7.0.0 <7.1.1`).
   - **Patched version:** `cross-spawn >=7.1.1` (`fixAvailable: true`).
   - **SOFISAM exposure:** Dev-only tooling (`eslint`), not bundled into the Next.js production server runtime.
   - **Safe upgrade option (deferred post-approval):** Controlled devDependency/lockfile refresh in a dedicated dependency maintenance window.

3. **`minimatch@11.0.9`** (nested under `node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch`, transitive **dev-only** dependency via `eslint-config-next@16.4.6` -> `typescript-eslint@8.73.0`, `isDirect: false`)
   - **Advisory:** `GHSA-3924-r96c-gp9w` (Low, CVSS `3.7`, CWE-1321, `>=11.0.6 <=11.0.9`) — *Proto Key Bypasses Cache-Key Weighting in minimatch's Shared Matcher Cache*.
   - **Patched version:** `minimatch >=11.0.10` (`fixAvailable: true`).
   - **SOFISAM exposure:** Dev-only linter dependency, not included in the Next.js production runtime.
   - **Safe upgrade option (deferred post-approval):** Controlled lockfile update of `minimatch` to `>=11.0.10`.

---

## 13. Files Changed

Phase 4.2 source and test changes (all local and uncommitted):
- [src/lib/tokens.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/tokens.ts)
- [src/lib/validation.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/validation.ts)
- [src/app/api/admin/login/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/login/route.ts)
- [src/app/api/admin/register/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/admin/register/route.ts)
- [src/app/api/public/enquiries/contact/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/enquiries/contact/route.ts)
- [src/app/api/public/enquiries/private/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/enquiries/private/route.ts)
- [src/app/api/public/newsletter/route.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/app/api/public/newsletter/route.ts)
- [tests/phase4_1_1-security-hardening.test.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/tests/phase4_1_1-security-hardening.test.ts)
- [PHASE_4_2_PRE_PRODUCTION_HARDENING_REPORT.md](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/PHASE_4_2_PRE_PRODUCTION_HARDENING_REPORT.md) (this report)

`package.json` and `package-lock.json` were not modified during Phase 4.2.

---

## 14. Security Regression Review

Verified intact across Phases 1–4.1.1:
- Centralised RBAC (`requireAdmin()`, `requireSuperAdmin()`, `requireRole()`) and single-Superadmin invariant remain unchanged.
- JWT HS256 signing/verification, `tokenVersion` session invalidation, `passwordChangedAt` validation, and `HttpOnly`/`SameSite`/production `Secure` cookie configuration remain unchanged.
- Svix raw-body webhook signature verification remains unmodified; sanitisation runs before persistence.
- `safeParseJsonObject()` only validates JSON object structure prior to schema validation and does not weaken CSRF/Origin checks, rate limiting, honeypot validation, or `503` DB error semantics.

---

## 15. Test Results

- **Phase 4.2 standalone regression tests:**
  - Command: `npx tsx --tsconfig tsconfig.json tests/phase4_1_1-security-hardening.test.ts --phase42`
  - Result: **PASS** (`PHASE 4.2 HARDENING TESTS (F-L1, F-L2, F-L3) PASSED.`, exit code `0`).
- **Full automated regression suite (`npm test`):**
  - Suites executed: `auth-rbac-session.test.ts`, `phase3-user-management.test.ts`, `phase4-invitations-recovery.test.ts`, `phase4_1-hardening.test.ts`, `phase4_1_1-security-hardening.test.ts`.
  - Result: **PASS** (exit code `0`).
- **Test safety & scope note (verified vs. runtime assumptions):**
  - Automated tests mock Resend/email dispatch in-process and exercise the non-Next.js fallback scheduler for `after()`, so live Vercel serverless `after()` scheduling and live Resend API delivery/webhook signatures are verified by code inspection rather than live network execution.

---

## 16. TypeScript Result

- Command: `npx tsc --noEmit`
- Result: **PASS** (exit code `0`, zero type errors).

---

## 17. ESLint Result

- Command: `npm run lint`
- Result: **PASS** (exit code `0`, zero errors, zero warnings).

---

## 18. Production Build Result

- Command: `npm run build`
- Result: **PASS** (exit code `0`, Next.js `16.4.6` with Turbopack compiled 22 static/dynamic routes cleanly).

---

## 19. Remaining Limitations

- **Local vs. deployed runtime:** Automated tests run locally with in-memory/mocked database or email stubs where applicable and without live Resend delivery; deployed Vercel serverless `after()` execution, live Resend domain sender/Svix webhook delivery, and production MongoDB Atlas multi-document transaction runtime should be smoke-checked upon controlled production deployment.
- **Deferred dependency upgrades:** The three `npm audit` findings (`mongodb@7.8.0`, `cross-spawn@7.0.6`, `minimatch@11.0.9`) remain locked pending an explicit dependency update decision outside Phase 4.2.

---

## 20. Confirmation of No Production Changes

- No production database records, collections, or MongoDB Atlas indexes were modified.
- No production environment variables, `.env`, or `.env.local` values were altered.
- No live Resend emails were dispatched, and no real invitations or password-reset tokens were issued or consumed.

---

## 21. Confirmation of No Git Commits, Pushes or Deployments

- Zero `git commit`, `git push`, `git merge`, or Vercel deployment actions were executed.
- All Phase 4.2 edits remain strictly local in the working tree.

---

## 22. Recommended Next Phase

1. **Human Review & Approval:** Review the local diff and `PHASE_4_2_PRE_PRODUCTION_HARDENING_REPORT.md`.
2. **Optional Controlled Dependency Maintenance:** Before or alongside release tagging, consider updating `mongodb` (`>=7.9.0` via `mongoose`) and devDependencies (`cross-spawn >=7.1.1`, `minimatch >=11.0.10`) in a dedicated commit with lockfile verification.
3. **Controlled Staging / Production Deployment & Live Smoke Check:** Once approved, commit, deploy, and perform a controlled live verification of MongoDB Atlas transactions, Vercel `after()` email dispatch, Resend sender/Svix webhook delivery, and Superadmin login.
