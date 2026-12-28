import { NextResponse } from 'next/server';
import { resolveCurrentAdminSession, SESSION_COOKIE_NAME } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const resolution = await resolveCurrentAdminSession();

    if (resolution.status === 'db_unavailable') {
      // Do NOT clear potentially valid session cookie on transient MongoDB failures,
      // and never expose database diagnostics to clients.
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
      const response = NextResponse.json(
        { error: 'Unauthorized: Session invalid or expired.' },
        { status: 401 }
      );
      // Clear stale/invalidated session cookie so client redirects cleanly without looping
      response.cookies.delete(SESSION_COOKIE_NAME);
      return response;
    }

    return NextResponse.json({
      authenticated: true,
      admin: resolution.admin,
    });
  } catch (error) {
    console.error('Error in /api/admin/me:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
