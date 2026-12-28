import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { SignJWT } from 'jose';
import mongoose from 'mongoose';
import { NextRequest } from 'next/server';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

// In-memory cookie jar mock for Next.js `cookies()` inside route/auth calls during CLI test execution
const activeCookies = new Map<string, string>();
let mockedCookieHeaderOverride: string | null = null;

const mockCookieStore = {
  get(name: string) {
    if (mockedCookieHeaderOverride !== null) {
      const pairs = mockedCookieHeaderOverride.split(';').map((p) => p.trim());
      for (const pair of pairs) {
        const idx = pair.indexOf('=');
        if (idx > 0 && pair.slice(0, idx) === name) {
          return { name, value: pair.slice(idx + 1) };
        }
      }
      return undefined;
    }
    const val = activeCookies.get(name);
    return val !== undefined ? { name, value: val } : undefined;
  },
  set(name: string, value: string) {
    activeCookies.set(name, value);
  },
  delete(name: string) {
    activeCookies.delete(name);
  },
  has(name: string) {
    return this.get(name) !== undefined;
  },
  getAll() {
    return Array.from(activeCookies.entries()).map(([name, value]) => ({ name, value }));
  },
};

// Patch CJS export of next/headers BEFORE dynamically importing modules that call cookies()
const require = createRequire(import.meta.url);
const cjsHeaders = require('next/headers');
cjsHeaders.cookies = async () => mockCookieStore;

function setTestSessionCookie(token: string | null) {
  activeCookies.clear();
  mockedCookieHeaderOverride = null;
  if (token !== null) {
    activeCookies.set(SESSION_COOKIE_NAME_CONST, token);
  }
}

const SESSION_COOKIE_NAME_CONST = 'sofisam_admin_session';

