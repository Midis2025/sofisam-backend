import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import {
  createSession,
  resolveCurrentAdminSession,
  updateAdminPasswordWithInvalidation,
} from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { changeOwnPasswordSchema } from '@/lib/validation';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/change-password
 * Allows an authenticated active administrator (including accounts flagged with
 * `mustChangePassword: true`) to rotate their password by verifying their
 * current password. Invalidates prior sessions and issues a fresh JWT cookie.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const resolution = await resolveCurrentAdminSession();
    if (resolution.status === 'db_unavailable') {
      return NextResponse.json(
        { error: 'Service temporarily unavailable. Please try again.' },
        { status: 503 }
      );
    }
    if (resolution.status === 'forbidden') {
      return NextResponse.json(
        { error: 'Forbidden: Insufficient permissions.' },
        { status: 403 }
      );
    }
    if (resolution.status !== 'authenticated') {
      return NextResponse.json(
        { error: 'Unauthorized: Authentication required.' },
        { status: 401 }
      );
    }

    const sessionAdmin = resolution.admin;
    const body = await request.json().catch(() => null);
    const parsed = changeOwnPasswordSchema.safeParse(body);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid password payload.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { currentPassword, newPassword } = parsed.data;

    await connectToDatabase();
    const dbAdmin = await Admin.findById(sessionAdmin._id)
      .select('_id email name role isActive passwordHash')
      .lean();

    if (!dbAdmin || !dbAdmin.isActive) {
      return NextResponse.json(
        { error: 'Unauthorized: Account unavailable.' },
        { status: 401 }
      );
    }

    const isCurrentValid = await bcrypt.compare(currentPassword, dbAdmin.passwordHash);
    if (!isCurrentValid) {
      return NextResponse.json(
        { error: 'Current password is incorrect.' },
        { status: 400 }
      );
    }

    const salt = await bcrypt.genSalt(12);
    const newPasswordHash = await bcrypt.hash(newPassword, salt);

    const updated = await updateAdminPasswordWithInvalidation(
      sessionAdmin._id,
      newPasswordHash,
      { mustChangePassword: false }
    );
    if (!updated) {
      return NextResponse.json(
        { error: 'Failed to update password.' },
        { status: 500 }
      );
    }

    await recordAdminActivity({
      actorId: sessionAdmin._id,
      targetId: sessionAdmin._id,
      action: 'ADMIN_PASSWORD_CHANGED',
      metadata: { selfService: true },
    });

    await createSession({
      _id: dbAdmin._id.toString(),
      email: dbAdmin.email,
      name: dbAdmin.name,
      role: dbAdmin.role,
    });

    return NextResponse.json({
      success: true,
      message: 'Password updated successfully.',
    });
  } catch (error) {
    console.error('Error in POST /api/admin/change-password:', error);
    return NextResponse.json(
      { error: 'An unexpected error occurred while updating password.' },
      { status: 500 }
    );
  }
}
