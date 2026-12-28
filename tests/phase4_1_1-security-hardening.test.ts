import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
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

function extractQueryParam(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  assert.ok(match && match[1], 'Expected activation parameter in dispatched body');
  return decodeURIComponent(match[1]);
}

interface CapturedEmail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

async function runSecM3Tests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    { default: AdminInvitation },
    { default: AdminActivityLog },
    { default: EmailLog },
    { generateSecureToken },
    { signSessionToken },
    { POST: invitationResendPost },
    { GET: acceptInvitationGet },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/models/AdminInvitation'),
    import('@/models/AdminActivityLog'),
    import('@/models/EmailLog'),
    import('@/lib/tokens'),
    import('@/lib/auth'),
    import('@/app/api/admin/users/invitations/[id]/resend/route'),
    import('@/app/api/admin/accept-invitation/route'),
  ]);

  await connectToDatabase();

  const { Resend } = require('resend');
  const sampleResend = new Resend('re_mock_m3');
  const EmailsProto = Object.getPrototypeOf(sampleResend.emails);
  const originalSend = EmailsProto.send;
  const capturedEmails: CapturedEmail[] = [];
  EmailsProto.send = async function mockedSend(payload: CapturedEmail) {
    capturedEmails.push(payload);
    return {
      data: { id: `re_m3_${crypto.randomBytes(6).toString('hex')}` },
      error: null,
    };
  };

  const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const createdInvitationIds: string[] = [];
  const createdEmails: string[] = [];

  const realSuperAdmin = await Admin.findOne({ role: 'super_admin' })
    .select('_id email name role isActive tokenVersion')
    .lean();
  assert.ok(realSuperAdmin, 'Existing super_admin required for SEC-M3 tests');

  const superAdminToken = await signSessionToken({
    adminId: realSuperAdmin._id.toString(),
    email: realSuperAdmin.email,
    name: realSuperAdmin.name,
    role: 'super_admin',
    tokenVersion: typeof realSuperAdmin.tokenVersion === 'number' ? realSuperAdmin.tokenVersion : 0,
  });

  const makeInvite = async (
    label: string,
    overrides: Record<string, unknown> = {},
    unsetFields: Record<string, 1> = {}
  ) => {
    const email = `m3.${label}.${suffix}@example.invalid`;
    createdEmails.push(email);
    const { rawToken, tokenHash } = generateSecureToken();
    const doc = await AdminInvitation.create({
      email,
      tokenHash,
      role: 'admin',
      status: 'pending',
      invitedBy: realSuperAdmin._id,
      resendCount: 0,
      lastSentAt: new Date(Date.now() - 120 * 1000),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      ...overrides,
    });
    if (Object.keys(unsetFields).length > 0) {
      await AdminInvitation.collection.updateOne(
        { _id: doc._id },
        { $unset: unsetFields }
      );
    }
    createdInvitationIds.push(doc._id.toString());
    return { id: doc._id.toString(), email, rawToken };
  };

  try {
    setTestSessionCookie(superAdminToken);

    // 1. Existing invitation with valid lastSentAt (>60s) & resendCount: 0
    const invValid = await makeInvite('valid');
    const rValid = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invValid.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invValid.id }) }
    );
    assert.equal(rValid.status, 200);
    const rValidBody = await rValid.json();
    assert.equal(rValidBody.data.resendCount, 1);
    const rotatedValidToken = extractQueryParam(capturedEmails[capturedEmails.length - 1].text);
    assert.notEqual(rotatedValidToken, invValid.rawToken);

    // Old token must fail; rotated token succeeds validation
    setTestSessionCookie(null);
    assert.equal(
      (await acceptInvitationGet(makeRequest(`http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(invValid.rawToken)}`))).status,
      400
    );
    assert.equal(
      (await acceptInvitationGet(makeRequest(`http://localhost:3000/api/admin/accept-invitation?token=${encodeURIComponent(rotatedValidToken)}`))).status,
      200
    );

    // 2. Resend within cooldown window -> 429 + Retry-After, no email sent
    setTestSessionCookie(superAdminToken);
    const countBeforeCooldown = capturedEmails.length;
    const rCooldown = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invValid.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invValid.id }) }
    );
    assert.equal(rCooldown.status, 429);
    assert.ok(rCooldown.headers.get('retry-after'));
    assert.equal(capturedEmails.length, countBeforeCooldown);

    // 3. Resend after cooldown window -> succeeds (resendCount: 2)
    await AdminInvitation.updateOne(
      { _id: invValid.id },
      { $set: { lastSentAt: new Date(Date.now() - 65 * 1000) } }
    );
    const rAfterCooldown = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invValid.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invValid.id }) }
    );
    assert.equal(rAfterCooldown.status, 200);
    assert.equal((await rAfterCooldown.json()).data.resendCount, 2);

    // 4. Legacy invitation with MISSING lastSentAt -> succeeds
    const invMissingLastSent = await makeInvite('missing_lastsent', {}, { lastSentAt: 1 });
    const rMissingLast = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invMissingLastSent.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invMissingLastSent.id }) }
    );
    assert.equal(rMissingLast.status, 200);
    const dbAfterMissingLast = await AdminInvitation.findById(invMissingLastSent.id).lean();
    assert.ok(dbAfterMissingLast?.lastSentAt, 'lastSentAt must be populated atomically');
    assert.equal(dbAfterMissingLast?.resendCount, 1);

    // 5. Legacy invitation with lastSentAt: null -> succeeds
    const invNullLastSent = await makeInvite('null_lastsent');
    await AdminInvitation.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(invNullLastSent.id) },
      { $set: { lastSentAt: null } }
    );
    const rNullLast = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invNullLastSent.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invNullLastSent.id }) }
    );
    assert.equal(rNullLast.status, 200);
    const dbAfterNullLast = await AdminInvitation.findById(invNullLastSent.id).lean();
    assert.ok(dbAfterNullLast?.lastSentAt);

    // 6. Legacy invitation with MISSING resendCount -> succeeds (normalizes 0 -> 1)
    const invMissingCount = await makeInvite('missing_count', {}, { resendCount: 1 });
    const rMissingCount = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invMissingCount.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invMissingCount.id }) }
    );
    assert.equal(rMissingCount.status, 200);
    assert.equal((await rMissingCount.json()).data.resendCount, 1);

    // 7. Legacy invitation with resendCount: null -> succeeds (avoids Mongo $inc null error!)
    const invNullCount = await makeInvite('null_count');
    await AdminInvitation.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(invNullCount.id) },
      { $set: { resendCount: null } }
    );
    const rNullCount = await invitationResendPost(
      makeRequest(`http://localhost:3000/api/admin/users/invitations/${invNullCount.id}/resend`, 'POST', {}),
      { params: Promise.resolve({ id: invNullCount.id }) }
    );
    assert.equal(rNullCount.status, 200);
    assert.equal((await rNullCount.json()).data.resendCount, 1);

    // 8. Two simultaneous resend requests on a legacy null-field invitation -> 1 wins (200), 1 conflicts (409)
    const invConcurrentLegacy = await makeInvite('concurrent_legacy');
    await AdminInvitation.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(invConcurrentLegacy.id) },
      { $set: { lastSentAt: null, resendCount: null } }
    );
    const countBeforeConcurrent = capturedEmails.length;
    const [c1, c2] = await Promise.all([
      invitationResendPost(
        makeRequest(`http://localhost:3000/api/admin/users/invitations/${invConcurrentLegacy.id}/resend`, 'POST', {}),
        { params: Promise.resolve({ id: invConcurrentLegacy.id }) }
      ),
      invitationResendPost(
        makeRequest(`http://localhost:3000/api/admin/users/invitations/${invConcurrentLegacy.id}/resend`, 'POST', {}),
        { params: Promise.resolve({ id: invConcurrentLegacy.id }) }
      ),
    ]);
    const cStatuses = [c1.status, c2.status].sort();
    assert.deepEqual(cStatuses, [200, 409], `Expected [200, 409], got ${cStatuses.join(',')}`);
    assert.equal(capturedEmails.length, countBeforeConcurrent + 1, 'Strictly one email sent on concurrent race');

    // 9. Expired, revoked, and accepted invitations cannot be resent (409)
    const invExpired = await makeInvite('expired', { expiresAt: new Date(Date.now() - 10_000) });
    const invRevoked = await makeInvite('revoked', { status: 'revoked', revokedAt: new Date() });
    const invAccepted = await makeInvite('accepted', { status: 'accepted', acceptedAt: new Date() });

    const countBeforeIneligible = capturedEmails.length;
    assert.equal(
      (await invitationResendPost(
        makeRequest(`http://localhost:3000/api/admin/users/invitations/${invExpired.id}/resend`, 'POST', {}),
        { params: Promise.resolve({ id: invExpired.id }) }
      )).status,
      409
    );
    assert.equal(
      (await invitationResendPost(
        makeRequest(`http://localhost:3000/api/admin/users/invitations/${invRevoked.id}/resend`, 'POST', {}),
        { params: Promise.resolve({ id: invRevoked.id }) }
      )).status,
      409
    );
    assert.equal(
      (await invitationResendPost(
        makeRequest(`http://localhost:3000/api/admin/users/invitations/${invAccepted.id}/resend`, 'POST', {}),
        { params: Promise.resolve({ id: invAccepted.id }) }
      )).status,
      409
    );
    assert.equal(capturedEmails.length, countBeforeIneligible, 'No emails on ineligible resends');

    console.log('SEC-M3 RESEND CONCURRENCY & LEGACY FIELD TESTS PASSED.');
  } finally {
    EmailsProto.send = originalSend;
    setTestSessionCookie(null);
    if (createdInvitationIds.length > 0) {
      const objIds = createdInvitationIds.map((id) => new mongoose.Types.ObjectId(id));
      await AdminInvitation.deleteMany({ _id: { $in: objIds } }).catch(() => {});
      await AdminActivityLog.deleteMany({ targetId: { $in: objIds } }).catch(() => {});
    }
    if (createdEmails.length > 0) {
      await EmailLog.deleteMany({ recipient: { $in: createdEmails } }).catch(() => {});
    }
  }
}