function makeAdminRequest(url: string, method = 'GET', body?: unknown): NextRequest {
  const headers: Record<string, string> = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
  };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function runTests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    {
      SESSION_COOKIE_NAME,
      signSessionToken,
      getCurrentAdmin,
      requireAdmin,
      requireRole,
      requireSuperAdmin,
      invalidateAdminSessions,
      deactivateAdminAccount,
      reactivateAdminAccount,
      updateAdminPasswordWithInvalidation,
      changeAdminRoleWithInvalidation,
      AuthError,
    },
    { verifyAdminCsrf },
    { middleware, config: middlewareConfig },
    {
      getClientIp,
      getRateLimitKey,
      isLocalLoginRateLimitDisabled,
      recordFailedAttempt,
      clearRateLimit,
      checkRateLimit,
    },
    { POST: loginPost },
    { POST: registerPost },
    { POST: logoutPost },
    { GET: meGet },
    { GET: healthDbGet },
    { POST: publicContactPost },
    { POST: publicPrivatePost },
    { POST: publicNewsletterPost },
    { POST: contactAliasPost },
    { POST: enquiriesAliasPost },
    { POST: newsletterAliasPost },
    { GET: statsGet },
    { GET: analyticsGet },
    { GET: recentGet },
    { GET: enquiriesGet },
    { PATCH: enquiryPatch, DELETE: enquiryDelete },
    { GET: newsletterGet },
    { PATCH: newsletterPatch, DELETE: newsletterDelete },
    { GET: emailsGet },
    { GET: emailStatsGet },
    { GET: emailHealthGet },
    { POST: emailReconcilePost },
    { GET: emailTestGet, POST: emailTestPost },
    { GET: emailLogsAliasGet },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/lib/auth'),
    import('@/lib/csrf'),
    import('@/middleware'),
    import('@/lib/rateLimit'),
    import('@/app/api/admin/login/route'),
    import('@/app/api/admin/register/route'),
    import('@/app/api/admin/logout/route'),
    import('@/app/api/admin/me/route'),
    import('@/app/api/health/database/route'),
    import('@/app/api/public/enquiries/contact/route'),
    import('@/app/api/public/enquiries/private/route'),
    import('@/app/api/public/newsletter/route'),
    import('@/app/api/contact/route'),
    import('@/app/api/enquiries/route'),
    import('@/app/api/newsletter/route'),
    import('@/app/api/admin/dashboard/stats/route'),
    import('@/app/api/admin/dashboard/analytics/route'),
    import('@/app/api/admin/dashboard/recent/route'),
    import('@/app/api/admin/enquiries/route'),
    import('@/app/api/admin/enquiries/[id]/route'),
    import('@/app/api/admin/newsletter/route'),
    import('@/app/api/admin/newsletter/[id]/route'),
    import('@/app/api/admin/emails/route'),
    import('@/app/api/admin/emails/stats/route'),
    import('@/app/api/admin/emails/health/route'),
    import('@/app/api/admin/emails/reconcile/route'),
    import('@/app/api/admin/emails/test-contact/route'),
    import('@/app/api/admin/email-logs/route'),
  ]);

  await connectToDatabase();

  const runId = crypto.randomBytes(4).toString('hex');
  const testAdminEmail = `phase2-test-admin-${runId}@example.invalid`;
  const testPasswordInitial = 'InitialPass123!';
  const testPasswordUpdated = 'UpdatedPass456!';
  const syntheticIp = '198.51.100.91';
  const syntheticLoginKey = getRateLimitKey('adminLogin', syntheticIp);
  const syntheticRegisterKey = getRateLimitKey('adminRegister', syntheticIp);

  let createdAdminId: string | null = null;

  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origFlag = process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT;
  const origMongoUri = process.env.MONGODB_URI;

  try {
    // Ensure isolated test admin creation (never touches real Superadmin)
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(testPasswordInitial, salt);
    const createdAdmin = await Admin.create({
      name: 'Phase Two Test Admin',
      email: testAdminEmail,
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    createdAdminId = createdAdmin._id.toString();
    assert.equal(createdAdmin.tokenVersion, 0);
    assert.equal(createdAdmin.passwordChangedAt, null);

    // Inspect existing super_admin read-only (do NOT modify!)
    const realSuperAdmin = await Admin.findOne({ role: 'super_admin' })
      .select('_id email name role isActive tokenVersion')
      .lean();
    assert.ok(realSuperAdmin, 'An existing super_admin account is required in sofisam_admin for RBAC verification');

    // =========================================================================
    // 1. AUTHENTICATION TESTS (12 cases)
    // =========================================================================

    // Case 1: Valid Superadmin login (exercised via route handler with isolated in-memory Admin stub so real DB record is never modified)
    {
      const superTestHash = await bcrypt.hash('SuperTestPass123!', 10);
      const fakeSuperId = realSuperAdmin._id.toString();
      const origFindOne = Admin.findOne.bind(Admin);
      const origFindById = Admin.findById.bind(Admin);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Admin as any).findOne = () =>
        Promise.resolve({
          _id: new mongoose.Types.ObjectId(fakeSuperId),
          email: realSuperAdmin.email,
          name: realSuperAdmin.name,
          role: 'super_admin',
          isActive: true,
          passwordHash: superTestHash,
          lastLoginAt: null,
          save: async () => undefined,
        });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Admin as any).findById = (id: string) => ({
        select: () => ({
          lean: async () =>
            id === fakeSuperId
              ? {
                  _id: new mongoose.Types.ObjectId(fakeSuperId),
                  email: realSuperAdmin.email,
                  name: realSuperAdmin.name,
                  role: 'super_admin',
                  isActive: true,
                  tokenVersion: realSuperAdmin.tokenVersion ?? 0,
                }
              : null,
        }),
      });

      try {
        setTestSessionCookie(null);
        const res = await loginPost(
          makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
            email: realSuperAdmin.email,
            password: 'SuperTestPass123!',
          })
        );
        assert.equal(res.status, 200, 'Valid Superadmin login must return 200');
        const body = await res.json();
        assert.equal(body.admin.role, 'super_admin');
        assert.ok(activeCookies.get(SESSION_COOKIE_NAME), 'Superadmin login must set JWT cookie');
      } finally {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (Admin as any).findOne = origFindOne;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (Admin as any).findById = origFindById;
      }
    }

    // Case 2: Valid Admin login (real DB roundtrip on isolated test admin)
    setTestSessionCookie(null);
    const adminLoginRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordInitial,
      })
    );
    assert.equal(adminLoginRes.status, 200, 'Valid Admin login must return 200');
    const adminLoginJson = await adminLoginRes.json();
    assert.equal(adminLoginJson.admin.role, 'admin');
    const adminInitialToken = activeCookies.get(SESSION_COOKIE_NAME) || '';
    assert.ok(adminInitialToken.length > 20, 'Admin login must issue signed JWT cookie');

    // Case 3: Invalid password -> 401
    const badPassRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: 'CompletelyWrongPassword99!',
      })
    );
    assert.equal(badPassRes.status, 401, 'Invalid password must return 401');

    // Case 4: Nonexistent account -> 401
    const missingAcctRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: `missing-${runId}@example.invalid`,
        password: 'SomePassword123!',
      })
    );
    assert.equal(missingAcctRes.status, 401, 'Nonexistent account must return 401');

    // Case 5: Inactive account login -> 401
    await deactivateAdminAccount(createdAdminId);
    const inactiveLoginRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordInitial,
      })
    );
    assert.equal(inactiveLoginRes.status, 401, 'Inactive account login must return 401');

    // Reactivate for token checks and refresh token
    await reactivateAdminAccount(createdAdminId);
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordInitial,
      })
    );
    const validAdminToken = activeCookies.get(SESSION_COOKIE_NAME) || '';
    assert.ok(validAdminToken.length > 20);

    // Case 6: Missing JWT -> 401
    setTestSessionCookie(null);
    assert.equal(await getCurrentAdmin(), null);
    await assert.rejects(() => requireAdmin(), (err: unknown) => err instanceof AuthError && err.status === 401);

    // Case 7: Invalid JWT (wrong secret) -> 401
    const wrongSecretToken = await new SignJWT({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Test',
      role: 'admin',
      tokenVersion: 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('wrong-secret-key-for-testing-only-123456'));
    setTestSessionCookie(wrongSecretToken);
    assert.equal(await getCurrentAdmin(), null, 'JWT signed with wrong secret must fail');

    // Case 8: Expired JWT -> 401
    const expiredToken = await new SignJWT({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Test',
      role: 'admin',
      tokenVersion: 1,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
    setTestSessionCookie(expiredToken);
    assert.equal(await getCurrentAdmin(), null, 'Expired JWT must be rejected');

    // Case 9: Malformed JWT -> 401
    setTestSessionCookie('not.a.valid-jwt');
    assert.equal(await getCurrentAdmin(), null, 'Malformed JWT must be rejected');

    // Legacy JWT without tokenVersion claim -> 401
    const legacyNoVersionToken = await new SignJWT({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Test',
      role: 'admin',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
    setTestSessionCookie(legacyNoVersionToken);
    assert.equal(await getCurrentAdmin(), null, 'JWT missing tokenVersion claim must be rejected');

    // Case 10: Missing account after token issuance -> 401
    const ghostIdToken = await signSessionToken({
      adminId: new mongoose.Types.ObjectId().toString(),
      email: 'ghost@example.invalid',
      name: 'Ghost',
      role: 'super_admin',
      tokenVersion: 0,
    });
    setTestSessionCookie(ghostIdToken);
    assert.equal(await getCurrentAdmin(), null, 'Deleted/nonexistent account JWT must be rejected');

    // Case 11: Token version mismatch -> 401
    const mismatchedVersionToken = await signSessionToken({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Phase Two Test Admin',
      role: 'admin',
      tokenVersion: 999,
    });
    setTestSessionCookie(mismatchedVersionToken);
    assert.equal(await getCurrentAdmin(), null, 'Token version mismatch must be rejected');

    // Case 12: Password-change invalidation (iat < passwordChangedAt even if tokenVersion matches, plus tokenVersion bump)
    const oldIatSec = Math.floor(Date.now() / 1000) - 120;
    const preChangeToken = await new SignJWT({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Phase Two Test Admin',
      role: 'admin',
      tokenVersion: 3,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(oldIatSec)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
    const newHash = await bcrypt.hash(testPasswordUpdated, 10);
    await updateAdminPasswordWithInvalidation(createdAdminId, newHash);
    setTestSessionCookie(preChangeToken);
    assert.equal(await getCurrentAdmin(), null, 'JWT issued before passwordChangedAt must be rejected');
    setTestSessionCookie(validAdminToken);
    assert.equal(await getCurrentAdmin(), null, 'Prior JWT must be rejected after password change');

    console.log('✓ Automated authentication tests (12/12) passed');

    // =========================================================================
    // 2. AUTHORIZATION & PRIVILEGE ESCALATION TESTS (10 cases)
    // =========================================================================

    // Fresh login as test admin with updated password
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordUpdated,
      })
    );
    const freshAdminToken = activeCookies.get(SESSION_COOKIE_NAME) || '';

    // Sign a read-only Superadmin session token using realSuperAdmin's authoritative DB tokenVersion
    const superAdminToken = await signSessionToken({
      adminId: realSuperAdmin._id.toString(),
      email: realSuperAdmin.email,
      name: realSuperAdmin.name,
      role: 'super_admin',
      tokenVersion: typeof realSuperAdmin.tokenVersion === 'number' ? realSuperAdmin.tokenVersion : 0,
    });

    // 1. Superadmin accessing permitted endpoints (CRM + Email management)
    setTestSessionCookie(superAdminToken);
    assert.equal((await meGet()).status, 200);
    assert.equal((await statsGet()).status, 200);
    assert.equal((await emailsGet(makeAdminRequest('http://localhost:3000/api/admin/emails'))).status, 200);
    assert.equal((await emailStatsGet(makeAdminRequest('http://localhost:3000/api/admin/emails/stats'))).status, 200);
    assert.equal((await emailHealthGet()).status, 200);
    assert.equal((await emailTestGet(makeAdminRequest('http://localhost:3000/api/admin/emails/test-contact'))).status, 200);
    assert.equal((await emailLogsAliasGet(makeAdminRequest('http://localhost:3000/api/admin/email-logs'))).status, 200);

    // 2. Admin accessing permitted CRM endpoints
    setTestSessionCookie(freshAdminToken);
    const meAdminRes = await meGet();
    assert.equal(meAdminRes.status, 200);
    const meAdminJson = await meAdminRes.json();
    assert.equal(meAdminJson.admin.role, 'admin');
    assert.equal(meAdminJson.admin.permissions.canManageEmails, false);
    assert.equal(meAdminJson.admin.permissions.canAccessSettings, false);
    assert.equal(meAdminJson.admin.permissions.canManageAdmins, false);
    assert.equal((meAdminJson.admin as Record<string, unknown>).passwordHash, undefined);

    assert.equal((await statsGet()).status, 200);
    assert.equal((await analyticsGet(makeAdminRequest('http://localhost:3000/api/admin/dashboard/analytics'))).status, 200);
    assert.equal((await recentGet(makeAdminRequest('http://localhost:3000/api/admin/dashboard/recent'))).status, 200);
    assert.equal((await enquiriesGet(makeAdminRequest('http://localhost:3000/api/admin/enquiries'))).status, 200);
    assert.equal((await newsletterGet(makeAdminRequest('http://localhost:3000/api/admin/newsletter'))).status, 200);

    // 3 & 9 & 10. Admin accessing Superadmin-only email/settings endpoints directly (bypassing UI) -> 403
    assert.equal((await emailsGet(makeAdminRequest('http://localhost:3000/api/admin/emails'))).status, 403);
    assert.equal((await emailStatsGet(makeAdminRequest('http://localhost:3000/api/admin/emails/stats'))).status, 403);
    assert.equal((await emailHealthGet()).status, 403);
    assert.equal((await emailReconcilePost(makeAdminRequest('http://localhost:3000/api/admin/emails/reconcile', 'POST'))).status, 403);
    assert.equal((await emailTestGet(makeAdminRequest('http://localhost:3000/api/admin/emails/test-contact'))).status, 403);
    assert.equal((await emailTestPost(makeAdminRequest('http://localhost:3000/api/admin/emails/test-contact', 'POST', {}))).status, 403);
    assert.equal((await emailLogsAliasGet(makeAdminRequest('http://localhost:3000/api/admin/email-logs'))).status, 403);
    await assert.rejects(() => requireSuperAdmin(), (err: unknown) => err instanceof AuthError && err.status === 403);

    // 4. Unauthenticated requests -> 401
    setTestSessionCookie(null);
    assert.equal((await meGet()).status, 401);
    assert.equal((await statsGet()).status, 401);
    assert.equal((await emailsGet(makeAdminRequest('http://localhost:3000/api/admin/emails'))).status, 401);
    assert.equal((await emailHealthGet()).status, 401);

    // 5. Fake Superadmin role claim inside JWT while DB role is 'admin' -> authoritative DB check rejects (403)
    const currentDbAdmin = await Admin.findById(createdAdminId).select('tokenVersion').lean();
    const forgedRoleClaimToken = await signSessionToken({
      adminId: createdAdminId,
      email: testAdminEmail,
      name: 'Phase Two Test Admin',
      role: 'super_admin', // Forged role claim!
      tokenVersion: currentDbAdmin!.tokenVersion,
    });
    setTestSessionCookie(forgedRoleClaimToken);
    const verifiedAdmin = await requireAdmin();
    assert.equal(verifiedAdmin.role, 'admin', 'Authoritative DB role must override forged JWT role claim');
    assert.equal((await emailHealthGet()).status, 403, 'Forged super_admin JWT claim must still receive 403');

    // 6, 7, 8. Role escalation & unauthorized account modification guards
    await assert.rejects(
      () => changeAdminRoleWithInvalidation(createdAdminId!, 'super_admin'),
      (err: unknown) => err instanceof AuthError && err.status === 403,
      'Promoting any admin to super_admin must be rejected with 403'
    );
    await assert.rejects(
      () => changeAdminRoleWithInvalidation(realSuperAdmin._id.toString(), 'admin'),
      (err: unknown) => err instanceof AuthError && err.status === 403,
      'Modifying super_admin role must be rejected with 403'
    );
    await assert.rejects(
      () => requireRole(['super_admin']),
      (err: unknown) => err instanceof AuthError && err.status === 403
    );

    console.log('✓ Authorization & privilege-escalation tests passed');

    // =========================================================================
    // 3. SESSION SECURITY & INVALIDATION TESTS
    // =========================================================================

    setTestSessionCookie(freshAdminToken);
    assert.equal((await statsGet()).status, 200);

    // Increment tokenVersion -> old JWT rejected
    await invalidateAdminSessions(createdAdminId);
    assert.equal((await statsGet()).status, 401, 'Old JWT must be rejected after tokenVersion increment');

    // Fresh login succeeds -> new token works
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordUpdated,
      })
    );
    const postInvalidateToken = activeCookies.get(SESSION_COOKIE_NAME) || '';
    setTestSessionCookie(postInvalidateToken);
    assert.equal((await statsGet()).status, 200);

    // Role change invalidates existing sessions
    await changeAdminRoleWithInvalidation(createdAdminId, 'admin');
    assert.equal((await statsGet()).status, 401, 'Old JWT must be rejected after role update');

    // Fresh login again
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordUpdated,
      })
    );
    const preDeactivateToken = activeCookies.get(SESSION_COOKIE_NAME) || '';
    setTestSessionCookie(preDeactivateToken);
    assert.equal((await statsGet()).status, 200);

    // Deactivation invalidates existing sessions immediately
    await deactivateAdminAccount(createdAdminId);
    assert.equal((await statsGet()).status, 401, 'Deactivated account must lose API access immediately');
    assert.equal((await meGet()).status, 401);

    // Reactivated accounts still cannot reuse pre-deactivation JWT (requires fresh login)
    await reactivateAdminAccount(createdAdminId);
    setTestSessionCookie(preDeactivateToken);
    assert.equal(
      (await statsGet()).status,
      401,
      'Reactivated account must NOT accept pre-deactivation JWT'
    );

    // Fresh login after reactivation works
    const reloginRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: testAdminEmail,
        password: testPasswordUpdated,
      })
    );
    assert.equal(reloginRes.status, 200);
    assert.equal((await statsGet()).status, 200);

    console.log('✓ Session invalidation lifecycle tests passed');

    // =========================================================================
    // 4. PHASE 1 REGRESSION TESTS
    // =========================================================================

    // /emails protected in middleware
    assert.ok(middlewareConfig.matcher.includes('/emails/:path*'));
    const unauthEmailsMiddleware = await middleware(new NextRequest('http://localhost:3000/emails'));
    assert.equal(unauthEmailsMiddleware.status, 307);
    assert.equal(
      unauthEmailsMiddleware.headers.get('location'),
      'http://localhost:3000/login?redirect=%2Femails'
    );

    // Middleware rejects JWT missing tokenVersion
    const legacyMiddlewareRes = await middleware(
      new NextRequest('http://localhost:3000/emails', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${legacyNoVersionToken}` },
      })
    );
    assert.equal(legacyMiddlewareRes.status, 307);

    // Middleware allows valid JWT
    const validMiddlewareRes = await middleware(
      new NextRequest('http://localhost:3000/emails', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${activeCookies.get(SESSION_COOKIE_NAME)}` },
      })
    );
    assert.equal(validMiddlewareRes.status, 200);

    // CSRF validation & cross-origin mutations rejected
    const badHeaders = {
      host: 'localhost:3000',
      origin: 'https://evil.example',
      'content-type': 'application/json',
    };
    assert.equal(
      verifyAdminCsrf(
        new NextRequest('http://localhost:3000/api/admin/logout', {
          method: 'POST',
          headers: { host: 'localhost:3000', origin: 'https://sofisam-seven.vercel.app' },
        })
      )?.status,
      403
    );
    assert.equal((await logoutPost(new NextRequest('http://localhost:3000/api/admin/logout', { method: 'POST', headers: badHeaders }))).status, 403);
    assert.equal((await enquiryPatch(new NextRequest('http://localhost:3000/api/admin/enquiries/123', { method: 'PATCH', headers: badHeaders, body: '{}' }), { params: Promise.resolve({ id: '123' }) })).status, 403);
    assert.equal((await enquiryDelete(new NextRequest('http://localhost:3000/api/admin/enquiries/123', { method: 'DELETE', headers: badHeaders }), { params: Promise.resolve({ id: '123' }) })).status, 403);
    assert.equal((await newsletterPatch(new NextRequest('http://localhost:3000/api/admin/newsletter/123', { method: 'PATCH', headers: badHeaders, body: '{}' }), { params: Promise.resolve({ id: '123' }) })).status, 403);
    assert.equal((await newsletterDelete(new NextRequest('http://localhost:3000/api/admin/newsletter/123', { method: 'DELETE', headers: badHeaders }), { params: Promise.resolve({ id: '123' }) })).status, 403);

    // Admin default role check
    const defaultRoleDoc = new Admin({ name: 'Default Check', email: 'def@example.invalid', passwordHash: 'x' });
    assert.equal(defaultRoleDoc.role, 'admin');

    // Registration restriction check (first-Superadmin bootstrap remains protected)
    const regBlockedRes = await registerPost(
      makeAdminRequest('http://localhost:3000/api/admin/register', 'POST', {
        name: 'Rogue Admin',
        email: `rogue-${runId}@example.invalid`,
        password: 'Password123',
        confirmPassword: 'Password123',
      })
    );
    assert.equal(regBlockedRes.status, 403);

    // Production rate limiting & local bypass verification
    await clearRateLimit(syntheticLoginKey);
    for (let i = 0; i < 5; i++) {
      await recordFailedAttempt(syntheticLoginKey);
    }
    assert.equal((await checkRateLimit(syntheticLoginKey)).allowed, false);

    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT = 'true';
    assert.equal(isLocalLoginRateLimitDisabled(), false, 'Production must never honor local bypass');

    const prodLockedRes = await loginPost(
      new NextRequest('http://localhost:3000/api/admin/login', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-forwarded-for': syntheticIp,
        },
        body: JSON.stringify({ email: testAdminEmail, password: 'WrongPassword1!' }),
      })
    );
    assert.equal(prodLockedRes.status, 429, 'Production login rate limit must lock out after 5 attempts');

    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    assert.equal(isLocalLoginRateLimitDisabled(), true, 'Local dev bypass preserved');

    console.log('✓ Phase 1 regression tests passed');

    // =========================================================================
    // 5. PHASE 2.1 SECURITY HARDENING & RELIABILITY TESTS
    // =========================================================================

    // 5A. Admin model query-update invalidation (no double increment, all update methods)
    {
      await Admin.findByIdAndUpdate(createdAdminId, { isActive: true }); // ensure active
      const baseline = await Admin.findById(createdAdminId).select('tokenVersion').lean();
      let tv = baseline!.tokenVersion;

      // Ordinary lastLoginAt update via save() and updateOne() must NOT bump tokenVersion
      const docForLoginSave = await Admin.findById(createdAdminId);
      docForLoginSave!.lastLoginAt = new Date();
      await docForLoginSave!.save();
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv);

      await Admin.updateOne({ _id: createdAdminId }, { $set: { lastLoginAt: new Date() } });
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv);

      // auth.ts helpers must increment by EXACTLY 1 (no double increment)
      await deactivateAdminAccount(createdAdminId);
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'deactivateAdminAccount must increment tokenVersion by exactly 1');

      await reactivateAdminAccount(createdAdminId);
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'reactivateAdminAccount must increment tokenVersion by exactly 1');

      await updateAdminPasswordWithInvalidation(createdAdminId, newHash);
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'updateAdminPasswordWithInvalidation must increment tokenVersion by exactly 1');

      await changeAdminRoleWithInvalidation(createdAdminId, 'admin');
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'changeAdminRoleWithInvalidation must increment tokenVersion by exactly 1');

      // Direct query updates (without auth.ts helpers) must STILL increment tokenVersion
      await Admin.findByIdAndUpdate(createdAdminId, { isActive: false });
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'Direct findByIdAndUpdate must increment tokenVersion');

      await Admin.findOneAndUpdate(
        { _id: createdAdminId },
        { $set: { passwordHash: newHash, tokenVersion: 0 } } // attempts to reset tokenVersion to 0!
      );
      tv += 1;
      const afterPwdResetAttempt = await Admin.findById(createdAdminId).select('tokenVersion passwordChangedAt').lean();
      assert.equal(afterPwdResetAttempt!.tokenVersion, tv, 'Direct findOneAndUpdate must increment tokenVersion even if caller sets tokenVersion: 0');
      assert.ok(afterPwdResetAttempt!.passwordChangedAt, 'passwordChangedAt must be updated on passwordHash update');

      await Admin.updateOne({ _id: createdAdminId }, { role: 'admin' });
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'Direct updateOne must increment tokenVersion');

      await Admin.updateMany({ _id: createdAdminId }, { $set: { isActive: true } });
      tv += 1;
      assert.equal((await Admin.findById(createdAdminId).select('tokenVersion').lean())!.tokenVersion, tv, 'Direct updateMany must increment tokenVersion');

      // Unsupported patterns must be rejected
      await assert.rejects(
        () => Admin.replaceOne({ _id: createdAdminId }, { name: 'X', email: testAdminEmail, passwordHash: newHash, role: 'admin', isActive: true }),
        /disallowed/i
      );
      await assert.rejects(
        () =>
          Admin.updateOne(
            { _id: createdAdminId },
            [{ $set: { isActive: false } }],
            { updatePipeline: true }
          ),
        /disallowed/i
      );
      await assert.rejects(
        () => Admin.updateOne({ _id: createdAdminId }, { $unset: { tokenVersion: 1 } }),
        /forbidden/i
      );
    }

    // 5B. Client IP & proxy parsing (spoofed, missing, malformed, IPv6-mapped, Vercel)
    {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
      delete process.env.VERCEL;
      delete process.env.VERCEL_ENV;

      assert.equal(getClientIp({ headers: new Headers() }), '127.0.0.1');
      assert.equal(
        getClientIp({ headers: new Headers({ 'x-forwarded-for': '10.0.0.1, 203.0.113.55' }) }),
        '203.0.113.55',
        'Must select rightmost valid IP to prevent leftmost spoofing'
      );
      assert.equal(
        getClientIp({ headers: new Headers({ 'x-forwarded-for': 'spoofed-garbage, 198.51.100.7' }) }),
        '198.51.100.7'
      );
      assert.equal(
        getClientIp({ headers: new Headers({ 'x-forwarded-for': 'not-an-ip, 999.999.999.999' }) }),
        'unknown',
        'Malformed IP headers must map to safe fallback rather than raw string'
      );
      assert.equal(
        getClientIp({ headers: new Headers({ 'x-real-ip': '::ffff:198.51.100.10' }) }),
        '198.51.100.10'
      );

      process.env.VERCEL = '1';
      assert.equal(
        getClientIp({
          headers: new Headers({
            'x-forwarded-for': '1.2.3.4',
            'x-real-ip': '5.6.7.8',
            'x-vercel-forwarded-for': '198.51.100.42',
          }),
        }),
        '198.51.100.42',
        'On Vercel, x-vercel-forwarded-for must take precedence'
      );
      delete process.env.VERCEL;
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      assert.equal(getClientIp({ headers: new Headers() }), 'unknown');
      (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    }

    // 5C. Logout security (revokes previously copied JWT, works on invalid session, survives DB failure)
    {
      await loginPost(
        makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
          email: testAdminEmail,
          password: testPasswordUpdated,
        })
      );
      const copiedJwt = activeCookies.get(SESSION_COOKIE_NAME) || '';
      assert.ok(copiedJwt.length > 20);

      const logoutRes = await logoutPost(makeAdminRequest('http://localhost:3000/api/admin/logout', 'POST'));
      assert.equal(logoutRes.status, 200);
      assert.equal(activeCookies.get(SESSION_COOKIE_NAME), undefined, 'Logout must clear session cookie');

      // Replaying copied JWT after logout must now fail with 401!
      setTestSessionCookie(copiedJwt);
      assert.equal((await statsGet()).status, 401, 'Copied JWT must be rejected after logout tokenVersion bump');

      // Logout with already-invalid/missing session still clears cookie & returns 200
      setTestSessionCookie(null);
      assert.equal((await logoutPost(makeAdminRequest('http://localhost:3000/api/admin/logout', 'POST'))).status, 200);

      // Logout during DB failure still clears cookie & returns 200
      const freshLoginForLogoutDbFail = await loginPost(
        makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
          email: testAdminEmail,
          password: testPasswordUpdated,
        })
      );
      assert.equal(freshLoginForLogoutDbFail.status, 200);
      const origUriLogout = process.env.MONGODB_URI;
      process.env.MONGODB_URI = '';
      await mongoose.disconnect().catch(() => {});
      const dbFailLogoutRes = await logoutPost(makeAdminRequest('http://localhost:3000/api/admin/logout', 'POST'));
      assert.equal(dbFailLogoutRes.status, 200, 'Logout must succeed and clear cookie even if DB fails');
      assert.equal(activeCookies.get(SESSION_COOKIE_NAME), undefined);
      process.env.MONGODB_URI = origUriLogout;
      await connectToDatabase();
    }

    // 5D. Current-user API (/api/admin/me) distinguishes invalid sessions (401 + clear) vs DB failure (503 + keep cookie) vs invalid role (403)
    {
      await loginPost(
        makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
          email: testAdminEmail,
          password: testPasswordUpdated,
        })
      );
      const validCookie = activeCookies.get(SESSION_COOKIE_NAME) || '';
      assert.ok(validCookie);

      // DB failure -> 503 AND preserve potentially valid cookie
      const origUriMe = process.env.MONGODB_URI;
      process.env.MONGODB_URI = '';
      await mongoose.disconnect().catch(() => {});
      const meDbFailRes = await meGet();
      assert.equal(meDbFailRes.status, 503, '/api/admin/me must return 503 on DB connectivity failure');
      assert.equal(meDbFailRes.headers.get('set-cookie'), null, 'Must NOT send Set-Cookie deletion on transient 503 DB failure');
      assert.equal(activeCookies.get(SESSION_COOKIE_NAME), validCookie, 'Must NOT delete cookie on transient 503 DB failure');
      const meDbFailJson = await meDbFailRes.json();
      assert.equal(JSON.stringify(meDbFailJson).includes('MONGODB_URI'), false);
      process.env.MONGODB_URI = origUriMe;
      await connectToDatabase();

      // Invalid JWT -> 401 AND clear cookie via Set-Cookie header
      setTestSessionCookie('invalid.jwt.token');
      const meBadRes = await meGet();
      assert.equal(meBadRes.status, 401);
      const meBadSetCookie = meBadRes.headers.get('set-cookie') || '';
      assert.match(meBadSetCookie, /sofisam_admin_session=;/, 'Invalid session 401 must clear session cookie');

      // Invalid role in DB -> 403
      const origFindByIdMe = Admin.findById.bind(Admin);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Admin as any).findById = () => ({
        select: () => ({
          lean: async () => ({
            _id: new mongoose.Types.ObjectId(createdAdminId!),
            email: testAdminEmail,
            name: 'Test',
            role: 'invalid_role',
            isActive: true,
            tokenVersion: 0,
          }),
        }),
      });
      setTestSessionCookie(validCookie);
      assert.equal((await meGet()).status, 403);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Admin as any).findById = origFindByIdMe;
    }

    // 5E. Login timing protection (dummy bcrypt.compare executes on unknown email, identical error message)
    {
      let compareCalls = 0;
      const origCompare = bcrypt.compare;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (bcrypt as any).compare = async (pw: string, hash: string) => {
        compareCalls += 1;
        return origCompare(pw, hash);
      };
      try {
        const unknownRes = await loginPost(
          makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
            email: `unknown-timing-${runId}@example.invalid`,
            password: 'SomePassword123!',
          })
        );
        const wrongPwRes = await loginPost(
          makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
            email: testAdminEmail,
            password: 'WrongPassword123!',
          })
        );
        assert.equal(compareCalls, 2, 'bcrypt.compare must execute for both unknown email and wrong password');
        assert.equal(unknownRes.status, 401);
        assert.equal(wrongPwRes.status, 401);
        assert.deepEqual(await unknownRes.json(), await wrongPwRes.json());
      } finally {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (bcrypt as any).compare = origCompare;
      }
    }

    // 5F. Public API rate-limit ordering (cold start), honeypot, validation, aliases, and DB failure
    {
      const pubIp = '198.51.100.92';
      const pubCntKey = getRateLimitKey('publicContact', pubIp);
      await clearRateLimit(pubCntKey);
      for (let i = 0; i < 5; i++) {
        await recordFailedAttempt(pubCntKey);
      }

      // Disconnect to simulate cold start, then invoke publicContactPost -> must return 429 from MongoDB
      await mongoose.disconnect().catch(() => {});
      const pubLockedRes = await publicContactPost(
        new NextRequest('http://localhost:3000/api/public/enquiries/contact', {
          method: 'POST',
          headers: {
            origin: 'https://sofisam-seven.vercel.app',
            'content-type': 'application/json',
            'x-forwarded-for': pubIp,
          },
          body: JSON.stringify({ name: 'Test User', email: 'test@example.com', message: 'Hello world message 1234' }),
        })
      );
      assert.equal(pubLockedRes.status, 429, 'Cold-start public contact route must check MongoDB rate limit');
      assert.equal(pubLockedRes.headers.get('access-control-allow-origin'), 'https://sofisam-seven.vercel.app');
      await clearRateLimit(pubCntKey);

      // Honeypot checks across contact, private, newsletter (and aliases) -> 200 without DB insert
      const hpHeaders = {
        origin: 'https://sofisam-seven.vercel.app',
        'content-type': 'application/json',
        'x-forwarded-for': pubIp,
      };
      const hpBody = JSON.stringify({ _hp: 'spam-bot', email: 'bot@example.invalid', message: 'ignored' });
      assert.equal((await contactAliasPost(new NextRequest('http://localhost:3000/api/contact', { method: 'POST', headers: hpHeaders, body: hpBody }))).status, 200);
      assert.equal((await publicPrivatePost(new NextRequest('http://localhost:3000/api/public/enquiries/private', { method: 'POST', headers: hpHeaders, body: hpBody }))).status, 200);
      assert.equal((await enquiriesAliasPost(new NextRequest('http://localhost:3000/api/enquiries', { method: 'POST', headers: hpHeaders, body: hpBody }))).status, 200);
      assert.equal((await publicNewsletterPost(new NextRequest('http://localhost:3000/api/public/newsletter', { method: 'POST', headers: hpHeaders, body: hpBody }))).status, 200);
      assert.equal((await newsletterAliasPost(new NextRequest('http://localhost:3000/api/newsletter', { method: 'POST', headers: hpHeaders, body: hpBody }))).status, 200);

      // Validation failure (400)
      const invalidPubRes = await publicNewsletterPost(
        new NextRequest('http://localhost:3000/api/public/newsletter', {
          method: 'POST',
          headers: hpHeaders,
          body: JSON.stringify({ email: 'not-an-email' }),
        })
      );
      assert.equal(invalidPubRes.status, 400);
      await clearRateLimit(getRateLimitKey('publicNewsletter', pubIp));

      // Public route DB failure -> 503 with CORS and sanitized message
      const origUriPub = process.env.MONGODB_URI;
      process.env.MONGODB_URI = '';
      await mongoose.disconnect().catch(() => {});
      const dbFailPubRes = await publicContactPost(
        new NextRequest('http://localhost:3000/api/public/enquiries/contact', {
          method: 'POST',
          headers: hpHeaders,
          body: JSON.stringify({ name: 'Test User', email: 'test@example.com', message: 'Hello world message 1234' }),
        })
      );
      assert.equal(dbFailPubRes.status, 503);
      assert.equal(dbFailPubRes.headers.get('access-control-allow-origin'), 'https://sofisam-seven.vercel.app');
      process.env.MONGODB_URI = origUriPub;
      await connectToDatabase();
    }

    // 5G. Database health endpoint sanitization
    {
      const okHealth = await healthDbGet();
      assert.equal(okHealth.status, 200);
      const okJson = await okHealth.json();
      assert.equal(okJson.database, 'connected');
      assert.equal(okJson.databaseName, undefined, 'Must not expose internal DB name');

      const origUriHealth = process.env.MONGODB_URI;
      process.env.MONGODB_URI = '';
      await mongoose.disconnect().catch(() => {});
      const failHealth = await healthDbGet();
      assert.equal(failHealth.status, 503);
      const failJson = await failHealth.json();
      assert.equal(failJson.database, 'disconnected');
      assert.equal(failJson.diagnostic, undefined, 'Must not expose diagnostic details');
      assert.equal(failJson.category, undefined, 'Must not expose error category details');
      process.env.MONGODB_URI = origUriHealth;
      await connectToDatabase();
    }

    console.log('✓ Phase 2.1 security hardening tests passed');
    console.log('ALL PHASE 2.1 SECURITY HARDENING, AUTH, RBAC, SESSION & REGRESSION TESTS PASSED');
  } finally {
    process.env.MONGODB_URI = origMongoUri;
    await connectToDatabase().catch(() => {});

    // Clean up ONLY test-created records (never touch real Superadmin)
    if (createdAdminId) {
      await Admin.findByIdAndDelete(createdAdminId).catch(() => {});
    }
    await clearRateLimit(syntheticLoginKey).catch(() => {});
    await clearRateLimit(syntheticRegisterKey).catch(() => {});
    await clearRateLimit(getRateLimitKey('publicContact', '198.51.100.92')).catch(() => {});
    await clearRateLimit(getRateLimitKey('publicNewsletter', '198.51.100.92')).catch(() => {});

    (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
    if (origVercel !== undefined) process.env.VERCEL = origVercel;
    else delete process.env.VERCEL;
    if (origVercelEnv !== undefined) process.env.VERCEL_ENV = origVercelEnv;
    else delete process.env.VERCEL_ENV;
    if (origFlag !== undefined) process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT = origFlag;
    else delete process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT;

    await mongoose.disconnect().catch(() => {});
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Phase 2 test suite failed:', err);
    process.exit(1);
  });
