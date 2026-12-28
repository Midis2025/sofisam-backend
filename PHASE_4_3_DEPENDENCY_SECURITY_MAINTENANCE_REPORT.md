# SOFISAM Backend — Phase 4.3 Dependency Security Maintenance Report

**Project:** `sofisam-backend`  
**Database:** MongoDB Atlas (`sofisam_admin`)  
**Phase:** 4.3 — Dependency Security Maintenance  
**Execution Scope:** Local workspace only (`main` branch, uncommitted, unpushed, undeployed)  
**Environment:** Node.js `v22.20.0`, npm `10.9.3`

---

## 1. Executive Summary

Phase 4.3 completed a full dependency security review and safely resolved **all** reported `npm audit` vulnerabilities (`0` remaining across both production and development dependencies) without any major version upgrades or breaking changes:

- **Runtime driver patch:** Updated direct dependency `mongoose` from `9.12.2` to `9.13.7` (`package.json` updated from `^9.12.2` to `^9.13.7`), resolving transitive runtime dependency `mongodb` from `7.8.0` to `7.9.1` (alongside `bson` `7.3.4` → `7.4.0` and `@mongodb-js/saslprep` `1.6.3` → `1.6.7`), fixing advisory `GHSA-c5cf-gf4q-92vj`.
- **Development tooling patches:** Ran `npm audit fix` (without `--force`) to update transitive devDependencies `cross-spawn` (`7.0.6` → `7.1.2`, resolving `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`) and nested `minimatch` (`11.0.9` → `11.0.28`, resolving `GHSA-3924-r96c-gp9w`, alongside `brace-expansion` `5.0.13` → `5.1.6` and `@isaacs/nonrecursive-glob-match` `1.1.0` → `1.1.13`).
- **Validation & Regression:** `npm install`, `npm audit`, `npm audit --omit=dev`, `npm test` (all 5 suites), `npx tsc --noEmit`, `npm run lint`, and `npm run build` all exited with code `0`.

**Verdict:** **`PASS`** — All identified vulnerabilities resolved (`0 vulnerabilities`) with zero regressions.

---

## 2. Initial Dependency Audit

Pre-remediation inspection recorded:
- **Runtime environment:** Node.js `v22.20.0`, npm `10.9.3`.
- **Initial Git branch:** `main` (existing Phase 1–4.2 uncommitted work preserved untouched).
- **Configured scripts (`package.json`):** `dev`, `build`, `start`, `lint`, `test` (runs `auth-rbac-session.test.ts`, `phase3-user-management.test.ts`, `phase4-invitations-recovery.test.ts`, `phase4_1-hardening.test.ts`, `phase4_1_1-security-hardening.test.ts` sequentially via `tsx`).

Baseline command results before Phase 4.3 edits:

| Command | Exit Code | Summary Output |
|---|---|---|
| `npm ls mongodb mongoose cross-spawn minimatch` | `0` | `mongoose@9.12.2` → `mongodb@7.8.0`; `eslint@9.39.5` → `cross-spawn@7.0.6` & `minimatch@3.1.5`; `@typescript-eslint/typescript-estree@8.73.0` → `minimatch@11.0.9` |
| `npm audit --omit=dev` | `1` | `2 moderate severity vulnerabilities` (`mongodb`, `mongoose`) |
| `npm audit` | `1` | `4 vulnerabilities (1 low, 2 moderate, 1 critical)` |
| `npm outdated` | `1` | Listed minor/patch & major candidates including `mongoose` (`9.12.2` → wanted `9.13.7`), plus unrelated major/minor packages (`next`, `eslint`, `typescript`, `zod`, `resend`, etc.) not associated with security advisories |

---

## 3. Vulnerabilities Identified

All advisories returned by `npm audit --json` before remediation:

