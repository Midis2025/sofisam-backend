import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminInvitation from '@/models/AdminInvitation';
import { verifyAdminCsrf } from '@/lib/csrf';
import { acceptInvitationSchema } from '@/lib/validation';
import { hashToken } from '@/lib/tokens';
import {
  checkRateLimit,
  clearRateLimit,
  getClientIp,
  getRateLimitKey,
  recordFailedAttempt,
} from '@/lib/rateLimit';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

class InvitationFlowError extends Error {
  status: number;
  shouldRecordRateLimit: boolean;

  constructor(status: number, message: string, shouldRecordRateLimit = false) {
    super(message);
    this.status = status;
    this.shouldRecordRateLimit = shouldRecordRateLimit;
  }
}

/**
 * GET /api/admin/accept-invitation?token=...
 * Validates whether an invitation token is active and unexpired.
 */
export async function GET(request: NextRequest) {
  try {
    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicAdminInvitation', clientIp);

    try {
      await connectToDatabase();
    } catch (dbErr) {
      console.error('Database connection failed in GET /api/admin/accept-invitation:', dbErr);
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
        { valid: false, error: 'Invalid or missing invitation token.' },
        { status: 400 }
      );
    }

    const tokenHash = hashToken(rawToken);
    const invitation = await AdminInvitation.findOne({ tokenHash })
      .select('email status expiresAt')
      .lean();

    const now = new Date();
    if (!invitation) {
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { valid: false, error: 'This invitation link is invalid or has expired.' },
        { status: 400 }
      );
    }

    if (invitation.status !== 'pending' || new Date(invitation.expiresAt) <= now) {
      if (invitation.status === 'pending' && new Date(invitation.expiresAt) <= now) {
        await AdminInvitation.updateOne(
          { _id: invitation._id, status: 'pending' },
          { $set: { status: 'expired' } }
        );
      }
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { valid: false, error: 'This invitation link is invalid, revoked, or has expired.' },
        { status: 400 }
      );
    }

    const existingAdmin = await Admin.findOne({ email: invitation.email }).select('_id').lean();
    if (existingAdmin) {
      return NextResponse.json(
        { valid: false, error: 'An account for this invitation already exists.' },
        { status: 409 }
      );
    }

    return NextResponse.json({
      valid: true,
      email: invitation.email,
      expiresAt: new Date(invitation.expiresAt).toISOString(),
    });
  } catch (error) {
    console.error('Error validating invitation token:', error);
    return NextResponse.json(
      { valid: false, error: 'Failed to validate invitation.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/accept-invitation
 * Atomically consumes a single-use invitation token, creates the `admin` user
 * with bcrypt-hashed password, and logs activation without secrets.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicAdminInvitation', clientIp);

    try {
      await connectToDatabase();
    } catch (dbErr) {
      console.error('Database connection failed in POST /api/admin/accept-invitation:', dbErr);
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again later.' },
        { status: 503 }
      );
    }

    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many activation attempts. Please wait before trying again.' },
        { status: 429 }
      );
    }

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
    if (
      'isActive' in rawBody ||
      'tokenVersion' in rawBody ||
      '_id' in rawBody ||
      'adminId' in rawBody ||
      'createdBy' in rawBody ||
      'invitedBy' in rawBody
    ) {
      return NextResponse.json(
        { error: 'Invalid request fields provided.' },
        { status: 400 }
      );
    }

    const parsed = acceptInvitationSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid activation input.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { token, name, password } = parsed.data;
    const tokenHash = hashToken(token);
    const now = new Date();

    // Fast read-only pre-check before expensive bcrypt hashing (does NOT consume token)
    const preCheck = await AdminInvitation.findOne({ tokenHash })
      .select('_id email status expiresAt')
      .lean();

    if (!preCheck || preCheck.status !== 'pending' || new Date(preCheck.expiresAt) <= now) {
      if (preCheck && preCheck.status === 'pending' && new Date(preCheck.expiresAt) <= now) {
        await AdminInvitation.updateOne(
          { _id: preCheck._id, status: 'pending' },
          { $set: { status: 'expired' } }
        );
      }
      await recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        { error: 'This invitation link is invalid, revoked, already used, or has expired.' },
        { status: 400 }
      );
    }

    const preExistingAdmin = await Admin.findOne({ email: preCheck.email })
      .select('_id')
      .lean();
    if (preExistingAdmin) {
      return NextResponse.json(
        { error: 'An administrator account already exists for this email address.' },
        { status: 409 }
      );
    }

    // Compute CPU-intensive password hash outside MongoDB transaction snapshot
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(password, salt);

    let createdAdminId = '';
    let createdAdminEmail = '';
    let consumedInvitationId = '';
    let invitedById = '';

    const dbSession = await mongoose.startSession();
    try {
      await dbSession.withTransaction(async () => {
        const txNow = new Date();
        const invitation = await AdminInvitation.findOne({ tokenHash })
          .select('_id email status expiresAt invitedBy')
          .session(dbSession)
          .lean();

        if (!invitation || invitation.status !== 'pending' || new Date(invitation.expiresAt) <= txNow) {
          throw new InvitationFlowError(
            400,
            'This invitation link is invalid, revoked, already used, or has expired.',
            true
          );
        }

        const existingAdmin = await Admin.findOne({ email: invitation.email })
          .select('_id')
          .session(dbSession)
          .lean();
        if (existingAdmin) {
          throw new InvitationFlowError(
            409,
            'An administrator account already exists for this email address.'
          );
        }

        // Atomically consume invitation inside transaction
        const consumedInvitation = await AdminInvitation.findOneAndUpdate(
          {
            _id: invitation._id,
            tokenHash,
            status: 'pending',
            expiresAt: { $gt: txNow },
          },
          {
            $set: {
              status: 'accepted',
              acceptedAt: txNow,
            },
          },
          { returnDocument: 'after', session: dbSession }
        ).lean();

        if (!consumedInvitation) {
          throw new InvitationFlowError(
            400,
            'This invitation link is invalid, revoked, already used, or has expired.',
            true
          );
        }

        const newAdmin = new Admin({
          name,
          email: consumedInvitation.email,
          passwordHash,
          role: 'admin',
          isActive: true,
          mustChangePassword: false,
          createdBy: consumedInvitation.invitedBy,
          tokenVersion: 0,
          passwordChangedAt: null,
          lastLoginAt: null,
        });

        await newAdmin.save({ session: dbSession });

        await AdminInvitation.updateOne(
          { _id: consumedInvitation._id },
          { $set: { acceptedAdminId: newAdmin._id } },
          { session: dbSession }
        );

        createdAdminId = newAdmin._id.toString();
        createdAdminEmail = newAdmin.email;
        consumedInvitationId = consumedInvitation._id.toString();
        invitedById = consumedInvitation.invitedBy.toString();
      });
    } catch (txErr: unknown) {
      if (txErr instanceof InvitationFlowError) {
        if (txErr.shouldRecordRateLimit) {
          await recordFailedAttempt(rateLimitKey);
        }
        return NextResponse.json({ error: txErr.message }, { status: txErr.status });
      }
      const mongoErr = txErr as { code?: number };
      if (mongoErr?.code === 11000) {
        return NextResponse.json(
          { error: 'An administrator account already exists for this email address.' },
          { status: 409 }
        );
      }
      throw txErr;
    } finally {
      await dbSession.endSession();
    }

    await clearRateLimit(rateLimitKey);

    await recordAdminActivity({
      actorId: createdAdminId,
      targetId: createdAdminId,
      action: 'ADMIN_INVITATION_ACCEPTED',
      metadata: {
        invitationId: consumedInvitationId,
        invitedBy: invitedById,
        email: createdAdminEmail,
      },
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Administrator account activated successfully. You may now sign in.',
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Error accepting admin invitation:', error);
    return NextResponse.json(
      { error: 'Failed to activate administrator account.' },
      { status: 500 }
    );
  }
}
