import { NextRequest, NextResponse } from 'next/server';
import {
  deleteSession,
  invalidateAdminSessions,
  SESSION_COOKIE_NAME,
  verifySession,
} from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';

/**
 * Terminates the current administrator session.
 *
 * Security notes:
 * - Enforces CSRF / Origin validation before mutating session state.
 * - Increments the account's MongoDB `tokenVersion` when a valid JWT is present,
 *   immediately revoking any previously copied/exfiltrated JWTs across ALL
 *   concurrent sessions for that account (single-session-counter architecture
 *   without Redis).
 * - Always clears the HTTP-only `sofisam_admin_session` cookie even if the
 *   session is already invalid/expired or if MongoDB is temporarily unreachable.
 */
export async function POST(request: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(request);
    if (csrfError) {
      return csrfError;
    }

    const session = await verifySession();
    if (session?.adminId) {
      try {
        await invalidateAdminSessions(session.adminId);
      } catch (dbErr) {
        // Database failures must never prevent safe client cookie clearing
        console.warn('Failed to increment tokenVersion during logout:', dbErr);
      }
    }

    await deleteSession();

    const response = NextResponse.json({
      success: true,
      message: 'Logged out successfully',
    });
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
  } catch (error) {
    console.error('Error during logout:', error);
    const response = NextResponse.json(
      { error: 'Failed to terminate session' },
      { status: 500 }
    );
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
  }
}
