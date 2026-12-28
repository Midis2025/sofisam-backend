import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminInvitation from '@/models/AdminInvitation';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import {
  generateSecureToken,
  getAppBaseUrl,
  getInvitationExpiryMs,
} from '@/lib/tokens';
import { sendAdminInvitationEmail } from '@/lib/email';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/admin/users/invitations/[id]/resend
 * Generates a fresh tokenHash and expiry for a pending invitation (superseding
 * the prior link) and dispatches a reminder email. Restricted to Superadmin.
 */
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const superAdmin = await requireSuperAdmin();

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid invitation ID.' }, { status: 400 });
    }

    const RESEND_COOLDOWN_MS = 60 * 1000;

    await connectToDatabase();

    const existing = await AdminInvitation.findById(id).select('-tokenHash').lean();
    if (!existing) {
      return NextResponse.json({ error: 'Invitation not found.' }, { status: 404 });
    }

    const now = new Date();
    if (existing.status !== 'pending') {
      return NextResponse.json(
        { error: `Only pending invitations can be resent (current status: ${existing.status}).` },
        { status: 409 }
      );
    }

    if (new Date(existing.expiresAt) <= now) {
      await AdminInvitation.updateOne(
        { _id: id, status: 'pending' },
        { $set: { status: 'expired' } }
      );
      return NextResponse.json(
        { error: 'Only pending invitations can be resent (current status: expired).' },
        { status: 409 }
      );
    }

    const parsedLastSent = existing.lastSentAt ? new Date(existing.lastSentAt) : null;
    const hasValidLastSent = Boolean(parsedLastSent && !Number.isNaN(parsedLastSent.getTime()));

    if (hasValidLastSent && parsedLastSent) {
      const elapsedMs = now.getTime() - parsedLastSent.getTime();
      if (elapsedMs < RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - elapsedMs) / 1000));
        return NextResponse.json(
          {
            error: `Please wait ${retryAfterSeconds} seconds before resending this invitation.`,
            retryAfterSeconds,
          },
          {
            status: 429,
            headers: { 'Retry-After': String(retryAfterSeconds) },
          }
        );
      }
    }

    const existingAdmin = await Admin.findOne({ email: existing.email }).select('_id').lean();
    if (existingAdmin) {
      return NextResponse.json(
        { error: 'An administrator account already exists for this email address.' },
        { status: 409 }
      );
    }

    const { rawToken, tokenHash } = generateSecureToken();
    const expiresAt = new Date(Date.now() + getInvitationExpiryMs());
    const rawResendCount = existing.resendCount;
    const normalizedResendCount =
      typeof rawResendCount === 'number' && Number.isFinite(rawResendCount) && rawResendCount >= 0
        ? rawResendCount
        : 0;
    const nextResendCount = normalizedResendCount + 1;
    const cooldownCutoff = new Date(now.getTime() - RESEND_COOLDOWN_MS);

    // Handle legacy/null/missing resendCount cleanly without failing $inc on BSON null
    const resendCountFilter =
      normalizedResendCount === 0
        ? {
            $or: [
              { resendCount: 0 },
              { resendCount: null },
              { resendCount: { $exists: false } },
            ],
          }
        : { resendCount: normalizedResendCount };

    // Handle legacy/null/missing lastSentAt cleanly; once the winning request writes
    // `lastSentAt: now`, concurrent losers immediately fail both this clause and resendCountFilter
    const lastSentFilter = hasValidLastSent
      ? { lastSentAt: { $lte: cooldownCutoff } }
      : {
          $or: [
            { lastSentAt: null },
            { lastSentAt: { $exists: false } },
            { lastSentAt: { $lte: cooldownCutoff } },
          ],
        };

    const updated = await AdminInvitation.findOneAndUpdate(
      {
        _id: id,
        status: 'pending',
        expiresAt: { $gt: now },
        $and: [resendCountFilter, lastSentFilter],
      },
      {
        $set: {
          tokenHash,
          expiresAt,
          lastSentAt: now,
          resendCount: nextResendCount,
        },
      },
      { returnDocument: 'after', select: '-tokenHash -__v' }
    ).lean();

    if (!updated) {
      return NextResponse.json(
        { error: 'Invitation resend conflict: another update already occurred. Please refresh and try again.' },
        { status: 409 }
      );
    }

    const activationUrl = `${getAppBaseUrl()}/accept-invitation?token=${encodeURIComponent(
      rawToken
    )}`;

    const emailDispatch = await sendAdminInvitationEmail({
      recipient: updated.email,
      invitedByName: superAdmin.name,
      activationUrl,
      expiresAt,
      isResend: true,
    });

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: id,
      action: 'ADMIN_INVITATION_RESENT',
      metadata: {
        targetEmail: updated.email,
        resendCount: updated.resendCount,
        expiresAt: expiresAt.toISOString(),
        emailDispatched: emailDispatch.success,
      },
    });

    return NextResponse.json({
      success: true,
      message: emailDispatch.success
        ? `Invitation resent to ${updated.email}.`
        : `Invitation refreshed for ${updated.email}, but email delivery did not complete.`,
      emailSent: emailDispatch.success,
      ...(emailDispatch.success
        ? {}
        : { emailWarning: emailDispatch.error || 'Email service unavailable or sandbox-restricted.' }),
      data: {
        _id: updated._id.toString(),
        email: updated.email,
        role: updated.role,
        status: updated.status,
        invitedBy: updated.invitedBy.toString(),
        resendCount: updated.resendCount,
        lastSentAt: new Date(updated.lastSentAt).toISOString(),
        expiresAt: new Date(updated.expiresAt).toISOString(),
        createdAt: new Date(updated.createdAt).toISOString(),
      },
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error resending admin invitation:', error);
    return NextResponse.json(
      { error: 'Failed to resend administrator invitation.' },
      { status: 500 }
    );
  }
}
