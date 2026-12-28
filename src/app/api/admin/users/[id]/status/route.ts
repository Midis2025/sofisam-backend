import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import {
  deactivateAdminAccount,
  reactivateAdminAccount,
  requireSuperAdmin,
  toAuthErrorResponse,
} from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { updateAdminStatusSchema } from '@/lib/validation';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/admin/users/[id]/status
 * Activates or deactivates an `admin` account using atomic auth.ts helpers
 * (`deactivateAdminAccount` / `reactivateAdminAccount`), bumping `tokenVersion`
 * so existing sessions are invalidated immediately. Restricted to Superadmin.
 */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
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
    const parsed = updateAdminStatusSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid status payload.' },
        { status: 400 }
      );
    }

    const { isActive } = parsed.data;

    await connectToDatabase();
    const target = await Admin.findById(id).select('_id email role isActive').lean();
    if (!target) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    if (target.role === 'super_admin' || target._id.toString() === superAdmin._id) {
      return NextResponse.json(
        { error: 'Forbidden: The Super Administrator account cannot be deactivated.' },
        { status: 403 }
      );
    }

    if (target.isActive === isActive) {
      const current = await Admin.findById(id)
        .select(
          '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt'
        )
        .lean();
      return NextResponse.json({
        success: true,
        message: `Account is already ${isActive ? 'active' : 'inactive'}.`,
        data: current
          ? {
              ...current,
              _id: current._id.toString(),
              createdBy: current.createdBy ? current.createdBy.toString() : null,
              lastLoginAt: current.lastLoginAt
                ? new Date(current.lastLoginAt).toISOString()
                : null,
              passwordChangedAt: current.passwordChangedAt
                ? new Date(current.passwordChangedAt).toISOString()
                : null,
              createdAt: new Date(current.createdAt).toISOString(),
              updatedAt: current.updatedAt
                ? new Date(current.updatedAt).toISOString()
                : undefined,
            }
          : null,
      });
    }

    const ok = isActive
      ? await reactivateAdminAccount(id)
      : await deactivateAdminAccount(id);

    if (!ok) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: id,
      action: isActive ? 'ADMIN_REACTIVATED' : 'ADMIN_DEACTIVATED',
      metadata: {
        previousStatus: target.isActive,
        newStatus: isActive,
        targetEmail: target.email,
      },
    });

    const updated = await Admin.findById(id)
      .select(
        '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt'
      )
      .lean();

    return NextResponse.json({
      success: true,
      message: isActive
        ? 'Administrator account reactivated. A fresh login is required.'
        : 'Administrator account deactivated and active sessions invalidated.',
      data: updated
        ? {
            _id: updated._id.toString(),
            name: updated.name,
            email: updated.email,
            role: updated.role,
            isActive: updated.isActive,
            mustChangePassword: Boolean(updated.mustChangePassword),
            createdBy: updated.createdBy ? updated.createdBy.toString() : null,
            lastLoginAt: updated.lastLoginAt
              ? new Date(updated.lastLoginAt).toISOString()
              : null,
            passwordChangedAt: updated.passwordChangedAt
              ? new Date(updated.passwordChangedAt).toISOString()
              : null,
            createdAt: new Date(updated.createdAt).toISOString(),
            updatedAt: updated.updatedAt
              ? new Date(updated.updatedAt).toISOString()
              : undefined,
          }
        : null,
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error updating admin status:', error);
    return NextResponse.json(
      { error: 'Failed to update administrator status.' },
      { status: 500 }
    );
  }
}
