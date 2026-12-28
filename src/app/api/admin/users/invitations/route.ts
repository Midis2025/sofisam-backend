import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminInvitation from '@/models/AdminInvitation';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { inviteAdminSchema } from '@/lib/validation';
import {
  generateSecureToken,
  getAppBaseUrl,
  getInvitationExpiryMs,
} from '@/lib/tokens';
import { sendAdminInvitationEmail } from '@/lib/email';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

function formatSafeInvitation(doc: {
  _id: mongoose.Types.ObjectId | string;
  email: string;
  role: 'admin';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  invitedBy:
    | mongoose.Types.ObjectId
    | string
    | { _id?: mongoose.Types.ObjectId; name?: string; email?: string };
  acceptedAdminId?: mongoose.Types.ObjectId | string | null;
  resendCount: number;
  lastSentAt: Date;
  expiresAt: Date;
  acceptedAt?: Date | null;
  revokedAt?: Date | null;
  createdAt: Date;
}) {
  const inviterObj =
    doc.invitedBy && typeof doc.invitedBy === 'object' && '_id' in doc.invitedBy
      ? (doc.invitedBy as { _id?: mongoose.Types.ObjectId; name?: string; email?: string })
      : null;

  return {
    _id: doc._id.toString(),
    email: doc.email,
    role: doc.role,
    status: doc.status,
    invitedBy: inviterObj?._id ? inviterObj._id.toString() : String(doc.invitedBy),
    invitedByName: inviterObj?.name || undefined,
    invitedByEmail: inviterObj?.email || undefined,
    acceptedAdminId: doc.acceptedAdminId ? doc.acceptedAdminId.toString() : null,
    resendCount: doc.resendCount || 0,
    lastSentAt: new Date(doc.lastSentAt).toISOString(),
    expiresAt: new Date(doc.expiresAt).toISOString(),
    acceptedAt: doc.acceptedAt ? new Date(doc.acceptedAt).toISOString() : null,
    revokedAt: doc.revokedAt ? new Date(doc.revokedAt).toISOString() : null,
    createdAt: new Date(doc.createdAt).toISOString(),
  };
}

/**
 * GET /api/admin/users/invitations
 * Lists admin invitations (never returning tokenHash). Restricted to Superadmin.
 */
export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin();
    await connectToDatabase();

    const now = new Date();
    // Mark past-due pending invitations as expired before querying
    await AdminInvitation.updateMany(
      { status: 'pending', expiresAt: { $lte: now } },
      { $set: { status: 'expired' } }
    );

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || 'all';
    const limit = Math.min(
      Math.max(parseInt(searchParams.get('limit') || '25', 10) || 25, 1),
      50
    );

    const filter: Record<string, unknown> = {};
    if (['pending', 'accepted', 'revoked', 'expired'].includes(status)) {
      filter.status = status;
    }

    const [invitations, pendingCount] = await Promise.all([
      AdminInvitation.find(filter)
        .select('-tokenHash -__v')
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate('invitedBy', 'name email')
        .lean(),
      AdminInvitation.countDocuments({ status: 'pending' }),
    ]);

    return NextResponse.json({
      success: true,
      data: invitations.map(formatSafeInvitation),
      metrics: {
        pendingCount,
      },
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error listing admin invitations:', error);
    return NextResponse.json(
      { error: 'Failed to load administrator invitations.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/users/invitations
 * Creates a single-use administrator invitation (`role: 'admin'`) and sends
 * an activation link via Resend. Restricted strictly to Superadmin.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const superAdmin = await requireSuperAdmin();

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid request payload.' }, { status: 400 });
    }

    const rawBody = body as Record<string, unknown>;
    if ('role' in rawBody) {
      return NextResponse.json(
        { error: 'Forbidden: Role assignment cannot be supplied by client requests.' },
        { status: 403 }
      );
    }
    if ('tokenHash' in rawBody || 'invitedBy' in rawBody || 'status' in rawBody) {
      return NextResponse.json(
        { error: 'Invalid request fields provided.' },
        { status: 400 }
      );
    }

    const parsed = inviteAdminSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid email address.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { email } = parsed.data;

    await connectToDatabase();

    // Prevent inviting an already-existing Admin or Superadmin email
    const existingAdmin = await Admin.findOne({ email }).select('_id').lean();
    if (existingAdmin) {
      return NextResponse.json(
        { error: 'An administrator account with this email address already exists.' },
        { status: 409 }
      );
    }

    const now = new Date();
    // Expire any stale pending invitations for this email first
    await AdminInvitation.updateMany(
      { email, status: 'pending', expiresAt: { $lte: now } },
      { $set: { status: 'expired' } }
    );

    // Prevent duplicate active pending invitations
    const existingPending = await AdminInvitation.findOne({
      email,
      status: 'pending',
      expiresAt: { $gt: now },
    })
      .select('_id')
      .lean();

    if (existingPending) {
      return NextResponse.json(
        { error: 'An active pending invitation already exists for this email address.' },
        { status: 409 }
      );
    }

    const { rawToken, tokenHash } = generateSecureToken();
    const expiresAt = new Date(Date.now() + getInvitationExpiryMs());

    const invitation = new AdminInvitation({
      email,
      tokenHash,
      role: 'admin',
      status: 'pending',
      invitedBy: new mongoose.Types.ObjectId(superAdmin._id),
      resendCount: 0,
      lastSentAt: now,
      expiresAt,
    });

    try {
      await invitation.save();
    } catch (saveErr: unknown) {
      const err = saveErr as { code?: number };
      if (err?.code === 11000) {
        return NextResponse.json(
          { error: 'An active pending invitation already exists for this email address.' },
          { status: 409 }
        );
      }
      throw saveErr;
    }

    const activationUrl = `${getAppBaseUrl()}/accept-invitation?token=${encodeURIComponent(
      rawToken
    )}`;

    const emailDispatch = await sendAdminInvitationEmail({
      recipient: email,
      invitedByName: superAdmin.name,
      activationUrl,
      expiresAt,
      isResend: false,
    });

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: invitation._id.toString(),
      action: 'ADMIN_INVITATION_CREATED',
      metadata: {
        targetEmail: email,
        expiresAt: expiresAt.toISOString(),
        emailDispatched: emailDispatch.success,
      },
    });

    return NextResponse.json(
      {
        success: true,
        message: emailDispatch.success
          ? `Invitation sent to ${email}.`
          : `Invitation created for ${email}, but email delivery did not complete.`,
        emailSent: emailDispatch.success,
        ...(emailDispatch.success
          ? {}
          : { emailWarning: emailDispatch.error || 'Email service unavailable or sandbox-restricted.' }),
        data: formatSafeInvitation(invitation),
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error creating admin invitation:', error);
    return NextResponse.json(
      { error: 'Failed to create administrator invitation.' },
      { status: 500 }
    );
  }
}
