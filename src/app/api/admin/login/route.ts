import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import { createSession } from '@/lib/auth';
import { loginSchema, safeParseJsonObject } from '@/lib/validation';
import {
  checkRateLimit,
  recordFailedAttempt,
  clearRateLimit,
  isLocalLoginRateLimitDisabled,
  getClientIp,
  getRateLimitKey,
} from '@/lib/rateLimit';
import { verifyAdminCsrf } from '@/lib/csrf';

// Precomputed valid bcrypt (cost 12, matching registration work factor) dummy hash
// used to equalize response timing when the submitted email does not exist.
const DUMMY_PASSWORD_HASH =
  '$2b$12$WnXOav1.CTfou97gEBLj5ejB4MQ4Kn4kOwSQGTbD2ceVAqa/mcQb.';

export async function POST(request: NextRequest) {
  try {
    // 0. CSRF / Origin validation
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    // Determine client IP and namespaced rate-limit key
    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('adminLogin', clientIp);

    // TEMPORARY LOCAL OVERRIDE:
    // Disables login rate-limit checks and failed-attempt tracking locally when
    // DISABLE_LOCAL_LOGIN_RATE_LIMIT=true in .env.local (never active in production).
    // To restore original protection: remove `skipRateLimit` and call checkRateLimit /
    // recordFailedAttempt unconditionally, and remove DISABLE_LOCAL_LOGIN_RATE_LIMIT from .env.local.
    const skipRateLimit = isLocalLoginRateLimitDisabled();

    // 1. Connect to database BEFORE rate-limit check so persistent MongoDB LoginAttempt
    //    records are always evaluated reliably (including on cold starts).
    try {
      await connectToDatabase();
    } catch (dbErr: unknown) {
      console.error('Database connection failed in login route:', dbErr);
      return NextResponse.json(
        {
          error:
            'Database service unavailable. Please ensure MongoDB Atlas connection string is configured in .env.local',
        },
        { status: 503 }
      );
    }

    // 2. Check rate limit
    if (!skipRateLimit) {
      const rateLimit = await checkRateLimit(rateLimitKey);
      if (!rateLimit.allowed) {
        return NextResponse.json(
          {
            error: `Too many login attempts. Access is locked. Please try again in ${rateLimit.retryAfterSeconds} seconds.`,
          },
          {
            status: 429,
            headers: {
              'Retry-After': String(rateLimit.retryAfterSeconds || 60),
            },
          }
        );
      }
    }

    // 3. Parse & validate request body
    const parsedJson = await safeParseJsonObject(
      request,
      'Invalid JSON request payload.'
    );
    if (!parsedJson.success) {
      return NextResponse.json(
        { error: parsedJson.error },
        { status: 400 }
      );
    }

    const validation = loginSchema.safeParse(parsedJson.data);

    if (!validation.success) {
      return NextResponse.json(
        { error: 'Invalid email or password format.' },
        { status: 400 }
      );
    }

    const { email, password } = validation.data;

    // 4 & 5. Find administrator and verify password with bcryptjs.
    // Always execute bcrypt.compare (using dummy hash when user is missing) to
    // mitigate timing-based email enumeration.
    const admin = await Admin.findOne({ email });
    const targetHash = admin?.passwordHash || DUMMY_PASSWORD_HASH;
    const isPasswordValid = await bcrypt.compare(password, targetHash);

    if (!admin || !admin.isActive || !isPasswordValid) {
      if (!skipRateLimit) {
        await recordFailedAttempt(rateLimitKey);
      }
      return NextResponse.json(
        { error: 'Invalid email or password.' },
        { status: 401 }
      );
    }

    // 6. Reset rate limit counter on successful credentials
    await clearRateLimit(rateLimitKey);

    // 7. Update lastLoginAt
    admin.lastLoginAt = new Date();
    await admin.save();

    // 8. Create signed JWT session with HTTP-only cookie
    await createSession({
      _id: admin._id.toString(),
      email: admin.email,
      name: admin.name,
      role: admin.role,
    });

    // 9. Return safe profile
    return NextResponse.json({
      success: true,
      admin: {
        _id: admin._id.toString(),
        email: admin.email,
        name: admin.name,
        role: admin.role,
        mustChangePassword: Boolean(admin.mustChangePassword),
        lastLoginAt: admin.lastLoginAt.toISOString(),
      },
    });
  } catch (err: unknown) {
    console.error('Unexpected error in admin login:', err);
    return NextResponse.json(
      { error: 'An unexpected internal error occurred. Please try again.' },
      { status: 500 }
    );
  }
}
