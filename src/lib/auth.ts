import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SignJWT, jwtVerify } from 'jose';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongodb';
import Admin from '@/models/Admin';
import { getValidatedJwtSecret } from '@/lib/env-validation';

export const SESSION_COOKIE_NAME = 'sofisam_admin_session';
export const SESSION_DURATION = 7 * 24 * 60 * 60; // 7 days in seconds

export type AdminRole = 'super_admin' | 'admin';
export const ADMIN_ROLES: readonly AdminRole[] = ['super_admin', 'admin'];

export interface AdminPermissions {
  canAccessDashboard: boolean;
  canManageEnquiries: boolean;
  canManageNewsletter: boolean;
  canManageEmails: boolean;
  canAccessSettings: boolean;
  canManageAdmins: boolean;
}

export interface SessionPayload {
  adminId: string;
  email: string;
  name: string;
  role: AdminRole;
  tokenVersion: number;
  iat?: number;
  exp?: number;
}

export interface SafeAdminProfile {
  _id: string;
  email: string;
  name: string;
  role: AdminRole;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  permissions: AdminPermissions;
}

export class AuthError extends Error {
  status: 401 | 403;

  constructor(status: 401 | 403, message?: string) {
    super(message || (status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN'));
    this.name = 'AuthError';
    this.status = status;
  }
}

export function getPermissionsForRole(role: AdminRole): AdminPermissions {
  const isSuperAdmin = role === 'super_admin';
  return {
    canAccessDashboard: true,
    canManageEnquiries: true,
    canManageNewsletter: true,
    canManageEmails: isSuperAdmin,
    canAccessSettings: isSuperAdmin,
    canManageAdmins: isSuperAdmin,
  };
}

function getJwtSecret(): Uint8Array {
  const secret = getValidatedJwtSecret();
  if (!secret) {
    throw new Error('JWT_SECRET is missing or not configured securely in environment variables.');
  }
  return secret;
}

/**
 * Sign a new JWT session token including authoritative tokenVersion.
 */
export async function signSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp'>
): Promise<string> {
  const secret = getJwtSecret();
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DURATION}s`)
    .sign(secret);
}

/**
 * Verify JWT signature, expiration, and required structural claims.
 */
export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const secret = getJwtSecret();
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
    });

    if (
      typeof payload.adminId !== 'string' ||
      !mongoose.Types.ObjectId.isValid(payload.adminId) ||
      typeof payload.tokenVersion !== 'number' ||
      !Number.isInteger(payload.tokenVersion) ||
      payload.tokenVersion < 0
    ) {
      return null;
    }

    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

/**
 * Create and set HTTP-only session cookie using the authoritative MongoDB tokenVersion.
 */
export async function createSession(admin: {
  _id: string;
  email: string;
  name: string;
  role: string;
  tokenVersion?: number;
}): Promise<string> {
  await connectToDatabase();
  const dbAdmin = await Admin.findById(admin._id)
    .select('_id email name role isActive tokenVersion')
    .lean();

  if (!dbAdmin || !dbAdmin.isActive) {
    throw new AuthError(401, 'UNAUTHORIZED');
  }

  const tokenVersion =
    typeof dbAdmin.tokenVersion === 'number' ? dbAdmin.tokenVersion : 0;

  const token = await signSessionToken({
    adminId: dbAdmin._id.toString(),
    email: dbAdmin.email,
    name: dbAdmin.name,
    role: dbAdmin.role,
    tokenVersion,
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DURATION,
  });

  return token;
}

/**
 * Verify current session cookie from request headers.
 */
export async function verifySession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME);

  if (!sessionCookie || !sessionCookie.value) {
    return null;
  }

  return verifySessionToken(sessionCookie.value);
}

/**
 * Delete the session cookie (Logout).
 */
export async function deleteSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export type AdminSessionResolution =
  | { status: 'authenticated'; admin: SafeAdminProfile }
  | { status: 'unauthenticated' }
  | { status: 'forbidden' }
  | { status: 'db_unavailable' };

/**
 * Resolves the current administrator session against MongoDB, distinguishing
 * invalid/expired/revoked sessions, insufficient role validity, and transient
 * database connectivity failures.
 */
export async function resolveCurrentAdminSession(): Promise<AdminSessionResolution> {
  const session = await verifySession();
  if (!session) {
    return { status: 'unauthenticated' };
  }

  try {
    await connectToDatabase();
    const admin = await Admin.findById(session.adminId)
      .select(
        '_id email name role isActive mustChangePassword tokenVersion passwordChangedAt lastLoginAt createdAt'
      )
      .lean();

    if (!admin || !admin.isActive) {
      return { status: 'unauthenticated' };
    }

    if (!ADMIN_ROLES.includes(admin.role)) {
      return { status: 'forbidden' };
    }

    const dbTokenVersion =
      typeof admin.tokenVersion === 'number' ? admin.tokenVersion : 0;
    if (session.tokenVersion !== dbTokenVersion) {
      return { status: 'unauthenticated' };
    }

    if (admin.passwordChangedAt) {
      const passwordChangedAtSec = Math.floor(
        new Date(admin.passwordChangedAt).getTime() / 1000
      );
      if (typeof session.iat !== 'number' || session.iat < passwordChangedAtSec) {
        return { status: 'unauthenticated' };
      }
    }

    return {
      status: 'authenticated',
      admin: {
        _id: admin._id.toString(),
        email: admin.email,
        name: admin.name,
        role: admin.role,
        isActive: admin.isActive,
        mustChangePassword: Boolean(admin.mustChangePassword),
        lastLoginAt: admin.lastLoginAt ? new Date(admin.lastLoginAt).toISOString() : null,
        createdAt: new Date(admin.createdAt).toISOString(),
        permissions: getPermissionsForRole(admin.role),
      },
    };
  } catch (error) {
    console.error('Error fetching current admin:', error);
    return { status: 'db_unavailable' };
  }
}

/**
 * Fetch and verify the current authenticated administrator from MongoDB.
 * Fails closed (`null`) on any authentication, role, or database error.
 */
export async function getCurrentAdmin(): Promise<SafeAdminProfile | null> {
  const resolution = await resolveCurrentAdminSession();
  return resolution.status === 'authenticated' ? resolution.admin : null;
}

/**
 * Guard utility for authenticated administrators (super_admin or admin).
 * Throws AuthError(401) when unauthenticated/session-invalid/DB-unavailable,
 * or AuthError(403) when the account role is not permitted.
 */
export async function requireAdmin(): Promise<SafeAdminProfile> {
  const resolution = await resolveCurrentAdminSession();
  if (resolution.status === 'authenticated') {
    if (resolution.admin.mustChangePassword) {
      throw new AuthError(403, 'PASSWORD_CHANGE_REQUIRED');
    }
    return resolution.admin;
  }
  if (resolution.status === 'forbidden') {
    throw new AuthError(403, 'FORBIDDEN');
  }
  throw new AuthError(401, 'UNAUTHORIZED');
}

/**
 * Guard utility requiring one of the explicitly permitted roles (authoritative DB check).
 * Throws AuthError(401) if unauthenticated, AuthError(403) if role is not permitted.
 */
export async function requireRole(
  allowedRoles: readonly AdminRole[]
): Promise<SafeAdminProfile> {
  const admin = await requireAdmin();
  if (!allowedRoles.includes(admin.role)) {
    throw new AuthError(403, 'FORBIDDEN');
  }
  return admin;
}

/**
 * Guard utility restricting access strictly to the super_admin role.
 */
export async function requireSuperAdmin(): Promise<SafeAdminProfile> {
  return requireRole(['super_admin']);
}

/**
 * Converts AuthError (or legacy UNAUTHORIZED/FORBIDDEN Errors) into HTTP 401/403 responses.
 */
export function toAuthErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof AuthError) {
    const forbiddenMsg =
      error.message === 'PASSWORD_CHANGE_REQUIRED'
        ? 'Password change required before accessing this resource.'
        : 'Forbidden: Insufficient permissions.';
    return NextResponse.json(
      {
        error:
          error.status === 401
            ? 'Unauthorized: Authentication required.'
            : forbiddenMsg,
      },
      { status: error.status }
    );
  }

  const msg = (error as { message?: string } | null)?.message;
  if (msg === 'UNAUTHORIZED') {
    return NextResponse.json(
      { error: 'Unauthorized: Authentication required.' },
      { status: 401 }
    );
  }
  if (msg === 'FORBIDDEN') {
    return NextResponse.json(
      { error: 'Forbidden: Insufficient permissions.' },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Atomically increments tokenVersion to invalidate all active JWT sessions for an admin.
 */
export async function invalidateAdminSessions(adminId: string): Promise<number | null> {
  if (!mongoose.Types.ObjectId.isValid(adminId)) {
    return null;
  }
  await connectToDatabase();
  const updated = await Admin.findByIdAndUpdate(
    adminId,
    { $inc: { tokenVersion: 1 } },
    { returnDocument: 'after', select: 'tokenVersion' }
  ).lean();

  return updated ? updated.tokenVersion : null;
}

/**
 * Atomically deactivates an admin account and invalidates all active sessions.
 */
export async function deactivateAdminAccount(adminId: string): Promise<boolean> {
  if (!mongoose.Types.ObjectId.isValid(adminId)) {
    return false;
  }
  await connectToDatabase();
  const updated = await Admin.findByIdAndUpdate(
    adminId,
    { $set: { isActive: false }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after', select: '_id' }
  ).lean();

  return Boolean(updated);
}

/**
 * Atomically reactivates an admin account and increments tokenVersion so prior JWTs
 * cannot be reused (requires fresh login).
 */
export async function reactivateAdminAccount(adminId: string): Promise<boolean> {
  if (!mongoose.Types.ObjectId.isValid(adminId)) {
    return false;
  }
  await connectToDatabase();
  const updated = await Admin.findByIdAndUpdate(
    adminId,
    { $set: { isActive: true }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after', select: '_id' }
  ).lean();

  return Boolean(updated);
}

/**
 * Atomically updates an admin password hash, stamps passwordChangedAt, and increments
 * tokenVersion so all previous sessions are immediately invalidated.
 * Supports an optional Mongoose ClientSession for multi-document transactions.
 */
export async function updateAdminPasswordWithInvalidation(
  adminId: string,
  newPasswordHash: string,
  options?: { mustChangePassword?: boolean; session?: mongoose.ClientSession }
): Promise<boolean> {
  if (!mongoose.Types.ObjectId.isValid(adminId)) {
    return false;
  }
  await connectToDatabase();
  const setFields: Record<string, unknown> = {
    passwordHash: newPasswordHash,
    passwordChangedAt: new Date(),
  };
  if (typeof options?.mustChangePassword === 'boolean') {
    setFields.mustChangePassword = options.mustChangePassword;
  }
  const updated = await Admin.findByIdAndUpdate(
    adminId,
    {
      $set: setFields,
      $inc: { tokenVersion: 1 },
    },
    {
      returnDocument: 'after',
      select: '_id',
      ...(options?.session ? { session: options.session } : {}),
    }
  ).lean();

  return Boolean(updated);
}

/**
 * Atomically updates a non-super_admin role and increments tokenVersion to invalidate
 * existing sessions. Rejects promotion to super_admin or demotion of super_admin.
 */
export async function changeAdminRoleWithInvalidation(
  adminId: string,
  newRole: AdminRole
): Promise<boolean> {
  if (!mongoose.Types.ObjectId.isValid(adminId)) {
    return false;
  }
  if (newRole === 'super_admin') {
    throw new AuthError(403, 'FORBIDDEN');
  }
  await connectToDatabase();
  const existing = await Admin.findById(adminId).select('role').lean();
  if (!existing) {
    return false;
  }
  if (existing.role === 'super_admin') {
    throw new AuthError(403, 'FORBIDDEN');
  }

  const updated = await Admin.findByIdAndUpdate(
    adminId,
    { $set: { role: newRole }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after', select: '_id' }
  ).lean();

  return Boolean(updated);
}
