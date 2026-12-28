import { NextRequest, NextResponse } from 'next/server';
import { jwtVerify } from 'jose';
import { getValidatedJwtSecret } from '@/lib/env-validation';

const SESSION_COOKIE_NAME = 'sofisam_admin_session';

const PROTECTED_PREFIXES = ['/dashboard', '/enquiries', '/newsletter', '/emails', '/users', '/settings', '/change-password'];

function applySecurityHeaders(response: NextResponse, pathname: string): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()'
  );
  response.headers.set('X-DNS-Prefetch-Control', 'off');

  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }

  if (
    pathname.startsWith('/dashboard') ||
    pathname.startsWith('/enquiries') ||
    pathname.startsWith('/newsletter') ||
    pathname.startsWith('/emails') ||
    pathname.startsWith('/users') ||
    pathname.startsWith('/settings') ||
    pathname.startsWith('/change-password') ||
    pathname.startsWith('/accept-invitation') ||
    pathname.startsWith('/reset-password')
  ) {
    response.headers.set(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, proxy-revalidate'
    );
  }

  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  let isAuthenticated = false;

  const secret = sessionCookie ? getValidatedJwtSecret() : null;
  if (sessionCookie && secret) {
    try {
      const { payload } = await jwtVerify(sessionCookie, secret, { algorithms: ['HS256'] });
      isAuthenticated =
        typeof payload.adminId === 'string' &&
        payload.adminId.length > 0 &&
        typeof payload.tokenVersion === 'number' &&
        Number.isInteger(payload.tokenVersion) &&
        payload.tokenVersion >= 0;
    } catch {
      isAuthenticated = false;
    }
  }

  const isProtectedRoute = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

  // If user is trying to access a protected dashboard route while unauthenticated
  if (isProtectedRoute && !isAuthenticated) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname);
    return applySecurityHeaders(NextResponse.redirect(loginUrl), pathname);
  }

  // If authenticated user visits /login or /setup, redirect to /dashboard
  if ((pathname === '/login' || pathname === '/setup') && isAuthenticated) {
    return applySecurityHeaders(
      NextResponse.redirect(new URL('/dashboard', request.url)),
      pathname
    );
  }

  return applySecurityHeaders(NextResponse.next(), pathname);
}

export const config = {
  matcher: [
    '/dashboard/:path*',
    '/enquiries/:path*',
    '/newsletter/:path*',
    '/emails/:path*',
    '/users/:path*',
    '/settings/:path*',
    '/change-password',
    '/login',
    '/setup',
  ],
};