async function runSecM4Tests() {
  const [
    { default: connectToDatabase },
    { default: EmailLog },
    { default: EmailWebhookEvent },
    { sanitizeSensitiveUrl, sanitizeWebhookPayload },
    { POST: resendWebhookPost },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/EmailLog'),
    import('@/models/EmailWebhookEvent'),
    import('@/lib/tokens'),
    import('@/app/api/webhooks/resend/route'),
  ]);

  // 1. Plain URL & mixed-case parameter redaction
  assert.equal(
    sanitizeSensitiveUrl('https://sofisam.example/accept?token=SYNTH_VAL_01'),
    'https://sofisam.example/accept'
  );
  assert.equal(
    sanitizeSensitiveUrl('https://sofisam.example/reset?Token=SYNTH_VAL_02&ReSeT_ToKeN=SYNTH_VAL_03'),
    'https://sofisam.example/reset'
  );

  // 2. Percent-encoded query string & fully encoded URL
  const encodedQueryOnly = sanitizeSensitiveUrl('%3Ftoken%3DSYNTH_VAL_04%26step%3D2');
  assert.equal(encodedQueryOnly.includes('SYNTH_VAL_04'), false);
  assert.equal(encodedQueryOnly, '?step=2');

  const fullEncoded = sanitizeSensitiveUrl(
    'https%3A%2F%2Fsofisam.example%2Freset-password%3Ftoken%3DSYNTH_VAL_05%26tab%3Dsecurity'
  );
  assert.equal(fullEncoded.includes('SYNTH_VAL_05'), false);
  assert.equal(fullEncoded, 'https://sofisam.example/reset-password?tab=security');

  // 3. Nested redirect URL & multiple nested redirect parameters
  const nestedUrl = sanitizeSensitiveUrl(
    'https://sofisam.example/go?next=' +
      encodeURIComponent('https://sofisam.example/accept?token=SYNTH_VAL_06&src=invite') +
      '&redirect_uri=' +
      encodeURIComponent('https://sofisam.example/reset?invitationToken=SYNTH_VAL_07&access_token=SYNTH_VAL_08') +
      '&utm_source=portal'
  );
  assert.equal(nestedUrl.includes('SYNTH_VAL_06'), false);
  assert.equal(nestedUrl.includes('SYNTH_VAL_07'), false);
  assert.equal(nestedUrl.includes('SYNTH_VAL_08'), false);
  assert.ok(nestedUrl.includes('utm_source=portal'));
  assert.ok(nestedUrl.includes('src%3Dinvite'));

  // 4. Encoded Resend click-tracking style wrapper paths (password-reset & invitation)
  const wrappedReset = sanitizeSensitiveUrl(
    'https://track.example/CL0/' +
      encodeURIComponent('https://sofisam.example/reset-password?resetToken=SYNTH_VAL_09&v=1') +
      '/1/abc'
  );
  assert.equal(wrappedReset.includes('SYNTH_VAL_09'), false);
  assert.ok(wrappedReset.includes('v%3D1'));

  const wrappedInvite = sanitizeSensitiveUrl(
    'https://track.example/CL0/' +
      encodeURIComponent('https://sofisam.example/accept-invitation?invitationToken=SYNTH_VAL_10') +
      '/1/xyz'
  );
  assert.equal(wrappedInvite.includes('SYNTH_VAL_10'), false);

  // 5. Safe URL with ordinary parameters unchanged
  const safeUrl = 'https://www.sofisam.com/advisory?utm_source=email&lang=en#overview';
  assert.equal(sanitizeSensitiveUrl(safeUrl), safeUrl);

  // 6. URL mixing safe & all sensitive parameter families
  const mixedSensitive = sanitizeSensitiveUrl(
    'https://sofisam.example/cb?token=S1&access_token=S2&refresh_token=S3&resetToken=S4&invitationToken=S5&password=S6&secret=S7&authorization=S8&api_key=S9&code=S10&view=compact'
  );
  for (const s of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10']) {
    assert.equal(mixedSensitive.includes(s), false);
  }
  assert.equal(mixedSensitive, 'https://sofisam.example/cb?view=compact');

  // 7. Malformed percent-encoded input does not crash and still redacts adjacent tokens
  const malformed = sanitizeSensitiveUrl(
    'https://sofisam.example/reset?bad=%ZZ%E0%A4&token=SYNTH_VAL_11&ok=yes'
  );
  assert.equal(malformed.includes('SYNTH_VAL_11'), false);
  assert.ok(malformed.includes('ok=yes'));

  // 8. Maximum decoding-depth boundary (>3 nested encodings bounded & redacted)
  let overEncoded = 'https://sofisam.example/reset?token=SYNTH_VAL_12';
  for (let i = 0; i < 4; i++) {
    overEncoded = encodeURIComponent(overEncoded);
  }
  const depthBounded = sanitizeSensitiveUrl(`https://track.example/go?next=${overEncoded}&safe=1`);
  assert.equal(depthBounded.includes('SYNTH_VAL_12'), false);
  assert.ok(depthBounded.includes('REDACTED'));
  assert.ok(depthBounded.includes('safe=1'));

  // 9. Nested webhook object sanitisation (URLs + sensitive keys)
  const payloadSanitized = sanitizeWebhookPayload({
    type: 'email.clicked',
    data: {
      email_id: 're_ok',
      password: 'SYNTH_OBJ_PASSWORD',
      api_key: 'SYNTH_OBJ_APIKEY',
      authorization: 'Bearer SYNTH_OBJ_AUTH',
      refresh_token: 'SYNTH_OBJ_REFRESH',
      secret: 'SYNTH_OBJ_SECRET',
      click: {
        link:
          'https://track.example/CL0/' +
          encodeURIComponent('https://sofisam.example/reset?token=SYNTH_NESTED_URL_VAL&step=2') +
          '/1',
      },
      extraText: 'https%3A%2F%2Fsofisam.example%2Faccept%3FinvitationToken%3DSYNTH_STR_ENC_VAL',
    },
  }) as Record<string, unknown>;

  const serializedSanitized = JSON.stringify(payloadSanitized);
  for (const leak of [
    'SYNTH_OBJ_PASSWORD',
    'SYNTH_OBJ_APIKEY',
    'SYNTH_OBJ_AUTH',
    'SYNTH_OBJ_REFRESH',
    'SYNTH_OBJ_SECRET',
    'SYNTH_NESTED_URL_VAL',
    'SYNTH_STR_ENC_VAL',
  ]) {
    assert.equal(serializedSanitized.includes(leak), false, `Must redact ${leak}`);
  }
  assert.ok(serializedSanitized.includes('re_ok'));

  // 10. End-to-end Webhook POST preserving Svix raw-body check & DB sanitisation
  await connectToDatabase();
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  assert.ok(webhookSecret, 'RESEND_WEBHOOK_SECRET required for SEC-M4 webhook test');

  const emailLogId = `re_m4_${crypto.randomBytes(6).toString('hex')}`;
  const svixId = `msg_m4_${crypto.randomBytes(6).toString('hex')}`;
  const createdLogIds: string[] = [];
  const createdEventIds: string[] = [];

  try {
    const seededLog = await EmailLog.create({
      resendEmailId: emailLogId,
      recipient: `m4.wh.${Date.now()}@example.invalid`,
      sender: 'SOFISAM <onboarding@resend.dev>',
      subject: 'Phase 4.1.1 Webhook Encoded URL Test',
      emailType: 'admin_password_reset',
      status: 'sent',
      events: [],
      eventHistory: [],
    });
    createdLogIds.push(seededLog._id.toString());
    createdEventIds.push(svixId);

    const encodedTarget =
      'https://track.example/c?next=' +
      encodeURIComponent('https://sofisam.example/reset-password?resetToken=SYNTH_WH_ENC_TOKEN&ref=mail');
    const rawBody = JSON.stringify({
      type: 'email.clicked',
      created_at: new Date().toISOString(),
      data: {
        email_id: emailLogId,
        click: { link: encodedTarget },
      },
    });

    const wh = new Webhook(webhookSecret);
    const ts = new Date();
    const sig = wh.sign(svixId, ts, rawBody);
    const tsHeader = String(Math.floor(ts.getTime() / 1000));

    // Mutated body must fail Svix raw verification -> 401
    const tamperedRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': tsHeader,
          'svix-signature': sig,
        },
        body: rawBody.replace('mail', 'tampered'),
      })
    );
    assert.equal(tamperedRes.status, 401);

    // Valid Svix body succeeds and stores zero encoded secret in EmailLog & EmailWebhookEvent
    const whRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': tsHeader,
          'svix-signature': sig,
        },
        body: rawBody,
      })
    );
    assert.equal(whRes.status, 200);

    const [storedLog, storedEvent] = await Promise.all([
      EmailLog.findById(seededLog._id).lean(),
      EmailWebhookEvent.findOne({ eventId: svixId }).lean(),
    ]);
    assert.ok(storedLog && storedEvent);
    const dbSerialized = JSON.stringify({ storedLog, storedEvent });
    assert.equal(dbSerialized.includes('SYNTH_WH_ENC_TOKEN'), false);
    assert.ok(dbSerialized.includes('ref%3Dmail') || dbSerialized.includes('ref=mail'));

    console.log('SEC-M4 SENSITIVE URL & WEBHOOK SANITISATION TESTS PASSED.');
  } finally {
    if (createdLogIds.length > 0) {
      await EmailLog.deleteMany({
        _id: { $in: createdLogIds.map((id) => new mongoose.Types.ObjectId(id)) },
      }).catch(() => {});
    }
    if (createdEventIds.length > 0) {
      await EmailWebhookEvent.deleteMany({ eventId: { $in: createdEventIds } }).catch(() => {});
    }
  }
}

