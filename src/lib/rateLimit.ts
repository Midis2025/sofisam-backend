import { isIP } from 'node:net';
import mongoose, { Schema, Document, Model } from 'mongoose';

interface ILoginAttempt extends Document {
  ip: string;
  attempts: number;
  lastAttemptAt: Date;
  expiresAt: Date;
}

const LoginAttemptSchema = new Schema<ILoginAttempt>(
  {
    ip: {
      type: String,
      required: true,
      index: true,
    },
    attempts: {
      type: Number,
      default: 1,
    },
    lastAttemptAt: {
      type: Date,
      default: Date.now,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }, // MongoDB TTL index: automatically deletes document when expiresAt reached
    },
  },
  { timestamps: true }
);

const LoginAttempt: Model<ILoginAttempt> =
  mongoose.models.LoginAttempt || mongoose.model<ILoginAttempt>('LoginAttempt', LoginAttemptSchema);

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

// In-memory fallback if database is not reachable during rate limit check
const memoryStore = new Map<string, { count: number; resetAt: number }>();

export const RATE_LIMIT_SCOPES = {
  adminLogin: 'admin_login_ip',
  adminRegister: 'admin_register_ip',
  publicContact: 'public_cnt',
  publicPrivateEnquiry: 'public_enq',
  publicNewsletter: 'public_news',
  publicAdminInvitation: 'public_invite_ip',
  publicForgotPassword: 'public_forgot_ip',
  publicResetPassword: 'public_reset_ip',
} as const;

export type RateLimitScope = keyof typeof RATE_LIMIT_SCOPES;

function normalizeValidatedIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Strip optional IPv6 brackets (e.g. "[::1]")
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }

  // Strip IPv4:port if supplied by a proxy (e.g. "203.0.113.5:54321")
  const ipv4PortMatch = candidate.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/);
  if (ipv4PortMatch) {
    candidate = ipv4PortMatch[1];
  }

  // Normalize IPv4-mapped IPv6 addresses (e.g. "::ffff:127.0.0.1")
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const v4Part = candidate.slice(7);
    if (isIP(v4Part) === 4) {
      return v4Part;
    }
  }

  return isIP(candidate) !== 0 ? candidate : null;
}

function extractRightmostValidIp(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const parts = headerValue.split(',');
  for (let i = parts.length - 1; i >= 0; i--) {
    const valid = normalizeValidatedIp(parts[i]);
    if (valid) {
      return valid;
    }
  }
  return null;
}

/**
 * Extracts and validates the client IP address from trusted proxy headers.
 *
 * Reverse-proxy assumptions (Vercel deployment architecture):
 * - When deployed on Vercel (`VERCEL` or `VERCEL_ENV` set), Vercel Edge sets
 *   `x-vercel-forwarded-for` and `x-real-ip` from the actual edge peer socket
 *   and prevents end-client spoofing of those headers.
 * - For `x-forwarded-for`, standard proxies append the peer IP on the right;
 *   reading the *rightmost* valid IP prevents client-prepended leftmost-IP
 *   spoofing (e.g. `X-Forwarded-For: 1.2.3.4, <real-peer-ip>`).
 * - Outside Vercel (e.g. non-normalizing local proxies), callers must ensure
 *   an upstream reverse proxy strips/overwrites untrusted forwarding headers.
 * - Malformed IP values are rejected; missing headers default to `127.0.0.1`
 *   in local development and `'unknown'` otherwise (or when only malformed
 *   header values were supplied).
 */
export function getClientIp(request: { headers: Headers }): string {
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const vercelForwardedFor = request.headers.get('x-vercel-forwarded-for');
  const realIp = request.headers.get('x-real-ip');
  const forwardedFor = request.headers.get('x-forwarded-for');

  if (isVercel) {
    const fromVercelHeader = extractRightmostValidIp(vercelForwardedFor);
    if (fromVercelHeader) return fromVercelHeader;
  }

  const fromRealIp = normalizeValidatedIp(realIp);
  if (fromRealIp) return fromRealIp;

  const fromForwardedFor = extractRightmostValidIp(forwardedFor);
  if (fromForwardedFor) return fromForwardedFor;

  const hadAnyIpHeader = Boolean(
    vercelForwardedFor?.trim() || realIp?.trim() || forwardedFor?.trim()
  );
  if (hadAnyIpHeader) {
    // Reject malformed/spoofed IP headers into a shared bucket rather than trusting raw strings
    return 'unknown';
  }

  return process.env.NODE_ENV === 'development' ? '127.0.0.1' : 'unknown';
}