### 3.1 `mongodb` (`7.8.0`) / `mongoose` (`9.12.2`)
- **Direct vs. Transitive:** `mongoose` is a **direct runtime** dependency (`package.json`); `mongodb` is a **transitive runtime** dependency (`sofisam-backend` → `mongoose@9.12.2` → `mongodb@7.8.0`).
- **Exposure:** Runtime production server dependency.
- **Advisory:** `GHSA-c5cf-gf4q-92vj` (npm source `1252655`, CWE-923, CVSS `6.5`) — *MongoDB Node.js Driver: OIDC ENVIRONMENT confusion bypasses ALLOWED_HOSTS and leaks human-callback bearer tokens*.
- **Severity:** Moderate.
- **Vulnerable Range:** `mongodb >=6.7.0 <7.9.0` (flagged against `mongoose 0.0.3 - 0.0.6 || 8.5.0 - 9.12.3`).
- **First Patched Version:** `mongodb >=7.9.0` (`mongoose >=9.13.x`, which depends on `mongodb: ~7.9`).
- **Application Exposure Assessment:** [src/lib/mongodb.ts](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/src/lib/mongodb.ts) connects via standard MongoDB Atlas `MONGODB_URI` (`mongodb+srv://` / `mongodb://` SCRAM authentication). SOFISAM does **not** configure or use MongoDB OIDC callback authentication, so the vulnerable code path is not exercised.

### 3.2 `cross-spawn` (`7.0.6`)
- **Direct vs. Transitive:** **Transitive development-only** dependency (`sofisam-backend` → `eslint@9.39.5` → `cross-spawn@7.0.6`).
- **Exposure:** Development/linting CLI tooling only (`npm run lint`); not bundled into Next.js server/client runtime. (Note: the local workstation OS is Windows, making clean patching relevant even for dev-only execution.)
- **Advisories:**
  - `GHSA-ghv9-86vm-4v8m` (npm source `1250823`, Severity: **Critical**, CWE-78, range `>=7.0.0 <7.1.0`) — *Command injection on Windows when spawning batch files*.
  - `GHSA-m6qr-m48x-3xhh` (npm source `1251546`, Severity: **High**, CWE-88, range `>=7.0.4 <7.1.0`) — *Argument injection on Windows via backslashes before a double quote*.
  - `GHSA-w3gc-668g-rf8f` (npm source `1251581`, Severity: **High**, CWE-78, CVSS `8.1`, range `>=7.0.0 <7.1.1`) — *Command injection on Windows when the command is not a plain program name or path*.
- **First Patched Version:** `>=7.1.1`.
- **Application Exposure Assessment:** Invoked only internally by `eslint` tooling (`cross-spawn` is not imported by application code).

### 3.3 `minimatch` (`11.0.9`)
- **Direct vs. Transitive:** **Transitive development-only** dependency (`sofisam-backend` → `eslint-config-next@16.4.6` → `typescript-eslint@8.73.0` → `@typescript-eslint/typescript-estree@8.73.0` → `minimatch@11.0.9`, nested at `node_modules/@typescript-eslint/typescript-estree/node_modules/minimatch`).
- **Exposure:** Development/linting AST file-matching tooling only; not included in the Next.js production runtime. (Separate `minimatch@3.1.5` copies under `eslint@9.39.5` were outside the affected range.)
- **Advisory:** `GHSA-3924-r96c-gp9w` (npm source `1251593`, Severity: **Low**, CWE-1321, CVSS `3.7`) — *Proto Key Bypasses Cache-Key Weighting in minimatch's Shared Matcher Cache*.
- **Vulnerable Range:** `>=11.0.6 <=11.0.9`.
- **First Patched Version:** `>=11.0.10`.
- **Application Exposure Assessment:** Only used by TypeScript ESLint glob/tsconfig matching during local linting.

### 3.4 Additional Vulnerabilities
- None (`npm audit` reported no additional advisories beyond those listed above). Non-vulnerable outdated packages reported by `npm outdated` were intentionally left untouched.

---

## 4. Dependencies Updated

1. Ran `npm install mongoose@^9.13.7 --save` so both [package.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/package.json) and [package-lock.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/package-lock.json) enforce the patched Mongoose 9 minor line (`>=9.13.7`), bringing `mongodb` onto `~7.9` (`7.9.1`).
2. Ran `npm audit fix` (without `--force`) to resolve transitive devDependencies `cross-spawn` (`>=7.1.1`) and nested `minimatch` (`>=11.0.10`) cleanly within existing parent semver ranges (`eslint@9.39.5` and `@typescript-eslint/typescript-estree@8.73.0`).
3. Verified lockfile consistency with `npm install`.

---

## 5. Previous and New Versions

Exact package transitions observed from `git diff -- package.json package-lock.json`:

