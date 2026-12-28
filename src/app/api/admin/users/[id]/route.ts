import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminActivityLog from '@/models/AdminActivityLog';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { updateAdminSchema } from '@/lib/validation';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function formatSafeAdmin(doc: {
  _id: mongoose.Types.ObjectId | string;
  name: string;
  email: string;
  role: 'super_admin' | 'admin';
  isActive: boolean;
  mustChangePassword?: boolean;
  createdBy?: mongoose.Types.ObjectId | string | null;
  lastLoginAt?: Date | null;
  passwordChangedAt?: Date | null;
  createdAt: Date;
  updatedAt?: Date;
}) {
  return {
    _id: doc._id.toString(),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    isActive: doc.isActive,
    mustChangePassword: Boolean(doc.mustChangePassword),
    createdBy: doc.createdBy ? doc.createdBy.toString() : null,
    lastLoginAt: doc.lastLoginAt ? new Date(doc.lastLoginAt).toISOString() : null,
    passwordChangedAt: doc.passwordChangedAt
      ? new Date(doc.passwordChangedAt).toISOString()
      : null,
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : undefined,
  };
}

/**
 * GET /api/admin/users/[id]
 * Returns safe account details and recent audit activity for a single administrator.
 * Restricted strictly to Superadmin.
 */
export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    await requireSuperAdmin();
    await connectToDatabase();

    const { id } = await params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: 'Invalid administrator ID.' }, { status: 400 });
    }

    const [adminDoc, logs] = await Promise.all([
      Admin.findById(id)
        .select(
          '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt'
        )
        .lean(),
      AdminActivityLog.find({ targetId: id })
        .sort({ createdAt: -1 })
        .limit(20)
        .populate('actorId', 'name email')
        .lean(),
    ]);

    if (!adminDoc) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    const formattedLogs = logs.map((log) => {
      const actor = log.actorId as unknown as
        | { _id?: mongoose.Types.ObjectId; name?: string; email?: string }
        | null;
      return {
        _id: log._id.toString(),
        action: log.action,
        actorId: actor?._id ? actor._id.toString() : String(log.actorId),
        actorName: actor?.name || 'System',
        actorEmail: actor?.email || '',
        targetId: log.targetId.toString(),
        metadata: log.metadata || {},
        createdAt: new Date(log.createdAt).toISOString(),
      };
    });

    return NextResponse.json({
      success: true,
      data: formatSafeAdmin(adminDoc),
      activity: formattedLogs,
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error fetching admin user:', error);
    return NextResponse.json(
      { error: 'Failed to retrieve administrator account.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/admin/users/[id]
 * Updates approved profile fields (`name`, `email`) on an `admin` account.
 * Blocks role changes, Superadmin modification, and client-supplied security fields.
 * Changing `email` invalidates existing sessions via atomic `tokenVersion` increment.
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
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid request payload.' }, { status: 400 });
    }

    const rawBody = body as Record<string, unknown>;
    if ('role' in rawBody) {
      return NextResponse.json(
        { error: 'Forbidden: Role modification is not permitted.' },
        { status: 403 }
      );
    }
    if (
      'tokenVersion' in rawBody ||
      'passwordHash' in rawBody ||
      'password' in rawBody ||
      'initialPassword' in rawBody ||
      'isActive' in rawBody ||
      'createdBy' in rawBody
    ) {
      return NextResponse.json(
        { error: 'Invalid or restricted fields in profile update payload.' },
        { status: 400 }
      );
    }

    const parsed = updateAdminSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid profile update input.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    await connectToDatabase();

    const target = await Admin.findById(id)
      .select('_id name email role isActive')
      .lean();

    if (!target) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    if (target.role === 'super_admin' || target._id.toString() === superAdmin._id) {
      return NextResponse.json(
        { error: 'Forbidden: The Super Administrator account cannot be modified here.' },
        { status: 403 }
      );
    }

    const updateFields: Record<string, unknown> = {};
    const updatedFieldNames: string[] = [];

    if (parsed.data.name !== undefined && parsed.data.name !== target.name) {
      updateFields.name = parsed.data.name;
      updatedFieldNames.push('name');
    }

    let emailChanged = false;
    if (parsed.data.email !== undefined && parsed.data.email !== target.email) {
      const duplicate = await Admin.findOne({
        email: parsed.data.email,
        _id: { $ne: id },
      })
        .select('_id')
        .lean();

      if (duplicate) {
        return NextResponse.json(
          { error: 'Another administrator account already uses this email address.' },
          { status: 409 }
        );
      }

      updateFields.email = parsed.data.email;
      updatedFieldNames.push('email');
      emailChanged = true;
    }

    if (Object.keys(updateFields).length === 0) {
      const unchanged = await Admin.findById(id)
        .select(
          '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt'
        )
        .lean();
      return NextResponse.json({
        success: true,
        message: 'No changes detected.',
        data: formatSafeAdmin(unchanged!),
      });
    }

    const updateQuery: Record<string, unknown> = { $set: updateFields };
    if (emailChanged) {
      // Email is part of authentication identity; invalidate active sessions on change
      updateQuery.$inc = { tokenVersion: 1 };
    }

    let updatedDoc;
    try {
      updatedDoc = await Admin.findByIdAndUpdate(id, updateQuery, {
        returnDocument: 'after',
        runValidators: true,
        select:
          '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt',
      }).lean();
    } catch (saveErr: unknown) {
      const err = saveErr as { code?: number };
      if (err?.code === 11000) {
        return NextResponse.json(
          { error: 'Another administrator account already uses this email address.' },
          { status: 409 }
        );
      }
      throw saveErr;
    }

    if (!updatedDoc) {
      return NextResponse.json({ error: 'Administrator account not found.' }, { status: 404 });
    }

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: id,
      action: 'ADMIN_UPDATED',
      metadata: {
        updatedFields: updatedFieldNames,
        sessionsInvalidated: emailChanged,
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Administrator details updated successfully.',
      data: formatSafeAdmin(updatedDoc),
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error updating admin user:', error);
    return NextResponse.json(
      { error: 'Failed to update administrator account.' },
      { status: 500 }
    );
  }
}
