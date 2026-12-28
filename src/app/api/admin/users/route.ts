import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import AdminActivityLog from '@/models/AdminActivityLog';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { createAdminSchema } from '@/lib/validation';
import { recordAdminActivity } from '@/lib/activityLog';

export const dynamic = 'force-dynamic';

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
 * GET /api/admin/users
 * Lists Admin accounts (`role: 'admin'`) with search, status filter, sorting,
 * pagination, overview metrics, and recent user-management activity logs.
 * Restricted strictly to Superadmin.
 */
export async function GET(request: NextRequest) {
  try {
    await requireSuperAdmin();
    await connectToDatabase();

    const { searchParams } = new URL(request.url);
    const search = (searchParams.get('search') || '').trim();
    const status = searchParams.get('status') || 'all';
    const sortBy = searchParams.get('sortBy') || 'created_desc';
    const page = Math.max(parseInt(searchParams.get('page') || '1', 10) || 1, 1);
    const limit = Math.min(
      Math.max(parseInt(searchParams.get('limit') || '10', 10) || 10, 1),
      50
    );

    const filter: Record<string, unknown> = { role: 'admin' };

    if (search) {
      const escaped = search.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      filter.$or = [{ name: regex }, { email: regex }];
    }

    if (status === 'active') {
      filter.isActive = true;
    } else if (status === 'inactive') {
      filter.isActive = false;
    }

    let sortSpec: Record<string, 1 | -1> = { createdAt: -1 };
    if (sortBy === 'created_asc') {
      sortSpec = { createdAt: 1 };
    } else if (sortBy === 'last_login_desc') {
      sortSpec = { lastLoginAt: -1, createdAt: -1 };
    } else if (sortBy === 'last_login_asc') {
      sortSpec = { lastLoginAt: 1, createdAt: -1 };
    }

    const skip = (page - 1) * limit;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [
      totalMatching,
      users,
      totalAdmins,
      activeAdmins,
      inactiveAdmins,
      recentAdmins,
      recentLogs,
    ] = await Promise.all([
      Admin.countDocuments(filter),
      Admin.find(filter)
        .select(
          '_id name email role isActive mustChangePassword createdBy lastLoginAt passwordChangedAt createdAt updatedAt'
        )
        .sort(sortSpec)
        .skip(skip)
        .limit(limit)
        .lean(),
      Admin.countDocuments({ role: 'admin' }),
      Admin.countDocuments({ role: 'admin', isActive: true }),
      Admin.countDocuments({ role: 'admin', isActive: false }),
      Admin.countDocuments({ role: 'admin', createdAt: { $gte: thirtyDaysAgo } }),
      AdminActivityLog.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .populate('actorId', 'name email')
        .populate('targetId', 'name email')
        .lean(),
    ]);

    const formattedLogs = recentLogs.map((log) => {
      const actor = log.actorId as unknown as
        | { _id?: mongoose.Types.ObjectId; name?: string; email?: string }
        | null;
      const target = log.targetId as unknown as
        | { _id?: mongoose.Types.ObjectId; name?: string; email?: string }
        | null;
      const metadata = (log.metadata || {}) as Record<string, unknown>;
      const metaTargetEmail =
        typeof metadata.targetEmail === 'string' ? metadata.targetEmail : '';

      return {
        _id: log._id.toString(),
        action: log.action,
        actorId: actor?._id ? actor._id.toString() : String(log.actorId),
        actorName: actor?.name || 'System',
        actorEmail: actor?.email || '',
        targetId: target?._id ? target._id.toString() : String(log.targetId),
        targetName: target?.name || metaTargetEmail || 'Administrator',
        targetEmail: target?.email || metaTargetEmail,
        metadata,
        createdAt: new Date(log.createdAt).toISOString(),
      };
    });

    return NextResponse.json({
      success: true,
      data: users.map(formatSafeAdmin),
      metrics: {
        totalAdmins,
        activeAdmins,
        inactiveAdmins,
        recentAdmins,
      },
      recentActivity: formattedLogs,
      pagination: {
        total: totalMatching,
        page,
        limit,
        totalPages: Math.ceil(totalMatching / limit) || 1,
      },
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error listing admin users:', error);
    return NextResponse.json(
      { error: 'Failed to load administrator accounts.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/users
 * Creates a new `admin` account. Restricted strictly to Superadmin.
 * Rejects any attempt to supply `role`, `tokenVersion`, or `passwordHash`.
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
    if ('tokenVersion' in rawBody || 'passwordHash' in rawBody || 'createdBy' in rawBody) {
      return NextResponse.json(
        { error: 'Invalid request fields provided.' },
        { status: 400 }
      );
    }

    const parsed = createAdminSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstErr = parsed.error.issues[0]?.message || 'Invalid administrator input.';
      return NextResponse.json({ error: firstErr }, { status: 400 });
    }

    const { name, email, initialPassword } = parsed.data;

    await connectToDatabase();

    const existing = await Admin.findOne({ email }).select('_id').lean();
    if (existing) {
      return NextResponse.json(
        { error: 'An administrator account with this email address already exists.' },
        { status: 409 }
      );
    }

    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(initialPassword, salt);

    const newAdmin = new Admin({
      name,
      email,
      passwordHash,
      role: 'admin',
      isActive: true,
      mustChangePassword: true,
      createdBy: new mongoose.Types.ObjectId(superAdmin._id),
      tokenVersion: 0,
      passwordChangedAt: null,
      lastLoginAt: null,
    });

    try {
      await newAdmin.save();
    } catch (saveErr: unknown) {
      const err = saveErr as { code?: number };
      if (err?.code === 11000) {
        return NextResponse.json(
          { error: 'An administrator account with this email address already exists.' },
          { status: 409 }
        );
      }
      throw saveErr;
    }

    await recordAdminActivity({
      actorId: superAdmin._id,
      targetId: newAdmin._id.toString(),
      action: 'ADMIN_CREATED',
      metadata: {
        targetEmail: newAdmin.email,
        targetName: newAdmin.name,
        assignedRole: 'admin',
      },
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Administrator account created successfully.',
        data: formatSafeAdmin(newAdmin),
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error creating admin user:', error);
    return NextResponse.json(
      { error: 'Failed to create administrator account.' },
      { status: 500 }
    );
  }
}