async function runPhase42Tests() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    {
      MAX_WEBHOOK_OBJECT_DEPTH,
      sanitizeSensitiveUrl,
      sanitizeWebhookPayload,
    },
    { getRateLimitKey, clearRateLimit },
    { POST: loginPost },
    { POST: registerPost },
    { POST: publicContactPost },
    { POST: publicPrivatePost },
    { POST: publicNewsletterPost },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/lib/tokens'),
    import('@/lib/rateLimit'),
    import('@/app/api/admin/login/route'),
    import('@/app/api/admin/register/route'),
    import('@/app/api/public/enquiries/contact/route'),
    import('@/app/api/public/enquiries/private/route'),
    import('@/app/api/public/newsletter/route'),
  ]);

  // ===========================================================================
  // 1. F-L1: Bare Key-Value Sanitisation Tests
  // ===========================================================================
  assert.equal(sanitizeSensitiveUrl('token=SYNTH_KV_1'), '');
  assert.equal(sanitizeSensitiveUrl('token=SYNTH_KV_2&a=1'), 'a=1');
  assert.equal(sanitizeSensitiveUrl('a=1&token=SYNTH_KV_3'), 'a=1');
  assert.equal(sanitizeSensitiveUrl('  a=1&Token=SYNTH_KV_4&b=2  '), 'a=1&b=2');

  const multiBare = sanitizeSensitiveUrl(
    'token=V1&access_token=V2&refresh_token=V3&resetToken=V4&invitationToken=V5&password=V6&secret=V7&authorization=Bearer_V8&api_key=V9&code=V10&safeParam=keepMe'
  );
  for (const val of ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9', 'V10']) {
    assert.equal(multiBare.includes(val), false, `Bare value ${val} must be stripped`);
  }
  assert.equal(multiBare, 'safeParam=keepMe');

  assert.equal(sanitizeSensitiveUrl('token=&a=1'), 'a=1');
  assert.equal(sanitizeSensitiveUrl('token='), '');
  assert.equal(sanitizeSensitiveUrl('a=1&token=ENC%2BVAL%3D&b=2'), 'a=1&b=2');

  const bareMalformed = sanitizeSensitiveUrl('a=1&token=SYNTH_BAD_SEC&bad=%ZZ');
  assert.equal(bareMalformed.includes('SYNTH_BAD_SEC'), false);
  assert.ok(bareMalformed.includes('a=1'));

  // Ordinary text remains untouched
  assert.equal(sanitizeSensitiveUrl('Hello from SOFISAM advisory'), 'Hello from SOFISAM advisory');
  assert.equal(sanitizeSensitiveUrl('Status: verified on 2026-12-28'), 'Status: verified on 2026-12-28');
  assert.equal(sanitizeSensitiveUrl('a=1&b=2'), 'a=1&b=2');

  // Existing HTTPS, nested, and wrapped tracking URLs continue working
  assert.equal(
    sanitizeSensitiveUrl('https://sofisam.com/accept?token=SYNTH_HTTPS&tab=1'),
    'https://sofisam.com/accept?tab=1'
  );
  assert.equal(
    sanitizeSensitiveUrl(
      'https://track.example/CL0/' +
        encodeURIComponent('https://sofisam.example/reset?resetToken=SYNTH_CL0&v=1') +
        '/1'
    ).includes('SYNTH_CL0'),
    false
  );

  // ===========================================================================
  // 2. F-L2: Bounded Webhook Object Recursion & Circular Reference Tests
  // ===========================================================================
  const shallowClean = sanitizeWebhookPayload({ event: 'email.delivered', count: 1 }) as Record<
    string,
    unknown
  >;
  assert.deepEqual(shallowClean, { event: 'email.delivered', count: 1 });

  const mixedNested = sanitizeWebhookPayload({
    meta: { info: 'safe', api_key: 'STRIP_ME' },
    items: [
      { label: 'ok', url: 'https://sofisam.example/accept?token=STRIP_ARR_1&x=9' },
      ['password=STRIP_ARR_2&y=2', { secret: 'STRIP_DEEP_KEY', keep: true }],
    ],
  }) as Record<string, unknown>;
  const mixedJson = JSON.stringify(mixedNested);
  for (const leaked of ['STRIP_ME', 'STRIP_ARR_1', 'STRIP_ARR_2', 'STRIP_DEEP_KEY']) {
    assert.equal(mixedJson.includes(leaked), false);
  }
  assert.ok(mixedJson.includes('keep'));
  assert.ok(mixedJson.includes('x=9'));

  // Build object exactly at MAX_WEBHOOK_OBJECT_DEPTH and deeper beyond limit
  const atMax: Record<string, unknown> = { ok: 'within-limit', token: 'AT_MAX_SECRET' };
  let cursorMax = atMax;
  for (let i = 0; i < MAX_WEBHOOK_OBJECT_DEPTH; i++) {
    cursorMax = { nested: cursorMax };
  }
  const atMaxClean = sanitizeWebhookPayload(cursorMax);
  const atMaxJson = JSON.stringify(atMaxClean);
  assert.equal(atMaxJson.includes('AT_MAX_SECRET'), false);
  assert.ok(atMaxJson.includes('within-limit'));

  const beyondMax: Record<string, unknown> = { secret: 'BEYOND_SECRET', rawUrl: 'https://a.com?token=BEYOND_TOK' };
  let cursorBeyond = beyondMax;
  for (let i = 0; i <= MAX_WEBHOOK_OBJECT_DEPTH + 4; i++) {
    cursorBeyond = { deep: cursorBeyond };
  }
  const beyondClean = sanitizeWebhookPayload(cursorBeyond);
  const beyondJson = JSON.stringify(beyondClean);
  assert.equal(beyondJson.includes('BEYOND_SECRET'), false);
  assert.equal(beyondJson.includes('BEYOND_TOK'), false);
  assert.ok(beyondJson.includes('[REDACTED]'), 'Beyond-depth subtree must fail closed');

  // Circular reference handling without stack overflow
  const circularObj: Record<string, unknown> = { safe: 'yes', token: 'CIRCULAR_SECRET' };
  circularObj.self = circularObj;
  const circularClean = sanitizeWebhookPayload(circularObj) as Record<string, unknown>;
  assert.equal(circularClean.safe, 'yes');
  assert.equal('token' in circularClean, false);
  assert.equal(circularClean.self, '[REDACTED_CIRCULAR]');

  // ===========================================================================
  // 3. F-L3: Consistent Malformed JSON Handling (400 vs Genuine 503/500)
  // ===========================================================================
  await connectToDatabase();
  const testIp = '198.51.100.142';
  const makeRawPost = (
    url: string,
    rawBody: string,
    origin = 'http://localhost:3000',
    ip = testIp
  ) =>
    new NextRequest(url, {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin,
        'content-type': 'application/json',
        'x-real-ip': ip,
      },
      body: rawBody,
    });

  const malformedCases = ['{invalid-json', '', 'null', '[]', '"string-literal"', '123'];

  try {
    // Login & Public routes reject malformed/empty/null/wrong-type JSON with 400
    for (const badRaw of malformedCases) {
      assert.equal(
        (await loginPost(makeRawPost('http://localhost:3000/api/admin/login', badRaw))).status,
        400
      );
      assert.equal(
        (
          await publicContactPost(
            makeRawPost(
              'http://localhost:3000/api/public/enquiries/contact',
              badRaw,
              'https://sofisam-seven.vercel.app'
            )
          )
        ).status,
        400
      );
      assert.equal(
        (
          await publicPrivatePost(
            makeRawPost(
              'http://localhost:3000/api/public/enquiries/private',
              badRaw,
              'https://sofisam-seven.vercel.app'
            )
          )
        ).status,
        400
      );
      assert.equal(
        (
          await publicNewsletterPost(
            makeRawPost(
              'http://localhost:3000/api/public/newsletter',
              badRaw,
              'https://sofisam-seven.vercel.app'
            )
          )
        ).status,
        400
      );
    }

    // Register malformed JSON test with stubbed non-existing Superadmin check (read-only safe)
    const origRegEnabled = process.env.ADMIN_REGISTRATION_ENABLED;
    const origAdminFindOne = Admin.findOne;
    process.env.ADMIN_REGISTRATION_ENABLED = 'true';
    (Admin as unknown as { findOne: () => { select: () => { lean: () => Promise<null> } } }).findOne =
      () => ({ select: () => ({ lean: async () => null }) });
    try {
      for (const badRaw of ['{bad', '', 'null', '[]']) {
        const regBad = await registerPost(
          makeRawPost('http://localhost:3000/api/admin/register', badRaw)
        );
        assert.equal(regBad.status, 400);
      }
      // Missing / invalid fields on valid JSON -> 400
      const regInvalidFields = await registerPost(
        makeRawPost(
          'http://localhost:3000/api/admin/register',
          JSON.stringify({ name: 'A', email: 'not-email' })
        )
      );
      assert.equal(regInvalidFields.status, 400);
    } finally {
      process.env.ADMIN_REGISTRATION_ENABLED = origRegEnabled;
      (Admin as unknown as { findOne: typeof Admin.findOne }).findOne = origAdminFindOne;
      await clearRateLimit(getRateLimitKey('adminRegister', testIp)).catch(() => {});
    }

    // Missing required fields / invalid field values on login & public routes -> 400
    assert.equal(
      (
        await loginPost(
          makeRawPost(
            'http://localhost:3000/api/admin/login',
            JSON.stringify({ email: 'bad-email', password: '1' })
          )
        )
      ).status,
      400
    );
    assert.equal(
      (
        await publicNewsletterPost(
          makeRawPost(
            'http://localhost:3000/api/public/newsletter',
            JSON.stringify({ email: 'bad-email' }),
            'https://sofisam-seven.vercel.app'
          )
        )
      ).status,
      400
    );

    // Unexpected DB failure still surfaces cleanly (503) instead of masquerading as 400
    const origUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = '';
    await mongoose.disconnect().catch(() => {});
    try {
      const dbDownLogin = await loginPost(
        makeRawPost('http://localhost:3000/api/admin/login', '{bad')
      );
      assert.equal(dbDownLogin.status, 503);
      const dbDownContact = await publicContactPost(
        makeRawPost(
          'http://localhost:3000/api/public/enquiries/contact',
          '{bad',
          'https://sofisam-seven.vercel.app'
        )
      );
      assert.equal(dbDownContact.status, 503);
    } finally {
      process.env.MONGODB_URI = origUri;
      await connectToDatabase();
    }

    console.log('PHASE 4.2 HARDENING TESTS (F-L1, F-L2, F-L3) PASSED.');
  } finally {
    await Promise.all([
      clearRateLimit(getRateLimitKey('adminLogin', testIp)).catch(() => {}),
      clearRateLimit(getRateLimitKey('publicContact', testIp)).catch(() => {}),
      clearRateLimit(getRateLimitKey('publicPrivateEnquiry', testIp)).catch(() => {}),
      clearRateLimit(getRateLimitKey('publicNewsletter', testIp)).catch(() => {}),
    ]);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const runM3 = args.size === 0 || args.has('--sec-m3');
  const runM4 = args.size === 0 || args.has('--sec-m4');
  const runP42 = args.size === 0 || args.has('--phase42');

  try {
    if (runM3) {
      await runSecM3Tests();
    }
    if (runM4) {
      await runSecM4Tests();
    }
    if (runP42) {
      await runPhase42Tests();
    }
    console.log('ALL PHASE 4.1.1 & 4.2 HARDENING TESTS PASSED.');
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch((err) => {
  console.error('PHASE 4.1.1 / 4.2 TEST FAILURE:', err);
  process.exit(1);
});