| Package | Scope / Kind | Previous Version | New Version | Resolved Advisory / Reason |
|---|---|---|---|---|
| `mongoose` | Direct runtime | `9.12.2` (`^9.12.2`) | `9.13.7` (`^9.13.7`) | Pulls patched `mongodb@7.9.1` |
| `mongodb` | Transitive runtime (`mongoose`) | `7.8.0` | `7.9.1` | Fixes `GHSA-c5cf-gf4q-92vj` |
| `bson` | Transitive runtime (`mongoose`/`mongodb`) | `7.3.4` | `7.4.0` | Driver minor alignment |
| `@mongodb-js/saslprep` | Transitive runtime (`mongodb`) | `1.6.3` | `1.6.7` | Driver patch alignment |
| `cross-spawn` | Transitive dev (`eslint`) | `7.0.6` | `7.1.2` | Fixes `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f` |
| `minimatch` (`@typescript-eslint/typescript-estree`) | Transitive dev (`eslint-config-next`) | `11.0.9` | `11.0.28` | Fixes `GHSA-3924-r96c-gp9w` |
| `brace-expansion` (`@typescript-eslint/typescript-estree`) | Transitive dev (`minimatch`) | `5.0.13` | `5.1.6` | Sub-dependency alignment |
| `@isaacs/nonrecursive-glob-match` | Transitive dev (`minimatch`) | `1.1.0` | `1.1.13` | Sub-dependency alignment |

---

## 6. Compatibility Analysis

- **Node.js Engine Compatibility:**
  - `mongoose@9.13.7`: `engines.node >=20.19.0` (compatible with local `v22.20.0` and Node 20/22 LTS).
  - `mongodb@7.9.1`: `engines.node >=20.19.0`.
  - `cross-spawn@7.1.2`: `engines.node >= 8`.
  - `minimatch@11.0.28`: `engines.node 20 || >=22`.
- **Framework & Toolchain Compatibility:**
  - `next` remains locked at `16.4.6`, `react` / `react-dom` at `19.3.0`, `typescript` at `5.9.3`, `eslint` at `9.39.5`, and `eslint-config-next` at `16.4.6` — **zero major upgrades**.
  - `mongoose` `9.12.2` → `9.13.7` and `mongodb` `7.8.0` → `7.9.1` preserve Mongoose Schema hooks, `ObjectId` handling, replica-set `mongoose.startSession()` / `withTransaction()`, and SCRAM `mongodb+srv://` connections.
  - Verified clean compilation and runtime behaviour across TypeScript (`npx tsc --noEmit`), ESLint (`npm run lint`), Next.js Turbopack production build (`npm run build`), and live Atlas transaction tests in `npm test`.

---

## 7. Files Modified

Only the Phase 4.3 dependency manifests and this report were added/modified during Phase 4.3 (all pre-existing Phase 1–4.2 local changes remain preserved):

