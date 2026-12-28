import { NextRequest, NextResponse } from 'next/server';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminPasswordReset from '@/models/AdminPasswordReset';
import { verifyAdminCsrf } from '@/lib/csrf';
import { forgotPasswordSchema } from '@/lib/validation';
import {
  generateSecureToken,
  getAppBaseUrl,
  getPasswordResetExpiryMs,
} from '@/lib/tokens';
import { scheduleBackgroundTask } from '@/lib/background';
import { sendPasswordResetEmail } from '@/lib/email';
import {
  checkRateLimit,
  getClientIp,
  getRateLimitKey,
  recordFailedAttempt,
} from '@/lib/rateLimit';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

const GENERIC_SUCCESS_MESSAGE =
  'If an eligible administrator account exists for that email address, password reset instructions have been sent.';

/**
 * POST /api/admin/forgot-password
 * Public password recovery endpoint. Rate limited and CSRF/Origin-protected.
 * Always returns the exact same generic 200 response regardless of whether
 * the email exists, is inactive, or succeeds/fails email delivery.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicForgotPassword', clientIp);

    try {
      await connectToDatabase();
    } catch (dbErr) {
      console.error('Database connection failed in POST /api/admin/forgot-password:', dbErr);
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again later.' },
        { status: 503 }
      );
    }

    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many password recovery requests. Please wait before trying again.' },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = forgotPasswordSchema.safeParse(body);
    if (!parsed.success) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    // Throttle all forgot-password requests per IP (max 5 per 15 min) to prevent spam/flooding
    await recordFailedAttempt(rateLimitKey);

    const { email } = parsed.data;
    const admin = await Admin.findOne({ email })
      .select('_id name email isActive')
      .lean();

    if (admin && admin.isActive) {
      // Invalidate prior unused reset tokens for this account
      await AdminPasswordReset.updateMany(
        { adminId: admin._id, status: 'pending' },
        { $set: { status: 'invalidated' } }
      );

      const { rawToken, tokenHash } = generateSecureToken();
      const expiresAt = new Date(Date.now() + getPasswordResetExpiryMs());

      await AdminPasswordReset.create({
        adminId: admin._id,
        email: admin.email,
        tokenHash,
        status: 'pending',
        expiresAt,
        requestedIp: clientIp,
      });

      const resetUrl = `${getAppBaseUrl()}/reset-password?token=${encodeURIComponent(
        rawToken
      )}`;

      // Schedule reset email via Next.js after() so serverless runtime finishes transmission
      // without leaking existence/delivery timing in the HTTP 200 response
      scheduleBackgroundTask('forgot-password-email', async () => {
        await sendPasswordResetEmail({
          recipient: admin.email,
          recipientName: admin.name,
          resetUrl,
          expiresAt,
        });
      });

      await recordAdminActivity({
        actorId: admin._id.toString(),
        targetId: admin._id.toString(),
        action: 'ADMIN_PASSWORD_RESET_REQUESTED',
        metadata: {
          expiresAt: expiresAt.toISOString(),
        },
      });
    }

    return NextResponse.json({
      success: true,
      message: GENERIC_SUCCESS_MESSAGE,
    });
  } catch (error) {
    console.error('Error in POST /api/admin/forgot-password:', error);
    return NextResponse.json(
      { error: 'An unexpected error occurred. Please try again.' },
      { status: 500 }
    );
  }
}
