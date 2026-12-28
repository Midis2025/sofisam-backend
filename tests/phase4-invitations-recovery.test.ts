import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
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

function makeRequest(
  url: string,
  method = 'GET',
  body?: unknown,
  origin = 'http://localhost:3000',
  extraHeaders: Record<string, string> = {}
): NextRequest {
  const headers: Record<string, string> = {
    host: 'localhost:3000',
    origin,
    ...extraHeaders,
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

function extractTokenFromEmailText(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  assert.ok(match && match[1], `Expected token query parameter in email content, got: ${text.slice(0, 200)}`);
  return decodeURIComponent(match[1]);
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

interface CapturedEmail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

async function runPhase4Tests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    { default: AdminInvitation },
    { default: AdminPasswordReset },
    { default: AdminActivityLog },
    { default: EmailLog },
    { hashToken, generateSecureToken },
    { getRateLimitKey, clearRateLimit },
    { signSessionToken },
    { GET: invitationsGet, POST: invitationsPost },
    { POST: invitationResendPost },
    { POST: invitationRevokePost },
    { GET: acceptInvitationGet, POST: acceptInvitationPost },
    { POST: forgotPasswordPost },
    { GET: resetPasswordGet, POST: resetPasswordPost },
    { POST: loginPost },
    { GET: meGet },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/models/AdminInvitation'),
    import('@/models/AdminPasswordReset'),
    import('@/models/AdminActivityLog'),
    import('@/models/EmailLog'),
    import('@/lib/tokens'),
    import('@/lib/rateLimit'),
    import('@/lib/auth'),
    import('@/app/api/admin/users/invitations/route'),
    import('@/app/api/admin/users/invitations/[id]/resend/route'),
    import('@/app/api/admin/users/invitations/[id]/revoke/route'),
    import('@/app/api/admin/accept-invitation/route'),
    import('@/app/api/admin/forgot-password/route'),
    import('@/app/api/admin/reset-password/route'),
    import('@/app/api/admin/login/route'),
    import('@/app/api/admin/me/route'),
  ]);

  await connectToDatabase();

  // Stub Resend Emails.prototype.send so EmailLog still executes without hitting live Resend API
  const { Resend } = require('resend');
  const sampleResend = new Resend('re_test_stub');
  const EmailsProto = Object.getPrototypeOf(sampleResend.emails);
  const originalSend = EmailsProto.send;
  const capturedEmails: CapturedEmail[] = [];
  EmailsProto.send = async function mockedResendSend(payload: CapturedEmail) {
    capturedEmails.push(payload);
    return {
      data: { id: `re_phase4_mock_${crypto.randomBytes(6).toString('hex')}` },
      error: null,
    };
  };

  const uniqueSuffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const invitedEmail = `phase4.invited.${uniqueSuffix}@example.invalid`;
  const invited2Email = `phase4.invited2.${uniqueSuffix}@example.invalid`;
  const expiredInviteEmail = `phase4.expired.${uniqueSuffix}@example.invalid`;
  const revokedInviteEmail = `phase4.revoked.${uniqueSuffix}@example.invalid`;
  const raceInviteEmail = `phase4.race.${uniqueSuffix}@example.invalid`;
  const regularAdminEmail = `phase4.existing.admin.${uniqueSuffix}@example.invalid`;
  const inactiveAdminEmail = `phase4.inactive.admin.${uniqueSuffix}@example.invalid`;
  const unknownEmail = `phase4.nonexistent.${uniqueSuffix}@example.invalid`;

  const createdAdminIds: string[] = [];
  const createdInvitationIds: string[] = [];
  const trackedEmails = [
    invitedEmail,
    invited2Email,
    expiredInviteEmail,
    revokedInviteEmail,
    raceInviteEmail,
    regularAdminEmail,
    inactiveAdminEmail,
  ];
  const testIpsToClear = [
    '198.51.100.41',
    '198.51.100.42',
    '198.51.100.43',
    '198.51.100.44',
    '198.51.100.45',
    '198.51.100.46',
    '198.51.100.47',
  ];

  const realSuperAdmin = await Admin.findOne({ role: 'super_admin' })
    .select('_id email name role isActive tokenVersion')
    .lean();
  assert.ok(realSuperAdmin, 'Existing super_admin required for Phase 4 tests');

  const superAdminToken = await signSessionToken({
    adminId: realSuperAdmin._id.toString(),
    email: realSuperAdmin.email,
    name: realSuperAdmin.name,
    role: 'super_admin',
    tokenVersion: typeof realSuperAdmin.tokenVersion === 'number' ? realSuperAdmin.tokenVersion : 0,
  });

  const existingAdminHash = await bcrypt.hash('ExistingAdmin#2026!', 12);
  const existingAdminDoc = await Admin.create({
    name: 'Phase4 Regular Admin',
    email: regularAdminEmail,
    passwordHash: existingAdminHash,
    role: 'admin',
    isActive: true,
    mustChangePassword: false,
    tokenVersion: 0,
  });
  createdAdminIds.push(existingAdminDoc._id.toString());

  const inactiveAdminDoc = await Admin.create({
    name: 'Phase4 Inactive Admin',
    email: inactiveAdminEmail,
    passwordHash: existingAdminHash,
    role: 'admin',
    isActive: false,
    mustChangePassword: false,
    tokenVersion: 0,
  });
  createdAdminIds.push(inactiveAdminDoc._id.toString());

  const regularAdminToken = await signSessionToken({
    adminId: existingAdminDoc._id.toString(),
    email: existingAdminDoc.email,
    name: existingAdminDoc.name,
    role: 'admin',
    tokenVersion: 0,
  });

  try {
    // -------------------------------------------------------------------------
    // 1. Token utilities (CSPRNG + SHA-256 hashing)
    // -------------------------------------------------------------------------
    const t1 = generateSecureToken();
    const t2 = generateSecureToken();
    assert.ok(t1.rawToken.length >= 32, 'Raw token must be high-entropy');
    assert.notEqual(t1.rawToken, t2.rawToken, 'Tokens must be unique');
    assert.notEqual(t1.rawToken, t1.tokenHash, 'Raw token must differ from hash');
    assert.equal(t1.tokenHash.length, 64, 'SHA-256 hex digest must be 64 chars');
    assert.equal(hashToken(t1.rawToken), t1.tokenHash);

    // -------------------------------------------------------------------------
    // 2. Authorization & CSRF on Invitation Management APIs
    // -------------------------------------------------------------------------
    setTestSessionCookie(null);
    assert.equal(
      (await invitationsGet(makeRequest('http://localhost:3000/api/admin/users/invitations'))).status,
      401
    );
    assert.equal(
      (
        await invitationsPost(
          makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
            email: invitedEmail,
          })
        )
      ).status,
      401
    );

    // Regular Admin rejected with 403
    setTestSessionCookie(regularAdminToken);
    assert.equal(
      (await invitationsGet(makeRequest('http://localhost:3000/api/admin/users/invitations'))).status,
      403
    );
    assert.equal(
      (
        await invitationsPost(
          makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
            email: invitedEmail,
          })
        )
      ).status,
      403
    );
    assert.equal(
      (
        await invitationResendPost(
          makeRequest(
            'http://localhost:3000/api/admin/users/invitations/000000000000000000000001/resend',
            'POST',
            {}
          ),
          { params: Promise.resolve({ id: '000000000000000000000001' }) }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await invitationRevokePost(
          makeRequest(
            'http://localhost:3000/api/admin/users/invitations/000000000000000000000001/revoke',
            'POST',
            {}
          ),
          { params: Promise.resolve({ id: '000000000000000000000001' }) }
        )
      ).status,
      403
    );

    // Cross-origin CSRF rejected with 403 even for Superadmin
    setTestSessionCookie(superAdminToken);
    assert.equal(
      (
        await invitationsPost(
          makeRequest(
            'http://localhost:3000/api/admin/users/invitations',
            'POST',
            { email: invitedEmail },
            'https://evil.attacker.example'
          )
        )
      ).status,
      403
    );
    assert.equal(
      (
        await acceptInvitationPost(
          makeRequest(
            'http://localhost:3000/api/admin/accept-invitation',
            'POST',
            { token: 'a'.repeat(32), name: 'X', password: 'Password#1234', confirmPassword: 'Password#1234' },
            'https://evil.attacker.example'
          )
        )
      ).status,
      403
    );
    assert.equal(
      (
        await forgotPasswordPost(
          makeRequest(
            'http://localhost:3000/api/admin/forgot-password',
            'POST',
            { email: regularAdminEmail },
            'https://evil.attacker.example'
          )
        )
      ).status,
      403
    );
    assert.equal(
      (
        await resetPasswordPost(
          makeRequest(
            'http://localhost:3000/api/admin/reset-password',
            'POST',
            { token: 'a'.repeat(32), password: 'Password#1234', confirmPassword: 'Password#1234' },
            'https://evil.attacker.example'
          )
        )
      ).status,
      403
    );

    // Superadmin cannot supply role: 'super_admin' or 'admin' via body
    const roleInjectionRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: invitedEmail,
        role: 'super_admin',
      })
    );
    assert.equal(roleInjectionRes.status, 403);

    // Superadmin cannot invite an already-existing Admin or Superadmin
    const dupAdminInviteRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: regularAdminEmail.toUpperCase(),
      })
    );
    assert.equal(dupAdminInviteRes.status, 409);

    const dupSuperInviteRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: realSuperAdmin.email,
      })
    );
    assert.equal(dupSuperInviteRes.status, 409);

    // -------------------------------------------------------------------------
    // 3. Superadmin Invitation Creation, Token Hashing & Duplicate Prevention
    // -------------------------------------------------------------------------
    const createInviteRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: `  ${invitedEmail.toUpperCase()}  `,
      })
    );
    assert.equal(createInviteRes.status, 201);
    const createInviteBody = await createInviteRes.json();
    assert.equal(createInviteBody.success, true);
    assert.equal(createInviteBody.data.email, invitedEmail);
    assert.equal(createInviteBody.data.role, 'admin');
    assert.equal(createInviteBody.data.status, 'pending');
    assert.equal(createInviteBody.data.tokenHash, undefined, 'tokenHash must never be exposed');
    assert.equal(createInviteBody.data.token, undefined, 'raw token must never be returned in API');

    const invitationId = createInviteBody.data._id as string;
    createdInvitationIds.push(invitationId);

    // Duplicate active pending invitation rejected (409)
    const dupPendingRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: invitedEmail,
      })
    );
    assert.equal(dupPendingRes.status, 409);

    // Verify captured invitation email & SHA-256 DB storage
    assert.equal(capturedEmails.length, 1);
    const firstInviteEmail = capturedEmails[0];
    assert.equal(firstInviteEmail.to, invitedEmail);
    assert.ok(firstInviteEmail.html.includes('Activate Administrator Account'));
    const rawInviteToken1 = extractTokenFromEmailText(firstInviteEmail.text);

    const dbInvite1 = await AdminInvitation.findById(invitationId).lean();
    assert.ok(dbInvite1);
    assert.equal(dbInvite1.tokenHash, hashToken(rawInviteToken1));
    assert.notEqual(dbInvite1.tokenHash, rawInviteToken1);
    assert.equal(dbInvite1.invitedBy.toString(), realSuperAdmin._id.toString());

    // List invitations never returns tokenHash
    const listRes = await invitationsGet(
      makeRequest('http://localhost:3000/api/admin/users/invitations?status=pending')
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.ok(Array.isArray(listBody.data));
    for (const item of listBody.data) {
      assert.equal(item.tokenHash, undefined);
    }

    // -------------------------------------------------------------------------
    // 4. Resend Cooldown (429) + Resend Invitation Invalidates Old Token
    // -------------------------------------------------------------------------
    const immediateResendRes = await invitationResendPost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${invitationId}/resend`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: invitationId }) }
    );
    assert.equal(immediateResendRes.status, 429);
    assert.equal(capturedEmails.length, 1);

    // Advance past 60s cooldown on isolated test record
    await AdminInvitation.updateOne(
      { _id: invitationId },
      { $set: { lastSentAt: new Date(Date.now() - 65 * 1000) } }
    );

    const resendRes = await invitationResendPost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${invitationId}/resend`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: invitationId }) }
    );
    assert.equal(resendRes.status, 200);
    const resendBody = await resendRes.json();
    assert.equal(resendBody.data.resendCount, 1);
    assert.equal(resendBody.data.tokenHash, undefined);

    assert.equal(capturedEmails.length, 2);
    const rawInviteToken2 = extractTokenFromEmailText(capturedEmails[1].text);
    assert.notEqual(rawInviteToken2, rawInviteToken1);

    // Old token must fail validation
    setTestSessionCookie(null);
    const oldTokenCheck = await acceptInvitationGet(
      makeRequest(
        `http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(rawInviteToken1)}`,
        'GET',
        undefined,
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.41' }
      )
    );
    assert.equal(oldTokenCheck.status, 400);

    // New token succeeds GET validation
    const newTokenCheck = await acceptInvitationGet(
      makeRequest(
        `http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(rawInviteToken2)}`,
        'GET',
        undefined,
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.41' }
      )
    );
    assert.equal(newTokenCheck.status, 200);
    const newTokenCheckBody = await newTokenCheck.json();
    assert.equal(newTokenCheckBody.valid, true);
    assert.equal(newTokenCheckBody.email, invitedEmail);

    // Role escalation attempt during accept-invitation must return 403
    const acceptRoleEscRes = await acceptInvitationPost(
      makeRequest(
        'http://localhost:3000/api/admin/accept-invitation',
        'POST',
        {
          token: rawInviteToken2,
          name: 'Malicious User',
          password: 'ValidPass#2026!',
          confirmPassword: 'ValidPass#2026!',
          role: 'super_admin',
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.41' }
      )
    );
    assert.equal(acceptRoleEscRes.status, 403);

    // -------------------------------------------------------------------------
    // 5. Invitation Acceptance, Bcrypt Hashing & Login Verification
    // -------------------------------------------------------------------------
    const chosenPassword = 'InvitedAdmin#2026!';
    const acceptRes = await acceptInvitationPost(
      makeRequest(
        'http://localhost:3000/api/admin/accept-invitation',
        'POST',
        {
          token: rawInviteToken2,
          name: 'Invited Test Admin',
          password: chosenPassword,
          confirmPassword: chosenPassword,
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.41' }
      )
    );
    assert.equal(acceptRes.status, 201);

    const activatedAdmin = await Admin.findOne({ email: invitedEmail }).lean();
    assert.ok(activatedAdmin, 'Activated admin must exist');
    createdAdminIds.push(activatedAdmin._id.toString());
    assert.equal(activatedAdmin.role, 'admin');
    assert.equal(activatedAdmin.isActive, true);
    assert.equal(activatedAdmin.mustChangePassword, false);
    assert.ok(activatedAdmin.passwordHash.startsWith('$2'), 'Must be bcrypt hash');
    assert.equal(await bcrypt.compare(chosenPassword, activatedAdmin.passwordHash), true);

    // Token reuse rejected (400)
    const reuseRes = await acceptInvitationPost(
      makeRequest(
        'http://localhost:3000/api/admin/accept-invitation',
        'POST',
        {
          token: rawInviteToken2,
          name: 'Replay Attempt',
          password: chosenPassword,
          confirmPassword: chosenPassword,
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.41' }
      )
    );
    assert.equal(reuseRes.status, 400);

    // Newly activated admin can sign in immediately via /api/admin/login
    const loginRes = await loginPost(
      makeRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: invitedEmail,
        password: chosenPassword,
      })
    );
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.success, true);
    assert.equal(loginBody.admin.role, 'admin');
    assert.equal(loginBody.admin.mustChangePassword, false);

    const activatedSessionToken = await signSessionToken({
      adminId: activatedAdmin._id.toString(),
      email: activatedAdmin.email,
      name: activatedAdmin.name,
      role: 'admin',
      tokenVersion: activatedAdmin.tokenVersion ?? 0,
    });

    // -------------------------------------------------------------------------
    // 6. Concurrent Invitation Acceptance Race Condition Protection
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);
    const raceInviteRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: raceInviteEmail,
      })
    );
    assert.equal(raceInviteRes.status, 201);
    const raceInviteId = (await raceInviteRes.json()).data._id as string;
    createdInvitationIds.push(raceInviteId);
    const raceRawToken = extractTokenFromEmailText(capturedEmails[capturedEmails.length - 1].text);

    setTestSessionCookie(null);
    const [raceResA, raceResB] = await Promise.all([
      acceptInvitationPost(
        makeRequest(
          'http://localhost:3000/api/admin/accept-invitation',
          'POST',
          {
            token: raceRawToken,
            name: 'Race Winner',
            password: 'RaceAdmin#2026!',
            confirmPassword: 'RaceAdmin#2026!',
          },
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.42' }
        )
      ),
      acceptInvitationPost(
        makeRequest(
          'http://localhost:3000/api/admin/accept-invitation',
          'POST',
          {
            token: raceRawToken,
            name: 'Race Loser',
            password: 'RaceAdmin#2026!',
            confirmPassword: 'RaceAdmin#2026!',
          },
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.43' }
        )
      ),
    ]);

    const raceStatuses = [raceResA.status, raceResB.status].sort();
    assert.deepEqual(
      raceStatuses,
      [201, 400],
      `Expected exactly one 201 and one 400 for concurrent activation, got ${raceStatuses.join(', ')}`
    );
    const raceCreatedAdmin = await Admin.findOne({ email: raceInviteEmail }).lean();
    assert.ok(raceCreatedAdmin);
    createdAdminIds.push(raceCreatedAdmin._id.toString());

    // -------------------------------------------------------------------------
    // 7. Revoked & Expired Invitations Rejected
    // -------------------------------------------------------------------------
    setTestSessionCookie(superAdminToken);
    const revokeCreateRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: revokedInviteEmail,
      })
    );
    assert.equal(revokeCreateRes.status, 201);
    const revokeInviteId = (await revokeCreateRes.json()).data._id as string;
    createdInvitationIds.push(revokeInviteId);
    const revokeRawToken = extractTokenFromEmailText(
      capturedEmails[capturedEmails.length - 1].text
    );

    const revokeRes = await invitationRevokePost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${revokeInviteId}/revoke`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: revokeInviteId }) }
    );
    assert.equal(revokeRes.status, 200);

    // Revoked token rejected cleanly
    setTestSessionCookie(null);
    assert.equal(
      (
        await acceptInvitationGet(
          makeRequest(
            `http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(
              revokeRawToken
            )}`,
            'GET',
            undefined,
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.44' }
          )
        )
      ).status,
      400
    );
    assert.equal(
      (
        await acceptInvitationPost(
          makeRequest(
            'http://localhost:3000/api/admin/accept-invitation',
            'POST',
            {
              token: revokeRawToken,
              name: 'Revoked Attempt',
              password: 'ValidPass#2026!',
              confirmPassword: 'ValidPass#2026!',
            },
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.44' }
          )
        )
      ).status,
      400
    );

    // Expired invitation rejected even before Mongo TTL deletes it
    const expiredGen = generateSecureToken();
    const expiredDoc = await AdminInvitation.create({
      email: expiredInviteEmail,
      tokenHash: expiredGen.tokenHash,
      role: 'admin',
      status: 'pending',
      invitedBy: realSuperAdmin._id,
      resendCount: 0,
      lastSentAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 60 * 1000),
    });
    createdInvitationIds.push(expiredDoc._id.toString());

    assert.equal(
      (
        await acceptInvitationGet(
          makeRequest(
            `http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(
              expiredGen.rawToken
            )}`,
            'GET',
            undefined,
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.44' }
          )
        )
      ).status,
      400
    );

    // -------------------------------------------------------------------------
    // 8. Forgot Password Response Consistency & Rate Limiting
    // -------------------------------------------------------------------------
    const fpExistingRes = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: invitedEmail },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.45' }
      )
    );
    const fpUnknownRes = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: unknownEmail },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.45' }
      )
    );
    const fpInactiveRes = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: inactiveAdminEmail },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.45' }
      )
    );

    assert.equal(fpExistingRes.status, 200);
    assert.equal(fpUnknownRes.status, 200);
    assert.equal(fpInactiveRes.status, 200);
    const fpExistingJson = await fpExistingRes.json();
    const fpUnknownJson = await fpUnknownRes.json();
    const fpInactiveJson = await fpInactiveRes.json();
    assert.deepEqual(fpExistingJson, fpUnknownJson);
    assert.deepEqual(fpExistingJson, fpInactiveJson);

    // Wait for async reset email delivery for invitedEmail (should NOT have sent for unknown or inactive)
    const sentResetEmail = await waitFor(async () =>
      capturedEmails.find((e) => e.to === invitedEmail && e.subject.includes('Reset'))
    );
    assert.ok(sentResetEmail, 'Reset email should be dispatched for active admin');
    const badRecipients = capturedEmails.filter(
      (e) => e.to === unknownEmail || e.to === inactiveAdminEmail
    );
    assert.equal(badRecipients.length, 0, 'Must never send reset emails to unknown or inactive emails');

    const rawResetToken = extractTokenFromEmailText(sentResetEmail.text);
    const resetRecord = await AdminPasswordReset.findOne({
      tokenHash: hashToken(rawResetToken),
    }).lean();
    assert.ok(resetRecord);
    assert.notEqual(resetRecord.tokenHash, rawResetToken);
    assert.equal(resetRecord.status, 'pending');

    // Rate limiting on forgot-password (requests 4, 5 succeed, 6th returns 429)
    for (let i = 0; i < 2; i++) {
      const r = await forgotPasswordPost(
        makeRequest(
          'http://localhost:3000/api/admin/forgot-password',
          'POST',
          { email: unknownEmail },
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.45' }
        )
      );
      assert.equal(r.status, 200);
    }
    const fpRateLimited = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: unknownEmail },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.45' }
      )
    );
    assert.equal(fpRateLimited.status, 429);

    // -------------------------------------------------------------------------
    // 9. Password Reset Expiry, Single-Use, Hashing & Session Invalidation
    // -------------------------------------------------------------------------
    // Pre-reset session currently valid
    setTestSessionCookie(activatedSessionToken);
    assert.equal((await meGet()).status, 200);
    setTestSessionCookie(null);

    // Expired reset token rejected (400)
    const expiredResetGen = generateSecureToken();
    await AdminPasswordReset.create({
      adminId: activatedAdmin._id,
      email: activatedAdmin.email,
      tokenHash: expiredResetGen.tokenHash,
      status: 'pending',
      expiresAt: new Date(Date.now() - 60 * 1000),
      requestedIp: '198.51.100.46',
    });
    assert.equal(
      (
        await resetPasswordGet(
          makeRequest(
            `http://localhost:3000/api/admin/reset-password?token=${encodeURIComponent(
              expiredResetGen.rawToken
            )}`,
            'GET',
            undefined,
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.46' }
          )
        )
      ).status,
      400
    );

    // Valid token GET check
    assert.equal(
      (
        await resetPasswordGet(
          makeRequest(
            `http://localhost:3000/api/admin/reset-password?token=${encodeURIComponent(
              rawResetToken
            )}`,
            'GET',
            undefined,
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.46' }
          )
        )
      ).status,
      200
    );

    // Complete password reset
    const newResetPassword = 'ResetNewPass#2026!';
    const resetCompleteRes = await resetPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/reset-password',
        'POST',
        {
          token: rawResetToken,
          password: newResetPassword,
          confirmPassword: newResetPassword,
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.46' }
      )
    );
    assert.equal(resetCompleteRes.status, 200);

    // Wait for password changed confirmation email
    const confirmEmail = await waitFor(async () =>
      capturedEmails.find((e) => e.to === invitedEmail && e.subject.includes('Password Was Changed'))
    );
    assert.ok(confirmEmail);

    // Verify DB password hash, passwordChangedAt, cleared mustChangePassword, incremented tokenVersion
    const postResetAdmin = await Admin.findById(activatedAdmin._id).lean();
    assert.ok(postResetAdmin);
    assert.equal(
      postResetAdmin.tokenVersion,
      (activatedAdmin.tokenVersion ?? 0) + 1,
      'tokenVersion must increment after password reset'
    );
    assert.ok(postResetAdmin.passwordChangedAt, 'passwordChangedAt must be recorded');
    assert.equal(postResetAdmin.mustChangePassword, false);
    assert.equal(await bcrypt.compare(newResetPassword, postResetAdmin.passwordHash), true);
    assert.equal(await bcrypt.compare(chosenPassword, postResetAdmin.passwordHash), false);

    // Old JWT invalidated immediately (401)
    setTestSessionCookie(activatedSessionToken);
    assert.equal((await meGet()).status, 401);
    setTestSessionCookie(null);

    // Token reuse rejected (400)
    assert.equal(
      (
        await resetPasswordPost(
          makeRequest(
            'http://localhost:3000/api/admin/reset-password',
            'POST',
            {
              token: rawResetToken,
              password: 'AnotherPass#2026!',
              confirmPassword: 'AnotherPass#2026!',
            },
            'http://localhost:3000',
            { 'x-real-ip': '198.51.100.46' }
          )
        )
      ).status,
      400
    );

    // New password works for login
    const reloginRes = await loginPost(
      makeRequest('http://localhost:3000/api/admin/login', 'POST', {
        email: invitedEmail,
        password: newResetPassword,
      })
    );
    assert.equal(reloginRes.status, 200);

    // -------------------------------------------------------------------------
    // 10. Rate Limiting on Invalid Accept-Invitation & Reset-Password Attempts
    // -------------------------------------------------------------------------
    for (let i = 0; i < 5; i++) {
      const r = await resetPasswordGet(
        makeRequest(
          'http://localhost:3000/api/admin/reset-password?token=invalid_token_value_123456',
          'GET',
          undefined,
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.47' }
        )
      );
      assert.equal(r.status, 400);
    }
    const resetRateLimited = await resetPasswordGet(
      makeRequest(
        'http://localhost:3000/api/admin/reset-password?token=invalid_token_value_123456',
        'GET',
        undefined,
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.47' }
      )
    );
    assert.equal(resetRateLimited.status, 429);

    for (let i = 0; i < 5; i++) {
      const r = await acceptInvitationGet(
        makeRequest(
          'http://localhost:3000/api/admin/accept-invitation?token=invalid_invite_token_123456',
          'GET',
          undefined,
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.47' }
        )
      );
      assert.equal(r.status, 400);
    }
    const inviteRateLimited = await acceptInvitationGet(
      makeRequest(
        'http://localhost:3000/api/admin/accept-invitation?token=invalid_invite_token_123456',
        'GET',
        undefined,
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.47' }
      )
    );
    assert.equal(inviteRateLimited.status, 429);

    // -------------------------------------------------------------------------
    // 11. Audit Logging & Zero Secret/Token Leakage Verification
    // -------------------------------------------------------------------------
    const expectedActions = [
      'ADMIN_INVITATION_CREATED',
      'ADMIN_INVITATION_RESENT',
      'ADMIN_INVITATION_REVOKED',
      'ADMIN_INVITATION_ACCEPTED',
      'ADMIN_PASSWORD_RESET_REQUESTED',
      'ADMIN_PASSWORD_RESET_COMPLETED',
    ] as const;

    const activityTargetIds = [
      ...createdInvitationIds,
      ...createdAdminIds,
    ].map((id) => new mongoose.Types.ObjectId(id));

    const logs = await AdminActivityLog.find({
      $or: [
        { targetId: { $in: activityTargetIds } },
        { actorId: { $in: createdAdminIds.map((id) => new mongoose.Types.ObjectId(id)) } },
      ],
    }).lean();

    const observedActions = new Set(logs.map((l) => l.action));
    for (const action of expectedActions) {
      assert.ok(observedActions.has(action), `Missing audit log action: ${action}`);
    }

    const serializedLogs = JSON.stringify(logs);
    const forbiddenSecrets = [
      rawInviteToken1,
      rawInviteToken2,
      rawResetToken,
      chosenPassword,
      newResetPassword,
      '$2b$',
      '$2a$',
    ];
    for (const secret of forbiddenSecrets) {
      assert.ok(!serializedLogs.includes(secret), 'Audit logs must never contain raw tokens, passwords, or hashes');
    }

    // Confirm EmailLog recorded the synthetic deliveries with Phase 4 emailTypes
    const emailLogs = await EmailLog.find({ recipient: { $in: trackedEmails } }).lean();
    assert.ok(emailLogs.length >= 6, 'Expected EmailLog records for invitations and password reset emails');
    const emailTypes = new Set(emailLogs.map((e) => e.emailType));
    assert.ok(emailTypes.has('admin_invitation'));
    assert.ok(emailTypes.has('admin_password_reset'));
    assert.ok(emailTypes.has('admin_password_changed'));

    console.log('ALL PHASE 4 INVITATION & PASSWORD RECOVERY SECURITY TESTS PASSED.');
  } finally {
    // Allow any lingering non-blocking email callbacks a brief beat, then restore Resend prototype
    await new Promise((r) => setTimeout(r, 150));
    EmailsProto.send = originalSend;
    setTestSessionCookie(null);

    // Clean up all synthetic records cleanly
    if (createdInvitationIds.length > 0) {
      const inviteObjIds = createdInvitationIds.map((id) => new mongoose.Types.ObjectId(id));
      await AdminInvitation.deleteMany({ _id: { $in: inviteObjIds } });
      await AdminActivityLog.deleteMany({ targetId: { $in: inviteObjIds } });
    }
    if (createdAdminIds.length > 0) {
      const adminObjIds = createdAdminIds.map((id) => new mongoose.Types.ObjectId(id));
      await AdminPasswordReset.deleteMany({ adminId: { $in: adminObjIds } });
      await AdminActivityLog.deleteMany({
        $or: [{ actorId: { $in: adminObjIds } }, { targetId: { $in: adminObjIds } }],
      });
      await Admin.deleteMany({ _id: { $in: adminObjIds } });
    }
    await AdminInvitation.deleteMany({ email: { $in: trackedEmails } });
    await EmailLog.deleteMany({ recipient: { $in: trackedEmails } });

    for (const ip of testIpsToClear) {
      await Promise.all([
        clearRateLimit(getRateLimitKey('publicAdminInvitation', ip)),
        clearRateLimit(getRateLimitKey('publicForgotPassword', ip)),
        clearRateLimit(getRateLimitKey('publicResetPassword', ip)),
      ]);
    }

    await mongoose.disconnect();
  }
}

runPhase4Tests().catch((err) => {
  console.error('PHASE 4 TEST FAILURE:', err);
  process.exit(1);
});
