import { NextResponse } from 'next/server';

const PRODUCTION_ALLOWED_ORIGINS = [
  'https://sofisam-seven.vercel.app',
  'https://www.sofisam.com',
  'https://sofisam.com',
];

const LOCAL_DEV_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
];

function isLocalhostOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

export function getAllowedOrigins(): string[] {
  const isProduction = process.env.NODE_ENV === 'production';
  const candidates = [
    ...PRODUCTION_ALLOWED_ORIGINS,
    process.env.FRONTEND_URL?.trim(),
    process.env.NEXT_PUBLIC_APP_URL?.trim(),
    ...(isProduction ? [] : LOCAL_DEV_ORIGINS),
  ].filter((origin): origin is string => Boolean(origin));

  const deduplicated = Array.from(new Set(candidates));
  return isProduction
    ? deduplicated.filter((origin) => !isLocalhostOrigin(origin))
    : deduplicated;
}

export function getCorsHeaders(origin: string | null): Record<string, string> {
  const allowedOrigins = getAllowedOrigins();
  const isAllowed = Boolean(origin && allowedOrigins.includes(origin));
  const allowOrigin = isAllowed && origin ? origin : PRODUCTION_ALLOWED_ORIGINS[0];

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function handleCorsPreflight(origin: string | null): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(origin),
  });
}