/**
 * Builds a namespaced rate-limit key so distinct endpoints (e.g. login vs
 * registration vs public forms) never collide on the same IP record.
 */
export function getRateLimitKey(scope: RateLimitScope, identifier: string): string {
  return `${RATE_LIMIT_SCOPES[scope]}:${identifier}`;
}

/**
 * TEMPORARY LOCAL OVERRIDE:
 * Allows disabling login rate limiting and failed-attempt tracking strictly in
 * local development when `DISABLE_LOCAL_LOGIN_RATE_LIMIT=true` is set in `.env.local`.
 *
 * Production safety guard:
 * Always returns `false` when `NODE_ENV !== 'development'` or when running in any
 * Vercel environment (`VERCEL` / `VERCEL_ENV`), ensuring production lockout
 * protection remains enforced regardless of local configuration.
 *
 * To restore original protection:
 * 1. Set `DISABLE_LOCAL_LOGIN_RATE_LIMIT=false` or remove it from `.env.local`.
 * 2. Remove `isLocalLoginRateLimitDisabled` and the `skipRateLimit` guard in `src/app/api/admin/login/route.ts`.
 */
export function isLocalLoginRateLimitDisabled(): boolean {
  return (
    process.env.NODE_ENV === 'development' &&
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.DISABLE_LOCAL_LOGIN_RATE_LIMIT === 'true'
  );
}

export async function checkRateLimit(ip: string): Promise<{
  allowed: boolean;
  remaining: number;
  retryAfterSeconds?: number;
}> {
  try {
    if (mongoose.connection.readyState === 1) {
      const now = new Date();
      const record = await LoginAttempt.findOne({ ip });

      if (record) {
        if (record.attempts >= MAX_ATTEMPTS) {
          const retryAfterSeconds = Math.ceil((record.expiresAt.getTime() - now.getTime()) / 1000);
          return {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(1, retryAfterSeconds),
          };
        }
        return {
          allowed: true,
          remaining: MAX_ATTEMPTS - record.attempts,
        };
      }

      return { allowed: true, remaining: MAX_ATTEMPTS };
    }
  } catch (err) {
    console.warn('Database rate limiter fallback to in-memory:', err);
  }

  // Fallback to in-memory rate limiting
  const now = Date.now();
  const entry = memoryStore.get(ip);
  if (entry) {
    if (now > entry.resetAt) {
      memoryStore.delete(ip);
      return { allowed: true, remaining: MAX_ATTEMPTS };
    }
    if (entry.count >= MAX_ATTEMPTS) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000),
      };
    }
    return { allowed: true, remaining: MAX_ATTEMPTS - entry.count };
  }

  return { allowed: true, remaining: MAX_ATTEMPTS };
}

export async function recordFailedAttempt(ip: string): Promise<void> {
  const expiresAt = new Date(Date.now() + WINDOW_MS);

  try {
    if (mongoose.connection.readyState === 1) {
      await LoginAttempt.findOneAndUpdate(
        { ip },
        {
          $inc: { attempts: 1 },
          $set: { lastAttemptAt: new Date(), expiresAt },
        },
        { upsert: true, returnDocument: 'after' }
      );
      return;
    }
  } catch (err) {
    console.warn('Failed to record attempt in DB, falling back to memory:', err);
  }

  // Memory fallback
  const now = Date.now();
  const entry = memoryStore.get(ip);
  if (entry && now < entry.resetAt) {
    entry.count += 1;
  } else {
    memoryStore.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  }
}

export async function clearRateLimit(ip: string): Promise<void> {
  try {
    if (mongoose.connection.readyState === 1) {
      await LoginAttempt.deleteOne({ ip });
    }
  } catch {
    // Ignore error
  }
  memoryStore.delete(ip);
}
