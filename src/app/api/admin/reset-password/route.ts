import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminPasswordReset from '@/models/AdminPasswordReset';
import { updateAdminPasswordWithInvalidation } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { completePasswordResetSchema } from '@/lib/validation';
import { hashToken } from '@/lib/tokens';
import { scheduleBackgroundTask } from '@/lib/background';
import {
  checkRateLimit,
  clearRateLimit,
  getClientIp,
  getRateLimitKey,
  recordFailedAttempt,
} from '@/lib/rateLimit';
import { sendPasswordChangedConfirmationEmail } from '@/lib/email';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

class ResetFlowError extends Error {
  status: number;
  shouldRecordRateLimit: boolean;

  constructor(status: number, message: string, shouldRecordRateLimit = false) {
    super(message);
    this.status = status;
    this.shouldRecordRateLimit = shouldRecordRateLimit;
  }
}

/**
 * GET /api/admin/reset-password?token=...
 * Validates whether a password-reset token is unused, unexpired, and belongs
 * to an active administrator without revealing account identity.
 */
export async function GET(request: NextRequest) {
  try {
    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicResetPassword', clientIp);

    try {
      await connectToDatabase();
    } catch (dbErr) {
      console.error('Database connection failed in GET /api/admin/reset-password:', dbErr);
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again later.' },
        { status: 503 }
      );
    }

    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many verification attempts. Please wait before trying again.' },
        { status: 429 }
      );
    }

    const rawToken = request.nextUrl.searchParams.get('token')?.trim() || '';
    if (rawToken.length < 16) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { valid: false, error: 'This password reset link is invalid or has expired.' },
        { status: 400 }
      );
    }

    const tokenHash = hashToken(rawToken);
    const now = new Date();
    const resetRecord = await AdminPasswordReset.findOne({
      tokenHash,
      status: 'pending',
      expiresAt: { $gt: now },
    })
      .select('adminId expiresAt')
      .lean();

    if (!resetRecord) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { valid: false, error: 'This password reset link is invalid or has expired.' },
        { status: 400 }
      );
    }

    const admin = await Admin.findById(resetRecord.adminId).select('isActive').lean();
    if (!admin || !admin.isActive) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { valid: false, error: 'This password reset link is invalid or has expired.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      valid: true,
      expiresAt: new Date(resetRecord.expiresAt).toISOString(),
    });
  } catch (error) {
    console.error('Error validating password reset token:', error);
    return NextResponse.json(
      { valid: false, error: 'Failed to validate reset link.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/reset-password
 * Atomically consumes a single-use password-reset token, updates password hash,
 * sets passwordChangedAt, clears mustChangePassword, and increments tokenVersion
 * to immediately invalidate all prior sessions.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicResetPassword', clientIp);

    try {
      await connectToDatabase();
    } catch (dbErr) {
      console.error('Database connection failed in POST /api/admin/reset-password:', dbErr);
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again later.' },
        { status: 503 }
      );
    }

    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many password reset attempts. Please wait before trying again.' },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = completePasswordResetSchema.safeParse(body);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid password reset input.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { token, password } = parsed.data;
    const tokenHash = hashToken(token);
    const now = new Date();

    // Fast read-only pre-check before expensive bcrypt hashing (does NOT consume token)
    const preCheck = await AdminPasswordReset.findOne({
      tokenHash,
      status: 'pending',
      expiresAt: { $gt: now },
    })
      .select('adminId')
      .lean();

    if (!preCheck) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { error: 'This password reset link is invalid, already used, or has expired.' },
        { status: 400 }
      );
    }

    const preAdmin = await Admin.findById(preCheck.adminId)
      .select('_id isActive')
      .lean();
    if (!preAdmin || !preAdmin.isActive) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { error: 'This password reset link is invalid or has expired.' },
        { status: 400 }
      );
    }

    // Compute CPU-intensive hash outside MongoDB transaction snapshot
    const salt = await bcrypt.genSalt(12);
    const newPasswordHash = await bcrypt.hash(password, salt);

    let resetTarget: { _id: string; email: string; name: string } | null = null;
    const committedAt = new Date();

    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        const txNow = new Date();
        // Atomic single-use token consumption inside transaction
        const consumedReset = await AdminPasswordReset.findOneAndUpdate(
          {
            tokenHash,
            status: 'pending',
            expiresAt: { $gt: txNow },
          },
          {
            $set: {
              status: 'used',
              usedAt: txNow,
            },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!consumedReset) {
          throw new ResetFlowError(
            400,
            'This password reset link is invalid, already used, or has expired.',
            true
          );
        }

        const targetAdmin = await Admin.findById(consumedReset.adminId)
          .select('_id name email isActive')
          .session(dbSession)
          .lean();

        if (!targetAdmin || !targetAdmin.isActive) {
          throw new ResetFlowError(
            400,
            'This password reset link is invalid or has expired.',
            true
          );
        }

        const updated = await updateAdminPasswordWithInvalidation(
          targetAdmin._id.toString(),
          newPasswordHash,
          { mustChangePassword: false, session: dbSession }
        );
        if (!updated) {
          throw new ResetFlowError(500, 'Failed to update administrator password.');
        }

        // Invalidate any remaining pending reset tokens for this account atomically
        await AdminPasswordReset.updateMany(
          {
            adminId: targetAdmin._id,
            status: 'pending',
            _id: { $ne: consumedReset._id },
          },
          { $set: { status: 'invalidated' } },
          { session: dbSession }
        );

        resetTarget = {
          _id: targetAdmin._id.toString(),
          email: targetAdmin.email,
          name: targetAdmin.name,
        };
      });
    } catch (txErr: unknown) {
      if (txErr instanceof ResetFlowError) {
        if (txErr.shouldRecordRateLimit) {
          await recordFailedAttempt(rateLimitKey);
        }
        return NextResponse.json({ error: txErr.message }, { status: txErr.status });
      }
      throw txErr;
    } finally {
      await dbSession.endSession();
    }

    if (!resetTarget) {
      return NextResponse.json(
        { error: 'Failed to update administrator password.' },
        { status: 500 }
      );
    }

    const verifiedTarget = resetTarget as { _id: string; email: string; name: string };

    await clearRateLimit(rateLimitKey);

    await recordAdminActivity({
      actorId: verifiedTarget._id,
      targetId: verifiedTarget._id,
      action: 'ADMIN_PASSWORD_RESET_COMPLETED',
      metadata: {
        email: verifiedTarget.email,
      },
    });

    // Schedule confirmation email outside DB transaction using Next.js after()
    scheduleBackgroundTask('reset-password-confirmation-email', async () => {
      await sendPasswordChangedConfirmationEmail({
        recipient: verifiedTarget.email,
        recipientName: verifiedTarget.name,
        changedAt: committedAt,
      });
    });

    return NextResponse.json({
      success: true,
      message: 'Your password has been reset successfully. Please sign in with your new password.',
    });
  } catch (error) {
    console.error('Error completing password reset:', error);
    return NextResponse.json(
      { error: 'Failed to reset password. Please try again.' },
      { status: 500 }
    );
  }
}