- [package.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/package.json) (`"mongoose": "^9.12.2"` → `"mongoose": "^9.13.7"`, preserving the existing Phase 3–4 `"test"` script line)
- [package-lock.json](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/package-lock.json) (consistent lockfile resolution for the 8 updated packages)
- [PHASE_4_3_DEPENDENCY_SECURITY_MAINTENANCE_REPORT.md](file:///c:/Users/pc/Desktop/soifsam-backend/sofisam-backend/PHASE_4_3_DEPENDENCY_SECURITY_MAINTENANCE_REPORT.md) (this report)

---

## 8. Final Dependency Tree

Output from `npm ls mongodb mongoose cross-spawn minimatch` after final updates:

```text
sofisam-backend@0.1.0 C:\Users\pc\Desktop\soifsam-backend\sofisam-backend
+-- eslint-config-next@16.4.6
| +-- eslint-plugin-import@2.32.0
| | `-- minimatch@3.1.5 deduped
| +-- eslint-plugin-jsx-a11y@6.10.2
| | `-- minimatch@3.1.5 deduped
| +-- eslint-plugin-react@7.37.5
| | `-- minimatch@3.1.5 deduped
| `-- typescript-eslint@8.73.0
|   `-- @typescript-eslint/typescript-estree@8.73.0
|     `-- minimatch@11.0.28
+-- eslint@9.39.5
| +-- @eslint/config-array@0.21.2
| | `-- minimatch@3.1.5 deduped
| +-- @eslint/eslintrc@3.3.7
| | `-- minimatch@3.1.5 deduped
| +-- cross-spawn@7.1.2
| `-- minimatch@3.1.5
`-- mongoose@9.13.7
  `-- mongodb@7.9.1
```

---

## 9. Final npm Audit Results

| Command | Exit Code | Result |
|---|---|---|
| `npm install` | `0` | `up to date, audited 430 packages in 2s`, `found 0 vulnerabilities` |
| `npm audit` | `0` | `found 0 vulnerabilities` |
| `npm audit --omit=dev` | `0` | `found 0 vulnerabilities` |

---

## 10. Test Results with Exit Codes

All post-update checks ran after the final dependency edits:

| Check / Command | Exit Code | Observed Result |
|---|---|---|
| `npm test` | `0` | All 5 suites passed sequentially: `auth-rbac-session.test.ts` (12/12 auth + Phase 2.1 hardening), `phase3-user-management.test.ts` (RBAC, user management, activity logs), `phase4-invitations-recovery.test.ts` (invitations, resend/revoke, forgot/reset, password change), `phase4_1-hardening.test.ts` (transactions, `after()`, resend CAS, webhook sanitisation, SEC-L1..L6), and `phase4_1_1-security-hardening.test.ts` (SEC-M3, SEC-M4, Phase 4.2 F-L1/F-L2/F-L3). Uses `@example.invalid` synthetic records with `finally` cleanup and mocked Resend `Emails.prototype.send` (no live emails sent). |
| `npx tsc --noEmit` | `0` | Zero TypeScript errors |
| `npm run lint` | `0` | ESLint passed with zero errors/warnings |
| `npm run build` | `0` | Next.js `16.4.6` (Turbopack) compiled and generated all 22 static/dynamic routes cleanly (framework `"middleware" file convention is deprecated` notice only) |

Regression coverage explicitly exercised across `npm test`:
- Login/logout, `tokenVersion` & `passwordChangedAt` session invalidation, Superadmin/admin role separation, user management, invitation accept/resend/revoke, forgot/reset/change password, CSRF/Origin verification, rate limiting & proxy IP extraction, webhook sanitisation & Svix validation, and public contact/private-enquiry/newsletter endpoints.
- **Test boundary note:** As in prior local phases, live Resend HTTP delivery and deployed Vercel `after()` serverless execution are mocked/stubbed in local CLI tests and require post-deploy smoke verification in production.

---

## 11. Remaining Vulnerabilities and Explanations

- **Remaining npm audit vulnerabilities:** **None (`0 vulnerabilities`)** in both `npm audit` and `npm audit --omit=dev`.
- **Intentional non-upgrades (`npm outdated`):** Major/minor version bumps without security advisories (e.g., `next@16.5.3`, `eslint@10.17.0`, `typescript@7.1.2`, `@types/node@26.6.12`, `recharts`, `resend`, `svix`, `zod`, etc.) were intentionally preserved to avoid unnecessary breaking changes.

---

## 12. Recommendations for the Next Phase

1. **Review & Approve Local Changes:** Inspect `git diff -- package.json package-lock.json` alongside this report (`PHASE_4_3_DEPENDENCY_SECURITY_MAINTENANCE_REPORT.md`).
2. **Release Preparation & Environment Checklist:** Once ready to deploy, commit the approved local work on `main` (never before user approval), verify production environment settings in Vercel & Resend (verified `RESEND_FROM_EMAIL`, Resend Click Tracking OFF, `ADMIN_REGISTRATION_ENABLED=false`, `DISABLE_LOCAL_LOGIN_RATE_LIMIT` unset), and run live post-deploy smoke verification (Vercel `after()` email delivery, Resend Svix webhook, Atlas connectivity, Superadmin login).
3. **Future Scheduled Maintenance (Optional):** Keep `PHASE 4.x` optional CSP `Report-Only` rollout (`F-L4`) as a separate future enhancement after production launch.

---

## Confirmation of Restrictions

- No production database records, collections, or MongoDB Atlas indexes were altered (test suites clean up `@example.invalid` synthetic records).
- No `.env`, `.env.local`, or production environment variables were modified.
- No live Resend emails were sent.
- No Git commits, pushes, merges, or deployments were executed.
