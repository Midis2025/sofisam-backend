import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import {
  requireSuperAdmin,
  toAuthErrorResponse,
  updateAdminPasswordWithInvalidation,
} from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { resetAdminPasswordSchema } from '@/lib/validation';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/admin/users/[id]/reset-password
 * Allows Superadmin to set a new initial password for an `admin` account,
 * updating `passwordChangedAt`, bumping `tokenVersion` to invalidate all
 * existing sessions, and optionally requiring password change on next login.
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
      return NextResponse.json({ error: 'Invalid administrator ID.' }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    const parsed = resetAdminPasswordSchema.safeParse(body);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid password reset payload.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { newPassword, requirePasswordChange } = parsed.data;

    await connectToDatabase();
    const target = await Admin.findById(id).select('_id email role').lean();
    if (!target) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    if (target.role === 'super_admin' || target._id.toString() === superAdmin._id) {
      return NextResponse.json(
        { error: 'Forbidden: Super Administrator password cannot be reset via this endpoint.' },
        { status: 403 }
      );
    }

    const salt = await bcrypt.genSalt(12);
    const newPasswordHash = await bcrypt.hash(newPassword, salt);

    const updated = await updateAdminPasswordWithInvalidation(id, newPasswordHash, {
      mustChangePassword: requirePasswordChange,
    });
    if (!updated) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: id,
      action: 'ADMIN_PASSWORD_RESET',
      metadata: {
        targetEmail: target.email,
        requirePasswordChange,
      },
    });

    return NextResponse.json({
      success: true,
      message:
        'Administrator password reset successfully. All active sessions have been invalidated.',
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error resetting admin password:', error);
    return NextResponse.json(
      { error: 'Failed to reset administrator password.' },
      { status: 500 }
    );
  }
}
