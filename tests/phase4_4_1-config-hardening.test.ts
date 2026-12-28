import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import dotenv from 'dotenv';
import { SignJWT } from 'jose';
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

const SESSION_COOKIE_NAME = 'sofisam_admin_session';
const TEST_JWT_SECRET = 'valid-synthetic-signing-secret-123456';

function restoreEnv(name: string, originalValue: string | undefined): void {
  if (originalValue === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = originalValue;
  }
}

function getEnvFileValue(content: string, targetKey: string): string | undefined {
  let matched: string | undefined;
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === targetKey) {
      matched = trimmed
        .slice(eqIndex + 1)
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return matched;
}

async function main() {
  const [
    { default: connectToDatabase },
    { default: Admin },
    { signSessionToken },
    {
      getValidatedJwtSecret,
      isConfiguredResendApiKey,
      isConfiguredResendWebhookSecret,
    },
    { isLocalLoginRateLimitDisabled },
    { getAllowedOrigins, getCorsHeaders, handleCorsPreflight },
    { getResendClient },
    { middleware },
    { GET: emailHealthGet },
    { POST: resendWebhookPost },
    { POST: publicContactPost, OPTIONS: publicContactOptions },
    { POST: publicPrivatePost },
    { POST: publicNewsletterPost },
  ] = await Promise.all([
    import('@/lib/mongodb'),
    import('@/models/Admin'),
    import('@/lib/auth'),
    import('@/lib/env-validation'),
    import('@/lib/rateLimit'),
    import('@/lib/cors'),
    import('@/lib/email'),
    import('@/middleware'),
    import('@/app/api/admin/emails/health/route'),
    import('@/app/api/webhooks/resend/route'),
    import('@/app/api/public/enquiries/contact/route'),
    import('@/app/api/public/enquiries/private/route'),
    import('@/app/api/public/newsletter/route'),
  ]);

  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origVercelEnv = process.env.VERCEL_ENV;
  const origDisableBypass = process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT;
  const origJwtSecret = process.env.JWT_SECRET;
  const origResendKey = process.env.RESEND_API_KEY;
  const origWebhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  const origNextPublicAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const origFrontendUrl = process.env.FRONTEND_URL;

  try {
    // =========================================================================
    // 1. CONF-L1: Local login rate-limit bypass cleanup & production guards
    // =========================================================================
    const envLocalPath = path.resolve(process.cwd(), '.env.local');
    if (fs.existsSync(envLocalPath)) {
      const envLocalContent = fs.readFileSync(envLocalPath, 'utf8');
      const bypassValue = getEnvFileValue(envLocalContent, 'DISABLE_LOCAL_LOGIN_RATE_LIMIT');
      assert.notEqual(
        bypassValue?.toLowerCase(),
        'true',
        '.env.local must not leave DISABLE_LOCAL_LOGIN_RATE_LIMIT=true enabled'
      );
    }

    // Exercise parser behavior with whitespace, comments, and explicit false vs true
    assert.equal(
      getEnvFileValue('# DISABLE_LOCAL_LOGIN_RATE_LIMIT=true\nFOO=bar\n', 'DISABLE_LOCAL_LOGIN_RATE_LIMIT'),
      undefined
    );
    assert.equal(
      getEnvFileValue('  DISABLE_LOCAL_LOGIN_RATE_LIMIT = false  \n', 'DISABLE_LOCAL_LOGIN_RATE_LIMIT'),
      'false'
    );

    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    assert.equal(isLocalLoginRateLimitDisabled(), false);

    process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT = 'false';
    assert.equal(isLocalLoginRateLimitDisabled(), false);

    process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT = 'true';
    assert.equal(isLocalLoginRateLimitDisabled(), true);

    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    assert.equal(isLocalLoginRateLimitDisabled(), false);

    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.VERCEL = '1';
    assert.equal(isLocalLoginRateLimitDisabled(), false);
    delete process.env.VERCEL;

    process.env.VERCEL_ENV = 'preview';
    assert.equal(isLocalLoginRateLimitDisabled(), false);

    process.env.VERCEL_ENV = 'production';
    assert.equal(isLocalLoginRateLimitDisabled(), false);
    delete process.env.VERCEL_ENV;
    delete process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT;

    // =========================================================================
    // 2. CONF-L2: JWT placeholder & missing secret validation in middleware
    // =========================================================================
    assert.equal(getValidatedJwtSecret(undefined), null);
    assert.equal(getValidatedJwtSecret(''), null);
    assert.equal(getValidatedJwtSecret('   '), null);
    assert.equal(
      getValidatedJwtSecret('REPLACE_WITH_A_LONG_RANDOM_SECRET_AT_LEAST_32_CHARACTERS'),
      null
    );
    assert.equal(getValidatedJwtSecret('replace_with_lowercase_secret'), null);
    assert.equal(getValidatedJwtSecret('My_Replace_With_Mixed_Secret'), null);
    assert.ok(getValidatedJwtSecret('valid-synthetic-signing-secret-123456') !== null);

    const placeholderSecret = 'REPLACE_WITH_A_LONG_RANDOM_SECRET_AT_LEAST_32_CHARACTERS';
    const placeholderJwt = await new SignJWT({
      adminId: new mongoose.Types.ObjectId().toString(),
      email: 'mw-test@example.invalid',
      name: 'MW Test',
      role: 'admin',
      tokenVersion: 0,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(placeholderSecret));

    // Missing secret -> middleware fails closed
    delete process.env.JWT_SECRET;
    const missingSecretMw = await middleware(
      new NextRequest('http://localhost:3000/dashboard', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${placeholderJwt}` },
      })
    );
    assert.equal(missingSecretMw.status, 307);

    // Placeholder secret -> middleware fails closed even if JWT was signed with placeholder
    process.env.JWT_SECRET = placeholderSecret;
    const placeholderMw = await middleware(
      new NextRequest('http://localhost:3000/dashboard', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${placeholderJwt}` },
      })
    );
    assert.equal(placeholderMw.status, 307);

    process.env.JWT_SECRET = 'replace_with_lowercase_secret';
    const lowerPlaceholderMw = await middleware(
      new NextRequest('http://localhost:3000/emails', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${placeholderJwt}` },
      })
    );
    assert.equal(lowerPlaceholderMw.status, 307);

    // Valid synthetic secret satisfies application validation & HS256 middleware verification
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const validJwt = await signSessionToken({
      adminId: new mongoose.Types.ObjectId().toString(),
      email: 'mw-valid@example.invalid',
      name: 'MW Valid',
      role: 'admin',
      tokenVersion: 0,
    });
    const validMw = await middleware(
      new NextRequest('http://localhost:3000/dashboard', {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${validJwt}` },
      })
    );
    assert.equal(validMw.status, 200);

    // =========================================================================
    // 3. CONF-L3: Resend API key & webhook placeholder validation
    // =========================================================================
    for (const badApiKey of [undefined, '', '  ', 'REPLACE_WITH_KEY', 're_your_resend_api_key_here']) {
      assert.equal(isConfiguredResendApiKey(badApiKey), false);
      if (badApiKey === undefined) {
        delete process.env.RESEND_API_KEY;
      } else {
        process.env.RESEND_API_KEY = badApiKey;
      }
      assert.equal(getResendClient(), null);
    }
    assert.equal(isConfiguredResendApiKey('re_synthetic_valid_key_123456'), true);

    for (const badWebhookSecret of [
      undefined,
      '',
      '   ',
      'REPLACE_WITH_WEBHOOK_SECRET',
      'replace_with_lowercase',
      'whsec_your_webhook_signing_secret_here',
      'WHSEC_YOUR_PLACEHOLDER',
    ]) {
      assert.equal(isConfiguredResendWebhookSecret(badWebhookSecret), false);
      if (badWebhookSecret === undefined) {
        delete process.env.RESEND_WEBHOOK_SECRET;
      } else {
        process.env.RESEND_WEBHOOK_SECRET = badWebhookSecret;
      }
      const whRes = await resendWebhookPost(
        new NextRequest('http://localhost:3000/api/webhooks/resend', {
          method: 'POST',
          headers: {
            'svix-id': 'msg_test',
            'svix-timestamp': String(Math.floor(Date.now() / 1000)),
            'svix-signature': 'v1,invalid',
          },
          body: '{}',
        })
      );
      assert.equal(whRes.status, 500, 'Placeholder/missing webhook secret must fail configuration check');
    }

    // Valid-format synthetic webhook secret continues into Svix cryptographic signature check (401)
    const syntheticWebhookSecret = 'whsec_c3ludGhldGljX3Rlc3Rfc2VjcmV0X2Zvcl9wNDQxbA==';
    process.env.RESEND_WEBHOOK_SECRET = syntheticWebhookSecret;
    const badSigRes = await resendWebhookPost(
      new NextRequest('http://localhost:3000/api/webhooks/resend', {
        method: 'POST',
        headers: {
          'svix-id': 'msg_test_sig',
          'svix-timestamp': String(Math.floor(Date.now() / 1000)),
          'svix-signature': 'v1,invalid',
        },
        body: '{}',
      })
    );
    assert.equal(badSigRes.status, 401);

    // /api/admin/emails/health integration using existing read-only Superadmin lookup
    await connectToDatabase();
    const superAdmin = await Admin.findOne({ role: 'super_admin', isActive: true })
      .select('_id email name role tokenVersion')
      .lean();
    assert.ok(superAdmin, 'Existing super_admin account required for emails/health RBAC check');

    const superToken = await signSessionToken({
      adminId: superAdmin._id.toString(),
      email: superAdmin.email,
      name: superAdmin.name,
      role: 'super_admin',
      tokenVersion: superAdmin.tokenVersion,
    });
    activeCookies.set(SESSION_COOKIE_NAME, superToken);

    process.env.RESEND_API_KEY = 're_your_resend_api_key_here';
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_your_webhook_signing_secret_here';
    const healthPlaceholderRes = await emailHealthGet();
    assert.equal(healthPlaceholderRes.status, 200);
    const healthPlaceholderJson = await healthPlaceholderRes.json();
    assert.equal(healthPlaceholderJson.data.resendConfigured, false);
    assert.equal(healthPlaceholderJson.data.webhookConfigured, false);
    assert.equal(healthPlaceholderJson.data.webhookStatus, 'not_configured');
    assert.equal(
      JSON.stringify(healthPlaceholderJson).includes('whsec_your_'),
      false,
      'Health endpoint must never expose webhook secret'
    );

    process.env.RESEND_API_KEY = 're_synthetic_valid_key_123456';
    process.env.RESEND_WEBHOOK_SECRET = syntheticWebhookSecret;
    const healthConfiguredRes = await emailHealthGet();
    assert.equal(healthConfiguredRes.status, 200);
    const healthConfiguredJson = await healthConfiguredRes.json();
    assert.equal(healthConfiguredJson.data.resendConfigured, true);
    assert.equal(healthConfiguredJson.data.webhookConfigured, true);
    assert.equal(
      JSON.stringify(healthConfiguredJson).includes(syntheticWebhookSecret),
      false,
      'Health endpoint must never expose webhook secret'
    );

    // =========================================================================
    // 4. CONF-L4: Production CORS localhost restrictions
    // =========================================================================
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.FRONTEND_URL = 'https://sofisam-seven.vercel.app';

    assert.ok(getAllowedOrigins().includes('http://localhost:3000'));
    assert.ok(getAllowedOrigins().includes('http://localhost:3001'));
    assert.equal(
      getCorsHeaders('http://localhost:3000')['Access-Control-Allow-Origin'],
      'http://localhost:3000'
    );
    assert.equal(
      getCorsHeaders('http://localhost:3001')['Access-Control-Allow-Origin'],
      'http://localhost:3001'
    );

    // Switch to production -> localhost must be excluded even if NEXT_PUBLIC_APP_URL was localhost
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const prodOrigins = getAllowedOrigins();
    assert.equal(prodOrigins.includes('http://localhost:3000'), false);
    assert.equal(prodOrigins.includes('http://localhost:3001'), false);
    assert.ok(prodOrigins.includes('https://sofisam-seven.vercel.app'));
    assert.ok(prodOrigins.includes('https://www.sofisam.com'));
    assert.ok(prodOrigins.includes('https://sofisam.com'));

    const prodLocalhostHeaders = getCorsHeaders('http://localhost:3000');
    assert.notEqual(prodLocalhostHeaders['Access-Control-Allow-Origin'], 'http://localhost:3000');
    assert.notEqual(prodLocalhostHeaders['Access-Control-Allow-Origin'], '*');
    assert.equal(prodLocalhostHeaders['Access-Control-Allow-Methods'], 'POST, OPTIONS');
    assert.equal(prodLocalhostHeaders['Vary'], 'Origin');
    assert.equal(prodLocalhostHeaders['Access-Control-Allow-Credentials'], undefined);

    const prodLocalhost3001Headers = getCorsHeaders('http://localhost:3001');
    assert.notEqual(prodLocalhost3001Headers['Access-Control-Allow-Origin'], 'http://localhost:3001');

    const prodApprovedHeaders = getCorsHeaders('https://www.sofisam.com');
    assert.equal(prodApprovedHeaders['Access-Control-Allow-Origin'], 'https://www.sofisam.com');

    const prodEvilHeaders = getCorsHeaders('https://evil.attacker.invalid');
    assert.notEqual(prodEvilHeaders['Access-Control-Allow-Origin'], 'https://evil.attacker.invalid');
    assert.notEqual(prodEvilHeaders['Access-Control-Allow-Origin'], '*');

    const missingOriginHeaders = getCorsHeaders(null);
    assert.equal(missingOriginHeaders['Access-Control-Allow-Origin'], 'https://sofisam-seven.vercel.app');
    assert.equal(missingOriginHeaders['Access-Control-Allow-Credentials'], undefined);

    const preflightLocalProd = handleCorsPreflight('http://localhost:3000');
    assert.equal(preflightLocalProd.status, 204);
    assert.notEqual(preflightLocalProd.headers.get('Access-Control-Allow-Origin'), 'http://localhost:3000');
    assert.equal(preflightLocalProd.headers.get('Access-Control-Allow-Credentials'), null);

    // Public route OPTIONS & invalid-payload POST in production mode reflect production CORS policy
    const contactOptionsProd = await publicContactOptions(
      new NextRequest('https://api.sofisam.example/api/public/enquiries/contact', {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      })
    );
    assert.equal(contactOptionsProd.status, 204);
    assert.notEqual(
      contactOptionsProd.headers.get('access-control-allow-origin'),
      'http://localhost:3000'
    );

    const contactBadOriginPost = await publicContactPost(
      new NextRequest('https://api.sofisam.example/api/public/enquiries/contact', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-real-ip': '198.51.100.244',
        },
        body: '{bad',
      })
    );
    assert.equal(contactBadOriginPost.status, 400);
    assert.notEqual(
      contactBadOriginPost.headers.get('access-control-allow-origin'),
      'http://localhost:3000'
    );

    const privateAllowedPost = await publicPrivatePost(
      new NextRequest('https://api.sofisam.example/api/public/enquiries/private', {
        method: 'POST',
        headers: {
          origin: 'https://www.sofisam.com',
          'content-type': 'application/json',
          'x-real-ip': '198.51.100.244',
        },
        body: '{bad',
      })
    );
    assert.equal(privateAllowedPost.status, 400);
    assert.equal(privateAllowedPost.headers.get('access-control-allow-origin'), 'https://www.sofisam.com');

    const newsletterAllowedPost = await publicNewsletterPost(
      new NextRequest('https://api.sofisam.example/api/public/newsletter', {
        method: 'POST',
        headers: {
          origin: 'https://sofisam.com',
          'content-type': 'application/json',
          'x-real-ip': '198.51.100.244',
        },
        body: '{bad',
      })
    );
    assert.equal(newsletterAllowedPost.status, 400);
    assert.equal(newsletterAllowedPost.headers.get('access-control-allow-origin'), 'https://sofisam.com');

    console.log('ALL PHASE 4.4.1 PRODUCTION CONFIGURATION HARDENING TESTS PASSED.');
  } finally {
    try {
      activeCookies.clear();
    } finally {
      restoreEnv('NODE_ENV', origNodeEnv);
      restoreEnv('VERCEL', origVercel);
      restoreEnv('VERCEL_ENV', origVercelEnv);
      restoreEnv('DISABLE_LOCAL_LOGIN_RATE_LIMIT', origDisableBypass);
      restoreEnv('JWT_SECRET', origJwtSecret);
      restoreEnv('RESEND_API_KEY', origResendKey);
      restoreEnv('RESEND_WEBHOOK_SECRET', origWebhookSecret);
      restoreEnv('NEXT_PUBLIC_APP_URL', origNextPublicAppUrl);
      restoreEnv('FRONTEND_URL', origFrontendUrl);
      await mongoose.disconnect().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('PHASE 4.4.1 TEST FAILURE:', err);
  process.exit(1);
});
