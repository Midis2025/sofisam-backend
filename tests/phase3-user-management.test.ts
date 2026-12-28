import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { NextRequest } from 'next/server';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

const activeCookies = new Map<string, string>();
const mockCookieStore = {
  get(name: string) {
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
    return activeCookies.has(name);
  },
  getAll() {
    return Array.from(activeCookies.entries()).map(([name, value]) => ({ name, value }));
  },
};

const require = createRequire(import.meta.url);
const cjsHeaders = require('next/headers');
cjsHeaders.cookies = async () => mockCookieStore;

const SESSION_COOKIE_NAME_CONST = 'sofisam_admin_session';

function setTestSessionCookie(token: string | null) {
  activeCookies.clear();
  if (token !== null) {
    activeCookies.set(SESSION_COOKIE_NAME_CONST, token);
  }
}

function makeAdminRequest(
  url: string,
  method = 'GET',
  body?: unknown,
  origin = 'http://localhost:3000'
): NextRequest {
  const headers: Record<string, string> = {
    host: 'localhost:3000',
    origin,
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

async function runPhase3Tests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    { default: AdminActivityLog },
    { SESSION_COOKIE_NAME, signSessionToken },
    { middleware, config: middlewareConfig },
    { POST: loginPost },
    { GET: meGet },
    { GET: statsGet },
    { POST: changePasswordPost },
    { GET: usersListGet, POST: usersCreatePost },
    { GET: userDetailGet, PATCH: userUpdatePatch },
    { PATCH: userStatusPatch },
    { POST: userResetPasswordPost },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/models/AdminActivityLog'),
    import('@/lib/auth'),
    import('@/middleware'),
    import('@/app/api/admin/login/route'),
    import('@/app/api/admin/me/route'),
    import('@/app/api/admin/dashboard/stats/route'),
    import('@/app/api/admin/change-password/route'),
    import('@/app/api/admin/users/route'),
    import('@/app/api/admin/users/[id]/route'),
    import('@/app/api/admin/users/[id]/status/route'),
    import('@/app/api/admin/users/[id]/reset-password/route'),
  ]);

  await connectToDatabase();

  const runId = crypto.randomBytes(4).toString('hex');
  const createdIds: string[] = [];

  const realSuperAdmin = await Admin.findOne({ role: 'super_admin' })
    .select('_id email name role isActive tokenVersion')
    .lean();
  assert.ok(realSuperAdmin, 'Existing super_admin required for Phase 3 tests');

  const superAdminToken = await signSessionToken({
    adminId: realSuperAdmin._id.toString(),
    email: realSuperAdmin.email,
    name: realSuperAdmin.name,
    role: 'super_admin',
    tokenVersion: typeof realSuperAdmin.tokenVersion === 'number' ? realSuperAdmin.tokenVersion : 0,
  });

  try {
    // -------------------------------------------------------------------------
    // 1. Unauthenticated (401) & CSRF (403) checks on all Phase 3 endpoints
    // -------------------------------------------------------------------------
    setTestSessionCookie(null);
    assert.equal((await usersListGet(makeAdminRequest('http://localhost:3000/api/admin/users'))).status, 401);
    assert.equal((await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {}))).status, 401);
    assert.equal(
      (await userDetailGet(makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000001'), {
        params: Promise.resolve({ id: '000000000000000000000001' }),
      })).status,
      401
    );
    assert.equal(
      (await userUpdatePatch(makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000001', 'PATCH', {}), {
        params: Promise.resolve({ id: '000000000000000000000001' }),
      })).status,
      401
    );
    assert.equal(
      (await userStatusPatch(makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000001/status', 'PATCH', {}), {
        params: Promise.resolve({ id: '000000000000000000000001' }),
      })).status,
      401
    );
    assert.equal(
      (await userResetPasswordPost(makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000001/reset-password', 'POST', {}), {
        params: Promise.resolve({ id: '000000000000000000000001' }),
      })).status,
      401
    );
    assert.equal((await changePasswordPost(makeAdminRequest('http://localhost:3000/api/admin/change-password', 'POST', {}))).status, 401);

    // Cross-origin CSRF rejections
    setTestSessionCookie(superAdminToken);
    assert.equal(
      (await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {}, 'https://evil.example'))).status,
      403
    );
    assert.equal(
      (await userStatusPatch(
        makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000001/status', 'PATCH', {}, 'https://evil.example'),
        { params: Promise.resolve({ id: '000000000000000000000001' }) }
      )).status,
      403
    );

    // -------------------------------------------------------------------------
    // 2. Admin Creation (POST /api/admin/users)
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);

    const admin1Email = `Phase3.Admin1.${runId}@Example.Invalid`;
    const admin2Email = `phase3.admin2.${runId}@example.invalid`;
    const initialPassword1 = 'TempInitPass123!';
    const initialPassword2 = 'TempSecondPass123!';

    // Weak password / invalid email / missing fields -> 400
    assert.equal(
      (await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'A',
        email: 'bad-email',
        initialPassword: 'weak',
      }))).status,
      400
    );
    assert.equal(
      (await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Valid Name',
        email: `weakpw.${runId}@example.invalid`,
        initialPassword: 'alllowercase1',
      }))).status,
      400
    );

    // Attempted role escalation / Superadmin creation -> 403
    const escalationRes = await usersCreatePost(
      makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Escalation User',
        email: `escalate.${runId}@example.invalid`,
        initialPassword: initialPassword1,
        role: 'super_admin',
      })
    );
    assert.equal(escalationRes.status, 403, 'Supplying role in create payload must be rejected with 403');

    // Attempted tokenVersion/passwordHash injection -> 400
    assert.equal(
      (await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Inject User',
        email: `inject.${runId}@example.invalid`,
        initialPassword: initialPassword1,
        tokenVersion: 99,
      }))).status,
      400
    );

    // Valid Admin 1 creation -> 201
    const create1Res = await usersCreatePost(
      makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Alpha Test Admin',
        email: admin1Email,
        initialPassword: initialPassword1,
      })
    );
    assert.equal(create1Res.status, 201);
    const create1Json = await create1Res.json();
    assert.equal(create1Json.data.role, 'admin');
    assert.equal(create1Json.data.email, admin1Email.toLowerCase());
    assert.equal(create1Json.data.isActive, true);
    assert.equal(create1Json.data.mustChangePassword, true);
    assert.equal(create1Json.data.createdBy, realSuperAdmin._id.toString());
    assert.equal((create1Json.data as Record<string, unknown>).passwordHash, undefined);
    assert.equal((create1Json.data as Record<string, unknown>).tokenVersion, undefined);
    const admin1Id = create1Json.data._id as string;
    createdIds.push(admin1Id);

    // Verify stored hash is valid bcrypt and not plaintext
    const storedAdmin1 = await Admin.findById(admin1Id).lean();
    assert.ok(storedAdmin1);
    assert.notEqual(storedAdmin1.passwordHash, initialPassword1);
    assert.ok(await bcrypt.compare(initialPassword1, storedAdmin1.passwordHash));

    // Duplicate email -> 409
    const dupRes = await usersCreatePost(
      makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Duplicate Admin',
        email: admin1Email.toUpperCase(),
        initialPassword: initialPassword1,
      })
    );
    assert.equal(dupRes.status, 409);

    // Create Admin 2 for pagination/search testing
    const create2Res = await usersCreatePost(
      makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {
        name: 'Beta Search Admin',
        email: admin2Email,
        initialPassword: initialPassword2,
      })
    );
    assert.equal(create2Res.status, 201);
    const admin2Id = (await create2Res.json()).data._id as string;
    createdIds.push(admin2Id);

    // -------------------------------------------------------------------------
    // 3. Listing, Search, Filter, Pagination & Viewing
    // -------------------------------------------------------------------------
    const listAllRes = await usersListGet(
      makeAdminRequest(`http://localhost:3000/api/admin/users?search=${encodeURIComponent(runId)}&page=1&limit=1`)
    );
    assert.equal(listAllRes.status, 200);
    const listAllJson = await listAllRes.json();
    assert.equal(listAllJson.data.length, 1);
    assert.equal(listAllJson.pagination.total, 2);
    assert.equal(listAllJson.pagination.totalPages, 2);
    assert.ok(listAllJson.metrics.totalAdmins >= 2);
    for (const u of listAllJson.data) {
      assert.equal(u.passwordHash, undefined);
      assert.equal(u.tokenVersion, undefined);
      assert.notEqual(u.role, 'super_admin');
    }

    // Search by name
    const searchNameRes = await usersListGet(
      makeAdminRequest(`http://localhost:3000/api/admin/users?search=${encodeURIComponent('Beta Search Admin')}`)
    );
    assert.equal((await searchNameRes.json()).data.some((u: { _id: string }) => u._id === admin2Id), true);

    // View individual admin
    const detailRes = await userDetailGet(
      makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}`),
      { params: Promise.resolve({ id: admin1Id }) }
    );
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.data._id, admin1Id);
    assert.equal(detailJson.data.passwordHash, undefined);
    assert.ok(detailJson.activity.some((a: { action: string }) => a.action === 'ADMIN_CREATED'));

    // Invalid ID -> 400, Nonexistent ID -> 404
    assert.equal(
      (await userDetailGet(makeAdminRequest('http://localhost:3000/api/admin/users/bad-id'), {
        params: Promise.resolve({ id: 'bad-id' }),
      })).status,
      400
    );
    assert.equal(
      (await userDetailGet(makeAdminRequest('http://localhost:3000/api/admin/users/000000000000000000000099'), {
        params: Promise.resolve({ id: '000000000000000000000099' }),
      })).status,
      404
    );

    // -------------------------------------------------------------------------
    // 4. Mandatory Initial Password Change & Admin RBAC Restrictions
    // -------------------------------------------------------------------------
    setTestSessionCookie(null);
    const tempLoginRes = await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: admin1Email,
        password: initialPassword1,
      })
    );
    assert.equal(tempLoginRes.status, 200);
    const tempLoginJson = await tempLoginRes.json();
    assert.equal(tempLoginJson.admin.mustChangePassword, true);
    const tempJwt = activeCookies.get(SESSION_COOKIE_NAME) || '';

    // While mustChangePassword is true: CRM APIs blocked (403), /api/admin/me allowed (200)
    setTestSessionCookie(tempJwt);
    assert.equal((await statsGet()).status, 403);
    assert.equal((await meGet()).status, 200);

    // Incorrect current password -> 400
    const badCurrentPwRes = await changePasswordPost(
      makeAdminRequest('http://localhost:3000/api/admin/change-password', 'POST', {
        currentPassword: 'WrongCurrentPassword1!',
        newPassword: 'RotatedStrongPass123!',
        confirmPassword: 'RotatedStrongPass123!',
      })
    );
    assert.equal(badCurrentPwRes.status, 400);

    // Invalid new password -> 400
    assert.equal(
      (await changePasswordPost(
        makeAdminRequest('http://localhost:3000/api/admin/change-password', 'POST', {
          currentPassword: initialPassword1,
          newPassword: 'weak',
          confirmPassword: 'weak',
        })
      )).status,
      400
    );

    // Valid self-service password change -> 200, old tempJwt invalidated, fresh cookie works on CRM
    const rotatedPassword1 = 'RotatedStrongPass123!';
    const changeOkRes = await changePasswordPost(
      makeAdminRequest('http://localhost:3000/api/admin/change-password', 'POST', {
        currentPassword: initialPassword1,
        newPassword: rotatedPassword1,
        confirmPassword: rotatedPassword1,
      })
    );
    assert.equal(changeOkRes.status, 200);
    const freshAdminJwt = activeCookies.get(SESSION_COOKIE_NAME) || '';
    assert.notEqual(freshAdminJwt, tempJwt);

    // Old tempJwt rejected
    setTestSessionCookie(tempJwt);
    assert.equal((await meGet()).status, 401);

    // Fresh admin JWT now permitted on CRM, still blocked (403) on ALL user-management endpoints!
    setTestSessionCookie(freshAdminJwt);
    assert.equal((await statsGet()).status, 200);
    assert.equal((await usersListGet(makeAdminRequest('http://localhost:3000/api/admin/users'))).status, 403);
    assert.equal((await usersCreatePost(makeAdminRequest('http://localhost:3000/api/admin/users', 'POST', {}))).status, 403);
    assert.equal(
      (await userDetailGet(makeAdminRequest(`http://localhost:3000/api/admin/users/${admin2Id}`), {
        params: Promise.resolve({ id: admin2Id }),
      })).status,
      403
    );
    assert.equal(
      (await userUpdatePatch(makeAdminRequest(`http://localhost:3000/api/admin/users/${admin2Id}`, 'PATCH', { name: 'Hacked' }), {
        params: Promise.resolve({ id: admin2Id }),
      })).status,
      403
    );
    assert.equal(
      (await userStatusPatch(makeAdminRequest(`http://localhost:3000/api/admin/users/${admin2Id}/status`, 'PATCH', { isActive: false }), {
        params: Promise.resolve({ id: admin2Id }),
      })).status,
      403
    );
    assert.equal(
      (await userResetPasswordPost(makeAdminRequest(`http://localhost:3000/api/admin/users/${admin2Id}/reset-password`, 'POST', { newPassword: 'AnotherStrong1!' }), {
        params: Promise.resolve({ id: admin2Id }),
      })).status,
      403
    );

    // -------------------------------------------------------------------------
    // 5. Editing Admin Profile (PATCH /api/admin/users/[id])
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);

    // Block modifying Superadmin -> 403
    assert.equal(
      (await userUpdatePatch(
        makeAdminRequest(`http://localhost:3000/api/admin/users/${realSuperAdmin._id.toString()}`, 'PATCH', { name: 'No' }),
        { params: Promise.resolve({ id: realSuperAdmin._id.toString() }) }
      )).status,
      403
    );

    // Block role manipulation -> 403
    assert.equal(
      (await userUpdatePatch(
        makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}`, 'PATCH', { role: 'super_admin' }),
        { params: Promise.resolve({ id: admin1Id }) }
      )).status,
      403
    );

    // Duplicate email on edit -> 409
    assert.equal(
      (await userUpdatePatch(
        makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}`, 'PATCH', { email: admin2Email }),
        { params: Promise.resolve({ id: admin1Id }) }
      )).status,
      409
    );

    // Valid name + email edit -> 200 & invalidates Admin 1's old session
    const updatedAdmin1Email = `phase3.updated.${runId}@example.invalid`;
    const patchOkRes = await userUpdatePatch(
      makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}`, 'PATCH', {
        name: 'Alpha Updated Admin',
        email: updatedAdmin1Email,
      }),
      { params: Promise.resolve({ id: admin1Id }) }
    );
    assert.equal(patchOkRes.status, 200);
    assert.equal((await patchOkRes.json()).data.name, 'Alpha Updated Admin');

    setTestSessionCookie(freshAdminJwt);
    assert.equal((await meGet()).status, 401, 'Email update must invalidate active sessions');

    // Re-login with updated email
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: updatedAdmin1Email,
        password: rotatedPassword1,
      })
    );
    const postEmailUpdateJwt = activeCookies.get(SESSION_COOKIE_NAME) || '';

    // -------------------------------------------------------------------------
    // 6. Activate & Deactivate Admin (PATCH /api/admin/users/[id]/status)
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);

    // Block deactivating Superadmin -> 403
    assert.equal(
      (await userStatusPatch(
        makeAdminRequest(`http://localhost:3000/api/admin/users/${realSuperAdmin._id.toString()}/status`, 'PATCH', { isActive: false }),
        { params: Promise.resolve({ id: realSuperAdmin._id.toString() }) }
      )).status,
      403
    );

    // Deactivate Admin 1 -> invalidates active session immediately
    const deactRes = await userStatusPatch(
      makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}/status`, 'PATCH', { isActive: false }),
      { params: Promise.resolve({ id: admin1Id }) }
    );
    assert.equal(deactRes.status, 200);
    assert.equal((await deactRes.json()).data.isActive, false);

    setTestSessionCookie(postEmailUpdateJwt);
    assert.equal((await statsGet()).status, 401);

    // Status filter 'inactive' returns Admin 1
    setTestSessionCookie(superAdminToken);
    const inactiveListRes = await usersListGet(
      makeAdminRequest(`http://localhost:3000/api/admin/users?status=inactive&search=${encodeURIComponent(runId)}`)
    );
    assert.equal((await inactiveListRes.json()).data.some((u: { _id: string }) => u._id === admin1Id), true);

    // Reactivate Admin 1 -> pre-deactivation JWT STILL rejected
    const reactRes = await userStatusPatch(
      makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}/status`, 'PATCH', { isActive: true }),
      { params: Promise.resolve({ id: admin1Id }) }
    );
    assert.equal(reactRes.status, 200);
    setTestSessionCookie(postEmailUpdateJwt);
    assert.equal((await statsGet()).status, 401, 'Pre-deactivation JWT must stay invalid after reactivation');

    // Fresh login works
    await loginPost(
      makeAdminRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: updatedAdmin1Email,
        password: rotatedPassword1,
      })
    );
    const preResetJwt = activeCookies.get(SESSION_COOKIE_NAME) || '';

    // -------------------------------------------------------------------------
    // 7. Superadmin Password Reset (POST /api/admin/users/[id]/reset-password)
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);

    // Superadmin reset blocked -> 403
    assert.equal(
      (await userResetPasswordPost(
        makeAdminRequest(`http://localhost:3000/api/admin/users/${realSuperAdmin._id.toString()}/reset-password`, 'POST', {
          newPassword: 'ResetPassword123!',
        }),
        { params: Promise.resolve({ id: realSuperAdmin._id.toString() }) }
      )).status,
      403
    );

    const adminResetPw = 'AdminResetTemp789!';
    const resetRes = await userResetPasswordPost(
      makeAdminRequest(`http://localhost:3000/api/admin/users/${admin1Id}/reset-password`, 'POST', {
        newPassword: adminResetPw,
        requirePasswordChange: true,
      }),
      { params: Promise.resolve({ id: admin1Id }) }
    );
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(JSON.stringify(resetJson).includes(adminResetPw), false);

    // Old session invalidated immediately
    setTestSessionCookie(preResetJwt);
    assert.equal((await meGet()).status, 401);

    // -------------------------------------------------------------------------
    // 8. Activity Log Verification (All 6 Actions Recorded, Zero Secrets)
    // -------------------------------------------------------------------------
    const logs = await AdminActivityLog.find({ targetId: admin1Id }).lean();
    const actions = new Set(logs.map((l) => l.action));
    for (const expected of [
      'ADMIN_CREATED',
      'ADMIN_UPDATED',
      'ADMIN_DEACTIVATED',
      'ADMIN_REACTIVATED',
      'ADMIN_PASSWORD_RESET',
      'ADMIN_PASSWORD_CHANGED',
    ] as const) {
      assert.ok(actions.has(expected), `Activity log must include ${expected}`);
    }
    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(initialPassword1), false);
    assert.equal(serializedLogs.includes(rotatedPassword1), false);
    assert.equal(serializedLogs.includes(adminResetPw), false);
    assert.equal(serializedLogs.includes('passwordHash'), false);

    // -------------------------------------------------------------------------
    // 9. Middleware & Frontend Visibility Checks
    // -------------------------------------------------------------------------
    assert.ok(middlewareConfig.matcher.includes('/users/:path*'));
    assert.ok(middlewareConfig.matcher.includes('/change-password'));
    const unauthUsersRes = await middleware(new NextRequest('http://localhost:3000/users'));
    assert.equal(unauthUsersRes.status, 307);
    assert.equal(
      unauthUsersRes.headers.get('location'),
      'http://localhost:3000/login?redirect=%2Fusers'
    );

    const sidebarSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/Sidebar.tsx'), 'utf8');
    assert.match(sidebarSource, /href:\s*'\/users'/);
    assert.match(sidebarSource, /requiredRole:\s*'super_admin'/);

    const usersPageSource = fs.readFileSync(path.resolve(process.cwd(), 'src/app/(dashboard)/users/page.tsx'), 'utf8');
    assert.match(usersPageSource, /requiredRole="super_admin"/);

    console.log('ALL PHASE 3 USER MANAGEMENT, PASSWORD WORKFLOW, ACTIVITY LOG & RBAC TESTS PASSED');
  } finally {
    if (createdIds.length > 0) {
      await AdminActivityLog.deleteMany({ targetId: { $in: createdIds } }).catch(() => {});
      await Admin.deleteMany({ _id: { $in: createdIds } }).catch(() => {});
    }
    await mongoose.disconnect().catch(() => {});
  }
}

runPhase3Tests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Phase 3 test suite failed:', err);
    process.exit(1);
  });
