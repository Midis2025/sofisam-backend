import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { readFileSync } from 'node:fs';
import { Webhook } from 'svix';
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

function extractToken(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  assert.ok(match && match[1], 'Expected token in email body');
  return decodeURIComponent(match[1]);
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

interface CapturedEmail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

async function runPhase41Tests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    { default: AdminInvitation },
    { default: AdminPasswordReset },
    { default: AdminActivityLog },
    { default: EmailLog },
    { default: EmailWebhookEvent },
    { generateSecureToken, sanitizeSensitiveUrl, sanitizeWebhookPayload },
    { getRateLimitKey, clearRateLimit },
    { signSessionToken },
    { getCorsHeaders, handleCorsPreflight },
    { dispatchAndLogEmail },
    { scheduleBackgroundTask },
    { middleware },
    { default: nextConfig },
    { POST: invitationsPost },
    { POST: invitationResendPost },
    { POST: invitationRevokePost },
    { POST: acceptInvitationPost },
    { POST: forgotPasswordPost },
    { POST: resetPasswordPost },
    { GET: usersGet },
    { GET: emailsGet },
    { GET: enquiriesGet },
    { GET: newsletterGet },
    { POST: reconcilePost },
    { POST: resendWebhookPost },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/models/AdminInvitation'),
    import('@/models/AdminPasswordReset'),
    import('@/models/AdminActivityLog'),
    import('@/models/EmailLog'),
    import('@/models/EmailWebhookEvent'),
    import('@/lib/tokens'),
    import('@/lib/rateLimit'),
    import('@/lib/auth'),
    import('@/lib/cors'),
    import('@/lib/email'),
    import('@/lib/background'),
    import('@/middleware'),
    import('../next.config'),
    import('@/app/api/admin/users/invitations/route'),
    import('@/app/api/admin/users/invitations/[id]/resend/route'),
    import('@/app/api/admin/users/invitations/[id]/revoke/route'),
    import('@/app/api/admin/accept-invitation/route'),
    import('@/app/api/admin/forgot-password/route'),
    import('@/app/api/admin/reset-password/route'),
    import('@/app/api/admin/users/route'),
    import('@/app/api/admin/emails/route'),
    import('@/app/api/admin/enquiries/route'),
    import('@/app/api/admin/newsletter/route'),
    import('@/app/api/admin/emails/reconcile/route'),
    import('@/app/api/webhooks/resend/route'),
  ]);

  await connectToDatabase();

  // Mock Resend delivery in-process
  const { Resend } = require('resend');
  const sampleResend = new Resend('re_test_41');
  const EmailsProto = Object.getPrototypeOf(sampleResend.emails);
  const originalResendSend = EmailsProto.send;
  const capturedEmails: CapturedEmail[] = [];
  EmailsProto.send = async function mockedSend(payload: CapturedEmail) {
    capturedEmails.push(payload);
    return {
      data: { id: `re_p41_${crypto.randomBytes(6).toString('hex')}` },
      error: null,
    };
  };

  const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const inviteTxEmail = `p41.invite.tx.${suffix}@example.invalid`;
  const resetTxEmail = `p41.reset.tx.${suffix}@example.invalid`;
  const resendRaceEmail = `p41.resend.race.${suffix}@example.invalid`;
  const webhookTestEmail = `p41.webhook.${suffix}@example.invalid`;
  const trackedEmails = [inviteTxEmail, resetTxEmail, resendRaceEmail, webhookTestEmail];

  const createdAdminIds: string[] = [];
  const createdInvitationIds: string[] = [];
  const createdEmailLogIds: string[] = [];
  const createdWebhookEventIds: string[] = [];
  const testIps = ['198.51.100.81', '198.51.100.82', '198.51.100.83'];

  const realSuperAdmin = await Admin.findOne({ role: 'super_admin' })
    .select('_id email name role isActive tokenVersion')
    .lean();
  assert.ok(realSuperAdmin, 'Existing super_admin required for Phase 4.1 tests');

  const superAdminToken = await signSessionToken({
    adminId: realSuperAdmin._id.toString(),
    email: realSuperAdmin.email,
    name: realSuperAdmin.name,
    role: 'super_admin',
    tokenVersion: typeof realSuperAdmin.tokenVersion === 'number' ? realSuperAdmin.tokenVersion : 0,
  });

  try {
    // =========================================================================
    // 1. SEC-M1: Invitation Transaction Rollback & Commit
    // =========================================================================
    setTestSessionCookie(superAdminToken);
    const invRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: inviteTxEmail,
      })
    );
    assert.equal(invRes.status, 201);
    const invId = (await invRes.json()).data._id as string;
    createdInvitationIds.push(invId);
    const inviteToken = extractToken(capturedEmails[capturedEmails.length - 1].text);

    // Inject transient save failure inside Admin creation -> must abort & roll back invitation
    const originalAdminSave = Admin.prototype.save;
    Admin.prototype.save = async function failingAdminSave() {
      throw new Error('Simulated transient Admin.save failure');
    };
    try {
      setTestSessionCookie(null);
      const abortedAcceptRes = await acceptInvitationPost(
        makeRequest(
          'http://localhost:3000/api/admin/accept-invitation',
          'POST',
          {
            token: inviteToken,
            name: 'Rollback User',
            password: 'TxPassword#2026!',
            confirmPassword: 'TxPassword#2026!',
          },
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.81' }
        )
      );
      assert.equal(abortedAcceptRes.status, 500);
    } finally {
      Admin.prototype.save = originalAdminSave;
    }

    // Confirm invitation rolled back cleanly to 'pending' and no Admin was created
    const afterRollbackInv = await AdminInvitation.findById(invId).lean();
    assert.ok(afterRollbackInv);
    assert.equal(afterRollbackInv.status, 'pending', 'Aborted tx must restore pending status');
    assert.equal(afterRollbackInv.acceptedAdminId, null);
    assert.equal(await Admin.findOne({ email: inviteTxEmail }).lean(), null);

    // Same token still works cleanly once DB recovers
    const commitAcceptRes = await acceptInvitationPost(
      makeRequest(
        'http://localhost:3000/api/admin/accept-invitation',
        'POST',
        {
          token: inviteToken,
          name: 'Committed User',
          password: 'TxPassword#2026!',
          confirmPassword: 'TxPassword#2026!',
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.81' }
      )
    );
    assert.equal(commitAcceptRes.status, 201);
    const committedAdmin = await Admin.findOne({ email: inviteTxEmail }).lean();
    assert.ok(committedAdmin);
    createdAdminIds.push(committedAdmin._id.toString());
    const afterCommitInv = await AdminInvitation.findById(invId).lean();
    assert.equal(afterCommitInv?.status, 'accepted');
    assert.equal(afterCommitInv?.acceptedAdminId?.toString(), committedAdmin._id.toString());

    // =========================================================================
    // 2. SEC-M1: Password Reset Transaction Rollback & Exact tokenVersion +1
    // =========================================================================
    const resetTargetAdmin = await Admin.create({
      name: 'Reset Tx Admin',
      email: resetTxEmail,
      passwordHash: await bcrypt.hash('OldResetTx#2026!', 12),
      role: 'admin',
      isActive: true,
      mustChangePassword: true,
      tokenVersion: 3,
    });
    createdAdminIds.push(resetTargetAdmin._id.toString());

    const genReset = generateSecureToken();
    const resetDoc = await AdminPasswordReset.create({
      adminId: resetTargetAdmin._id,
      email: resetTargetAdmin.email,
      tokenHash: genReset.tokenHash,
      status: 'pending',
      expiresAt: new Date(Date.now() + 20 * 60 * 1000),
      requestedIp: '198.51.100.82',
    });

    // Inject failure on Admin.findByIdAndUpdate inside reset transaction
    const originalFindByIdAndUpdate = Admin.findByIdAndUpdate;
    (Admin as unknown as { findByIdAndUpdate: typeof Admin.findByIdAndUpdate }).findByIdAndUpdate =
      function failingFindByIdAndUpdate() {
        throw new Error('Simulated Admin password update failure');
      } as unknown as typeof Admin.findByIdAndUpdate;

    try {
      const abortedResetRes = await resetPasswordPost(
        makeRequest(
          'http://localhost:3000/api/admin/reset-password',
          'POST',
          {
            token: genReset.rawToken,
            password: 'NewResetTx#2026!',
            confirmPassword: 'NewResetTx#2026!',
          },
          'http://localhost:3000',
          { 'x-real-ip': '198.51.100.82' }
        )
      );
      assert.equal(abortedResetRes.status, 500);
    } finally {
      (Admin as unknown as { findByIdAndUpdate: typeof Admin.findByIdAndUpdate }).findByIdAndUpdate =
        originalFindByIdAndUpdate;
    }

    // Confirm reset token rolled back to 'pending' and Admin unchanged
    const rolledBackReset = await AdminPasswordReset.findById(resetDoc._id).lean();
    assert.equal(rolledBackReset?.status, 'pending', 'Aborted reset tx must preserve token');
    const unchangedAdmin = await Admin.findById(resetTargetAdmin._id).lean();
    assert.equal(unchangedAdmin?.tokenVersion, 3);

    // Retry reset succeeds and increments tokenVersion ONCE (3 -> 4)
    const committedResetRes = await resetPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/reset-password',
        'POST',
        {
          token: genReset.rawToken,
          password: 'NewResetTx#2026!',
          confirmPassword: 'NewResetTx#2026!',
        },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.82' }
      )
    );
    assert.equal(committedResetRes.status, 200);

    const updatedAdmin = await Admin.findById(resetTargetAdmin._id).lean();
    assert.equal(updatedAdmin?.tokenVersion, 4, 'tokenVersion must increment exactly once');
    assert.equal(updatedAdmin?.mustChangePassword, false);

    // Wait for after()/background password-changed email
    const pwChangedMail = await waitFor(async () =>
      capturedEmails.find((e) => e.to === resetTxEmail && e.subject.includes('Password Was Changed'))
    );
    assert.ok(pwChangedMail);

    // =========================================================================
    // 3. SEC-M2: scheduleBackgroundTask Uses Next.js after() & Handles Errors
    // =========================================================================
    const scheduledTasks: Array<() => Promise<void>> = [];
    scheduleBackgroundTask(
      'unit-test-after',
      async () => {
        throw new Error('Background failure should not propagate');
      },
      (cb) => {
        scheduledTasks.push(cb);
      }
    );
    assert.equal(scheduledTasks.length, 1, 'Scheduler callback should receive wrapped task');
    await scheduledTasks[0](); // Must swallow exception cleanly

    // Verify route sources directly invoke scheduleBackgroundTask (backed by next/server after())
    const bgSource = readFileSync(path.resolve(process.cwd(), 'src/lib/background.ts'), 'utf8');
    assert.match(bgSource, /import\s+\{\s*after\s*\}\s+from\s+'next\/server'/);
    for (const routeFile of [
      'src/app/api/admin/forgot-password/route.ts',
      'src/app/api/admin/reset-password/route.ts',
      'src/app/api/public/enquiries/contact/route.ts',
      'src/app/api/public/enquiries/private/route.ts',
      'src/app/api/public/newsletter/route.ts',
    ]) {
      const src = readFileSync(path.resolve(process.cwd(), routeFile), 'utf8');
      assert.match(src, /scheduleBackgroundTask\(/, `${routeFile} must schedule background email via after()`);
    }

    // Generic forgot-password response matches across active & unknown inside request scope
    const fgActiveRes = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: resetTxEmail },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.83' }
      )
    );
    const fgUnknownRes = await forgotPasswordPost(
      makeRequest(
        'http://localhost:3000/api/admin/forgot-password',
        'POST',
        { email: `unknown.${suffix}@example.invalid` },
        'http://localhost:3000',
        { 'x-real-ip': '198.51.100.83' }
      )
    );
    assert.equal(fgActiveRes.status, 200);
    assert.equal(fgUnknownRes.status, 200);
    assert.deepEqual(await fgActiveRes.json(), await fgUnknownRes.json());

    // =========================================================================
    // 4. SEC-M3: Invitation Resend Cooldown & Concurrent Conflict Protection
    // =========================================================================
    setTestSessionCookie(superAdminToken);
    const raceInviteRes = await invitationsPost(
      makeRequest('http://localhost:3000/api/admin/users/invitations', 'POST', {
        email: resendRaceEmail,
      })
    );
    assert.equal(raceInviteRes.status, 201);
    const raceInviteId = (await raceInviteRes.json()).data._id as string;
    createdInvitationIds.push(raceInviteId);

    const emailsBeforeCooldown = capturedEmails.length;
    // Immediate resend rejected with 429 + Retry-After
    const cooldownRes = await invitationResendPost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${raceInviteId}/resend`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: raceInviteId }) }
    );
    assert.equal(cooldownRes.status, 429);
    assert.ok(cooldownRes.headers.get('retry-after'));
    assert.equal(capturedEmails.length, emailsBeforeCooldown, 'No email on rejected resend');

    // Move lastSentAt past 60s cooldown, then fire two concurrent resends
    await AdminInvitation.updateOne(
      { _id: raceInviteId },
      { $set: { lastSentAt: new Date(Date.now() - 75 * 1000) } }
    );

    const [cResend1, cResend2] = await Promise.all([
      invitationResendPost(
        makeRequest(
          `http://localhost:3000/api/admin/users/invitations/${raceInviteId}/resend`,
          'POST',
          {}
        ),
        { params: Promise.resolve({ id: raceInviteId }) }
      ),
      invitationResendPost(
        makeRequest(
          `http://localhost:3000/api/admin/users/invitations/${raceInviteId}/resend`,
          'POST',
          {}
        ),
        { params: Promise.resolve({ id: raceInviteId }) }
      ),
    ]);

    const resendStatuses = [cResend1.status, cResend2.status].sort();
    assert.equal(resendStatuses[0], 200, 'Exactly one concurrent resend must succeed');
    assert.ok(
      resendStatuses[1] === 409 || resendStatuses[1] === 429,
      `Second concurrent resend must conflict/rate-limit, got ${resendStatuses[1]}`
    );
    assert.equal(capturedEmails.length, emailsBeforeCooldown + 1, 'Only winning resend sends mail');

    // Revoked/expired cannot be resent (even if cooldown elapsed)
    await AdminInvitation.updateOne(
      { _id: raceInviteId },
      { $set: { lastSentAt: new Date(Date.now() - 75 * 1000) } }
    );
    const revRes = await invitationRevokePost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${raceInviteId}/revoke`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: raceInviteId }) }
    );
    assert.equal(revRes.status, 200);
    const resendRevokedRes = await invitationResendPost(
      makeRequest(
        `http://localhost:3000/api/admin/users/invitations/${raceInviteId}/resend`,
        'POST',
        {}
      ),
      { params: Promise.resolve({ id: raceInviteId }) }
    );
    assert.equal(resendRevokedRes.status, 409);

    // =========================================================================
    // 5. SEC-M4: Resend Webhook URL & Payload Sanitisation + Idempotency
    // =========================================================================
    const sensitiveClickUrl =
      'https://sofisam.example/accept-invitation?token=RAW_INVITE_SECRET&Access_Token=SECRET_A&Reset_Token=SECRET_R&invitation_token=SECRET_I&password_token=SECRET_P&code=OAUTH_CODE&utm_source=resend';
    const cleanedClickUrl = sanitizeSensitiveUrl(sensitiveClickUrl);
    assert.equal(cleanedClickUrl, 'https://sofisam.example/accept-invitation?utm_source=resend');

    const cleanedObj = sanitizeWebhookPayload({
      click: { link: 'https://sofisam.example/reset-password?TOKEN=TOP_SECRET&step=1' },
      token: 'DIRECT_KEY_SECRET',
    }) as Record<string, unknown>;
    assert.equal('token' in cleanedObj, false);
    assert.equal(
      (cleanedObj.click as { link: string }).link,
      'https://sofisam.example/reset-password?step=1'
    );

    const webhookEmailId = `re_wh_${crypto.randomBytes(6).toString('hex')}`;
    const seededEmailLog = await EmailLog.create({
      resendEmailId: webhookEmailId,
      recipient: webhookTestEmail,
      sender: 'SOFISAM <onboarding@resend.dev>',
      subject: 'Webhook Sanitization Test',
      emailType: 'admin_invitation',
      status: 'sent',
      events: [],
      eventHistory: [],
    });
    createdEmailLogIds.push(seededEmailLog._id.toString());

    const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
    assert.ok(webhookSecret, 'RESEND_WEBHOOK_SECRET must be present in .env.local');
    const svixId = `msg_p41_${crypto.randomBytes(6).toString('hex')}`;
    createdWebhookEventIds.push(svixId);
    const webhookBody = JSON.stringify({
      type: 'email.clicked',
      created_at: new Date().toISOString(),
      data: {
        email_id: webhookEmailId,
        click: {
          link: 'https://sofisam.example/reset-password?token=RAW_WEBHOOK_RESET_SECRET&src=btn',
        },
      },
    });

    const wh = new Webhook(webhookSecret);
    const timestamp = new Date();
    const signature = wh.sign(svixId, timestamp, webhookBody);
    const tsHeader = String(Math.floor(timestamp.getTime() / 1000));

    // Invalid signature rejected (401)
    const badSigRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': tsHeader,
          'svix-signature': 'v1,invalidSignatureBase64==',
        },
        body: webhookBody,
      })
    );
    assert.equal(badSigRes.status, 401);

    // Valid Svix webhook processes and redacts token
    const goodWhRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': tsHeader,
          'svix-signature': signature,
        },
        body: webhookBody,
      })
    );
    assert.equal(goodWhRes.status, 200);

    // Duplicate delivery remains idempotent
    const dupWhRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': tsHeader,
          'svix-signature': signature,
        },
        body: webhookBody,
      })
    );
    assert.equal(dupWhRes.status, 200);
    const dupWhBody = await dupWhRes.json();
    assert.match(dupWhBody.message, /idempotent/i);

    const savedLog = await EmailLog.findById(seededEmailLog._id).lean();
    const savedEvent = await EmailWebhookEvent.findOne({ eventId: svixId }).lean();
    assert.ok(savedLog && savedEvent);
    assert.equal(savedLog.clickedCount, 1, 'Idempotent webhook must not double-count clicks');
    const serializedWhDb = JSON.stringify({ savedLog, savedEvent });
    assert.equal(serializedWhDb.includes('RAW_WEBHOOK_RESET_SECRET'), false);
    assert.ok(serializedWhDb.includes('src=btn'), 'Safe query parameters should remain');

    // =========================================================================
    // 6. SEC-L1: Post-Send EmailLog Update Failure Preserves Send Success
    // =========================================================================
    const originalEmailLogUpdate = EmailLog.findByIdAndUpdate;
    (EmailLog as unknown as { findByIdAndUpdate: typeof EmailLog.findByIdAndUpdate }).findByIdAndUpdate =
      function failingPostSendLog() {
        throw new Error('Simulated EmailLog update failure');
      } as unknown as typeof EmailLog.findByIdAndUpdate;

    let dispatchOkResult;
    try {
      dispatchOkResult = await dispatchAndLogEmail({
        recipient: webhookTestEmail,
        sender: 'SOFISAM <onboarding@resend.dev>',
        subject: 'Post-Send DB Isolation Check',
        emailType: 'admin_invitation',
        executeSend: async () => ({ data: { id: 're_direct_ok_123' }, error: null }),
      });
    } finally {
      (EmailLog as unknown as { findByIdAndUpdate: typeof EmailLog.findByIdAndUpdate }).findByIdAndUpdate =
        originalEmailLogUpdate;
    }
    assert.equal(dispatchOkResult.success, true);
    assert.equal(dispatchOkResult.resendEmailId, 're_direct_ok_123');
    if (dispatchOkResult.emailLogId) createdEmailLogIds.push(dispatchOkResult.emailLogId);

    // Actual Resend API rejection still reports failed
    const dispatchFailResult = await dispatchAndLogEmail({
      recipient: webhookTestEmail,
      sender: 'SOFISAM <onboarding@resend.dev>',
      subject: 'Actual Resend Error Check',
      emailType: 'admin_invitation',
      executeSend: async () => ({ data: null, error: { message: 'Resend API rejected' } }),
    });
    assert.equal(dispatchFailResult.success, false);
    if (dispatchFailResult.emailLogId) createdEmailLogIds.push(dispatchFailResult.emailLogId);

    // =========================================================================
    // 7. SEC-L2: Invitation Activity Log Displays targetEmail Fallback
    // =========================================================================
    setTestSessionCookie(superAdminToken);
    const usersListRes = await usersGet(
      makeRequest('http://localhost:3000/api/admin/users?limit=10')
    );
    assert.equal(usersListRes.status, 200);
    const usersListJson = await usersListRes.json();
    const invitationLogEntry = (usersListJson.recentActivity as Array<{
      action: string;
      targetName: string;
      targetEmail: string;
      metadata: Record<string, unknown>;
    }>).find(
      (l) =>
        (l.action === 'ADMIN_INVITATION_CREATED' || l.action === 'ADMIN_INVITATION_REVOKED') &&
        l.metadata?.targetEmail === resendRaceEmail
    );
    assert.ok(invitationLogEntry, 'Expected invitation activity entry in recentActivity');
    assert.equal(invitationLogEntry.targetEmail, resendRaceEmail);
    assert.equal(invitationLogEntry.targetName, resendRaceEmail);

    // =========================================================================
    // 8. SEC-L3: Safe Generic Reconcile Error
    // =========================================================================
    const originalApiKey = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 'REPLACE_WITH_BROKEN';
    try {
      const recRes = await reconcilePost(
        makeRequest('http://localhost:3000/api/admin/emails/reconcile', 'POST', {})
      );
      assert.equal(recRes.status, 500);
      const recJson = await recRes.json();
      assert.equal(recJson.error, 'Failed to reconcile email logs. Please try again later.');
      assert.equal(String(recJson.error).includes('RESEND_API_KEY'), false);
    } finally {
      process.env.RESEND_API_KEY = originalApiKey;
    }

    // =========================================================================
    // 9. SEC-L4: Pagination Validation Across Emails, Enquiries & Newsletter
    // =========================================================================
    for (const handler of [emailsGet, enquiriesGet, newsletterGet]) {
      const badQueryRes = await handler(
        makeRequest('http://localhost:3000/api/admin/test?page=abc&limit=-5')
      );
      assert.equal(badQueryRes.status, 200);
      const badQueryJson = await badQueryRes.json();
      assert.equal(badQueryJson.pagination.page, 1);
      assert.equal(badQueryJson.pagination.limit, 10);

      const maxLimitRes = await handler(
        makeRequest('http://localhost:3000/api/admin/test?page=0&limit=9999')
      );
      assert.equal(maxLimitRes.status, 200);
      const maxLimitJson = await maxLimitRes.json();
      assert.equal(maxLimitJson.pagination.page, 1);
      assert.equal(maxLimitJson.pagination.limit, 100);
    }

    // =========================================================================
    // 10. SEC-L5: Public CORS Hardening
    // =========================================================================
    const allowedCors = getCorsHeaders('https://www.sofisam.com');
    assert.equal(allowedCors['Access-Control-Allow-Origin'], 'https://www.sofisam.com');
    assert.equal(allowedCors['Access-Control-Allow-Methods'], 'POST, OPTIONS');
    assert.equal(allowedCors['Access-Control-Allow-Credentials'], undefined);

    const blockedCors = getCorsHeaders('https://evil.attacker.invalid');
    assert.notEqual(blockedCors['Access-Control-Allow-Origin'], 'https://evil.attacker.invalid');
    assert.notEqual(blockedCors['Access-Control-Allow-Origin'], '*');

    const preflightRes = handleCorsPreflight('https://sofisam.com');
    assert.equal(preflightRes.status, 204);
    assert.equal(preflightRes.headers.get('Access-Control-Allow-Credentials'), null);

    // =========================================================================
    // 11. SEC-L6: Security Headers & Environment-Scoped HSTS
    // =========================================================================
    assert.ok(typeof nextConfig.headers === 'function', 'next.config.ts must define headers()');
    const configuredHeaderRules = await nextConfig.headers!();
    const rootRule = configuredHeaderRules.find((r) => r.source === '/:path*');
    assert.ok(rootRule);
    const rootHeaderMap = new Map(rootRule.headers.map((h) => [h.key, h.value]));
    assert.equal(rootHeaderMap.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(rootHeaderMap.get('X-Frame-Options'), 'DENY');
    assert.equal(rootHeaderMap.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
    assert.equal(
      rootHeaderMap.has('Strict-Transport-Security'),
      false,
      'Local test/dev must NOT emit HSTS'
    );

    const mwRes = await middleware(new NextRequest('http://localhost:3000/dashboard'));
    assert.equal(mwRes.status, 307);
    assert.equal(mwRes.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(mwRes.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.ok(mwRes.headers.get('Cache-Control')?.includes('no-store'));
    assert.equal(mwRes.headers.get('Strict-Transport-Security'), null);

    console.log('ALL PHASE 4.1 RELIABILITY, CONCURRENCY & SECURITY TESTS PASSED.');
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    EmailsProto.send = originalResendSend;
    setTestSessionCookie(null);

    if (createdInvitationIds.length > 0) {
      const invObjIds = createdInvitationIds.map((id) => new mongoose.Types.ObjectId(id));
      await AdminInvitation.deleteMany({ _id: { $in: invObjIds } }).catch(() => {});
      await AdminActivityLog.deleteMany({ targetId: { $in: invObjIds } }).catch(() => {});
    }
    if (createdAdminIds.length > 0) {
      const adminObjIds = createdAdminIds.map((id) => new mongoose.Types.ObjectId(id));
      await AdminPasswordReset.deleteMany({ adminId: { $in: adminObjIds } }).catch(() => {});
      await AdminActivityLog.deleteMany({
        $or: [{ actorId: { $in: adminObjIds } }, { targetId: { $in: adminObjIds } }],
      }).catch(() => {});
      await Admin.deleteMany({ _id: { $in: adminObjIds } }).catch(() => {});
    }
    if (createdEmailLogIds.length > 0) {
      await EmailLog.deleteMany({
        _id: { $in: createdEmailLogIds.map((id) => new mongoose.Types.ObjectId(id)) },
      }).catch(() => {});
    }
    if (createdWebhookEventIds.length > 0) {
      await EmailWebhookEvent.deleteMany({ eventId: { $in: createdWebhookEventIds } }).catch(() => {});
    }
    await AdminInvitation.deleteMany({ email: { $in: trackedEmails } }).catch(() => {});
    await EmailLog.deleteMany({ recipient: { $in: trackedEmails } }).catch(() => {});

    for (const ip of testIps) {
      await Promise.all([
        clearRateLimit(getRateLimitKey('publicAdminInvitation', ip)),
        clearRateLimit(getRateLimitKey('publicForgotPassword', ip)),
        clearRateLimit(getRateLimitKey('publicResetPassword', ip)),
      ]);
    }

    await mongoose.disconnect();
  }
}

runPhase41Tests().catch((err) => {
  console.error('PHASE 4.1 TEST FAILURE:', err);
  process.exit(1);
});
