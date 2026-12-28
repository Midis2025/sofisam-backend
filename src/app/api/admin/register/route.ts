import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import connectToDatabase, { classifyMongoError } from '@/lib/mongodb';
import Admin from '@/models/Admin';
import { createSession } from '@/lib/auth';
import { registerSuperAdminSchema, safeParseJsonObject } from '@/lib/validation';
import {
  checkRateLimit,
  recordFailedAttempt,
  clearRateLimit,
  getClientIp,
  getRateLimitKey,
} from '@/lib/rateLimit';
import { verifyAdminCsrf } from '@/lib/csrf';

export async function POST(request: NextRequest) {
  try {
    // 0. CSRF / Origin validation
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('adminRegister', clientIp);

    // 1. Verify ADMIN_REGISTRATION_ENABLED flag
    if (process.env.ADMIN_REGISTRATION_ENABLED !== 'true') {
      return NextResponse.json(
        { error: 'Registration is disabled. Please contact your system administrator.' },
        { status: 403 }
      );
    }

    // 2. Connect to database BEFORE rate-limit check so persistent MongoDB records are checked
    try {
      await connectToDatabase();
    } catch (dbErr: unknown) {
      const classified = classifyMongoError(dbErr);
      console.error(`Database connection failed during admin registration [${classified.category}]: ${classified.diagnostic}`);
      return NextResponse.json(
        {
          error:
            'Database connection error. Please verify MongoDB Atlas connectivity and Network Access rules.',
        },
        { status: 503 }
      );
    }

    // 3. Rate limiting on registration attempts (namespaced separately from login)
    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: `Too many registration attempts. Please wait ${rateLimit.retryAfterSeconds} seconds before trying again.`,
        },
        { status: 429 }
      );
    }

    // 4. Ensure no Super Admin exists in MongoDB
    const existingSuperAdmin = await Admin.findOne({ role: 'super_admin' }).select('_id').lean();
    if (existingSuperAdmin) {
      return NextResponse.json(
        { error: 'Super Admin registration is permanently closed. An administrator already exists.' },
        { status: 403 }
      );
    }

    // 5. Parse & Validate request body (Full Name, Email, Password, Confirm Password)
    const parsedJson = await safeParseJsonObject(
      request,
      'Invalid JSON request payload.'
    );
    if (!parsedJson.success) {
      return NextResponse.json({ error: parsedJson.error }, { status: 400 });
    }

    const validation = registerSuperAdminSchema.safeParse(parsedJson.data);

    if (!validation.success) {
      const firstError = validation.error.issues[0]?.message || 'Invalid registration form input.';
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { name, email, password } = validation.data;

    // 6. Check if email is already taken
    const existingEmail = await Admin.findOne({ email }).select('_id').lean();
    if (existingEmail) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { error: 'An account with this email address already exists.' },
        { status: 409 }
      );
    }

    // 7. Hash password using bcrypt (work factor 12)
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(password, salt);

    // 8. Atomic creation with automatic role: "super_admin" (never trusted from client)
    const superAdmin = new Admin({
      name,
      email,
      passwordHash,
      role: 'super_admin',
      isActive: true,
      lastLoginAt: new Date(),
    });

    try {
      await superAdmin.save();
    } catch (saveError: unknown) {
      // Catch MongoDB unique index race condition (E11000)
      const err = saveError as { code?: number };
      if (err.code === 11000) {
        return NextResponse.json(
          { error: 'Super Admin registration is permanently closed. An administrator already exists.' },
          { status: 403 }
        );
      }
      throw saveError;
    }

    // 9. Clear rate limits upon successful registration
    await clearRateLimit(rateLimitKey);

    // 10. Automatically establish authenticated session
    await createSession({
      _id: superAdmin._id.toString(),
      email: superAdmin.email,
      name: superAdmin.name,
      role: 'super_admin',
    });

    // 11. Return safe administrator profile
    return NextResponse.json({
      success: true,
      message: 'Super Admin account provisioned successfully.',
      admin: {
        _id: superAdmin._id.toString(),
        email: superAdmin.email,
        name: superAdmin.name,
        role: 'super_admin',
        lastLoginAt: superAdmin.lastLoginAt?.toISOString(),
      },
    });
  } catch (error: unknown) {
    console.error('Fatal error during Super Admin registration:', error);
    return NextResponse.json(
      { error: 'An unexpected internal error occurred during registration.' },
      { status: 500 }
    );
  }
}
