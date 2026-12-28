import { NextRequest, NextResponse } from 'next/server';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

/**
 * Collects trusted origins belonging to the SOFISAM admin backend itself.
 * Deliberately excludes FRONTEND_URL (the public client website) so cross-site
 * requests from non-admin origins cannot trigger credentialed admin mutations.
 */
export function getAllowedAdminOrigins(request: NextRequest): Set<string> {
  const origins = new Set<string>();

  const requestOrigin = normalizeOrigin(request.nextUrl?.origin);
  if (requestOrigin) {
    origins.add(requestOrigin);
  }

  const rawHost =
    request.headers.get('x-forwarded-host')?.split(',')[0].trim() ||
    request.headers.get('host')?.trim();

  if (rawHost) {
    const rawProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
    const isLocalHost =
      rawHost.startsWith('localhost') ||
      rawHost.startsWith('127.0.0.1') ||
      rawHost.startsWith('[::1]');
    const protocol = rawProto || (isLocalHost ? 'http' : 'https');
    const hostOrigin = normalizeOrigin(`${protocol}://${rawHost}`);
    if (hostOrigin) {
      origins.add(hostOrigin);
    }
  }

  const envUrls = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ];

  for (const candidate of envUrls) {
    const normalized = normalizeOrigin(candidate);
    if (normalized) {
      origins.add(normalized);
    }
  }

  return origins;
}

/**
 * Validates Origin / Referer / Sec-Fetch-Site headers on state-changing admin
 * requests to prevent Cross-Site Request Forgery (CSRF).
 *
 * Returns a 403 NextResponse if the request fails validation, or null if allowed.
 */
export function verifyAdminCsrf(request: NextRequest): NextResponse | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return null;
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return NextResponse.json(
      { error: 'Forbidden: Cross-site request blocked.' },
      { status: 403 }
    );
  }

  const allowedOrigins = getAllowedAdminOrigins(request);
  const originHeader = request.headers.get('origin');
  const refererHeader = request.headers.get('referer');

  if (originHeader !== null) {
    const parsedOrigin = normalizeOrigin(originHeader);
    if (!parsedOrigin || !allowedOrigins.has(parsedOrigin)) {
      return NextResponse.json(
        { error: 'Forbidden: Invalid request origin.' },
        { status: 403 }
      );
    }
    return null;
  }

  if (refererHeader !== null) {
    const parsedReferer = normalizeOrigin(refererHeader);
    if (!parsedReferer || !allowedOrigins.has(parsedReferer)) {
      return NextResponse.json(
        { error: 'Forbidden: Invalid request referer.' },
        { status: 403 }
      );
    }
    return null;
  }

  return NextResponse.json(
    { error: 'Forbidden: Missing Origin or Referer header.' },
    { status: 403 }
  );
}
