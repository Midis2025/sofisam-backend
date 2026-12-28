import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import AdminInvitation from '@/models/AdminInvitation';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/admin/users/invitations/[id]/revoke
 * Atomically revokes a pending invitation so its activation link can never be used.
 * Restricted to Superadmin.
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

    await connectToDatabase();

    const existing = await AdminInvitation.findById(id).select('_id status email').lean();
    if (!existing) {
      return NextResponse.json({ error: 'Invitation not found.' }, { status: 404 });
    }

    const now = new Date();
    const revoked = await AdminInvitation.findOneAndUpdate(
      { _id: id, status: 'pending' },
      {
        $set: {
          status: 'revoked',
          revokedAt: now,
          revokedBy: new mongoose.Types.ObjectId(superAdmin._id),
        },
      },
      { returnDocument: 'after', select: '-tokenHash -__v' }
    ).lean();

    if (!revoked) {
      return NextResponse.json(
        { error: `Invitation cannot be revoked (current status: ${existing.status}).` },
        { status: 409 }
      );
    }

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: id,
      action: 'ADMIN_INVITATION_REVOKED',
      metadata: {
        targetEmail: revoked.email,
      },
    });

    return NextResponse.json({
      success: true,
      message: `Invitation for ${revoked.email} has been revoked.`,
      data: {
        _id: revoked._id.toString(),
        email: revoked.email,
        status: revoked.status,
        revokedAt: revoked.revokedAt ? new Date(revoked.revokedAt).toISOString() : null,
      },
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error revoking admin invitation:', error);
    return NextResponse.json(
      { error: 'Failed to revoke administrator invitation.' },
      { status: 500 }
    );
  }
}
