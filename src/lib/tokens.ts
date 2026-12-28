import crypto from 'node:crypto';

const DEFAULT_INVITATION_EXPIRY_HOURS = 24;
const DEFAULT_PASSWORD_RESET_EXPIRY_MINUTES = 30;

/**
 * Generates a 256-bit cryptographically random URL-safe token alongside its
 * SHA-256 hex digest. Only `tokenHash` should ever be stored in MongoDB.
 */
export function generateSecureToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

/**
 * Computes the SHA-256 hex digest of a raw invitation or password-reset token.
 */
export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

const SENSITIVE_EXACT_KEYS = new Set([
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'reset_token',
  'resettoken',
  'invitation_token',
  'invitationtoken',
  'password_token',
  'passwordtoken',
  'code',
  'password',
  'secret',
  'authorization',
  'api_key',
  'apikey',
]);

const MAX_URL_DECODE_DEPTH = 3;
export const MAX_WEBHOOK_OBJECT_DEPTH = 20;

const SENSITIVE_TEXT_PATTERN =
  /(?:token|access_token|refresh_token|reset_?token|invitation_?token|password(?:_?token)?|secret|authorization|api_?key|code)/i;

const ENCODED_TOKEN_MARKER_PATTERN =
  /(?:%3F|%26|%253F|%2526|[?&#])[^=]*?(?:token|secret|password|authorization|api_?key|code)(?:=|%3D|%253D)|(?:token|access_token|refresh_token|reset_?token|invitation_?token|password(?:_?token)?|secret|authorization|api_?key|code)(?:=|%3D|%253D)/i;

function isSensitiveKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (SENSITIVE_EXACT_KEYS.has(normalized)) {
    return true;
  }
  return /(?:^|_|-)(token|secret|password|api_?key)$|^(token|secret|password|authorization)$/i.test(
    normalized
  );
}

/**
 * Decodes valid percent-encoded byte sequences without crashing when malformed
 * sequences (e.g. `%ZZ` or truncated `%E0%A4`) appear alongside valid ones.
 */
function safeDecodePercentSequences(input: string): string {
  return input.replace(/(?:%[0-9A-Fa-f]{2})+/g, (chunk) => {
    try {
      return decodeURIComponent(chunk);
    } catch {
      return chunk;
    }
  });
}

function isBareQueryString(value: string): boolean {
  if (!value || !value.includes('=')) return false;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(value)) return false;
  if (value.startsWith('/') || value.startsWith('?') || value.startsWith('#')) return false;
  // Require token-like key before the first `=` (no whitespace or URL delimiters in key)
  return /^[^=\s?#/:]+=[^]*$/.test(value);
}

function looksUrlOrQueryLike(value: string): boolean {
  return (
    /^https?:\/\//i.test(value) ||
    /^https?%3A%2F%2F/i.test(value) ||
    /^https?(?:%25)+3A(?:%25)+2F/i.test(value) ||
    value.includes('://') ||
    /%3A%2F%2F/i.test(value) ||
    value.includes('?') ||
    /%3F/i.test(value) ||
    (/(?:%25)+/i.test(value) && SENSITIVE_TEXT_PATTERN.test(value)) ||
    isBareQueryString(value) ||
    ENCODED_TOKEN_MARKER_PATTERN.test(value)
  );
}

/**
 * Recursively sanitizes URLs up to `MAX_URL_DECODE_DEPTH` passes to strip
 * sensitive query/fragment/nested-redirect/percent-encoded parameters without
 * altering safe query parameters or risking unbounded decoding loops.
 */
export function sanitizeSensitiveUrl(rawUrl: string, depth = 0): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  // Bounded depth guard: if a nested value at the depth boundary still contains
  // sensitive key markers or further encoded query structure, redact defensively
  if (depth >= MAX_URL_DECODE_DEPTH) {
    if (
      ENCODED_TOKEN_MARKER_PATTERN.test(trimmed) ||
      (looksUrlOrQueryLike(trimmed) && SENSITIVE_TEXT_PATTERN.test(trimmed)) ||
      (/%[0-9A-Fa-f]{2}/.test(trimmed) && SENSITIVE_TEXT_PATTERN.test(trimmed))
    ) {
      return '[REDACTED]';
    }
    return trimmed;
  }

  // Handle percent-encoded full URLs or bare encoded query strings (e.g. `%3Ftoken%3D...` or `https%3A%2F%2F...`)
  const hasProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed);
  const bareQuery = isBareQueryString(trimmed);
  if (!hasProtocol && !bareQuery) {
    const decodedOnce = safeDecodePercentSequences(trimmed);
    if (decodedOnce !== trimmed && looksUrlOrQueryLike(decodedOnce)) {
      return sanitizeSensitiveUrl(decodedOnce, depth + 1);
    }
  }

  try {
    const startsWithQueryOnly =
      !hasProtocol && (bareQuery || trimmed.startsWith('?') || /^%3F/i.test(trimmed));
    const parseInput = bareQuery
      ? `/?${trimmed}`
      : startsWithQueryOnly
      ? `/${trimmed}`
      : trimmed;
    const parsed = new URL(parseInput, hasProtocol ? undefined : 'https://placeholder.local');

    let modified = false;

    // Inspect path segments (e.g. click-tracking path wrappers `.../CL0/https:%2F%2F...%3Ftoken%3DRAW/1`)
    if (parsed.pathname.includes('%')) {
      const segments = parsed.pathname.split('/');
      const nextSegments = segments.map((seg) => {
        if (!seg.includes('%')) return seg;
        const decodedSeg = safeDecodePercentSequences(seg);
        if (decodedSeg !== seg && looksUrlOrQueryLike(decodedSeg)) {
          const sanitizedSeg = sanitizeSensitiveUrl(decodedSeg, depth + 1);
          if (sanitizedSeg !== decodedSeg) {
            modified = true;
            return sanitizedSeg === '[REDACTED]' ? '[REDACTED]' : encodeURIComponent(sanitizedSeg);
          }
        }
        return seg;
      });
      if (modified) {
        parsed.pathname = nextSegments.join('/');
      }
    }

    // Inspect all query parameters (plain, mixed-case, nested, and encoded)
    for (const [key, val] of Array.from(parsed.searchParams.entries())) {
      if (isSensitiveKey(key)) {
        parsed.searchParams.delete(key);
        modified = true;
        continue;
      }

      if (val && looksUrlOrQueryLike(val)) {
        const sanitizedNested = sanitizeSensitiveUrl(val, depth + 1);
        if (sanitizedNested !== val) {
          parsed.searchParams.set(key, sanitizedNested);
          modified = true;
        }
      }
    }

    // Inspect hash fragments (e.g. `#token=RAW` or `#/reset?token=RAW`)
    if (parsed.hash && parsed.hash.length > 1) {
      const rawFrag = parsed.hash.slice(1);
      if (looksUrlOrQueryLike(rawFrag) || /^(?:[^=&]+=)/.test(rawFrag)) {
        const fragInput = rawFrag.includes('?') ? rawFrag : `?${rawFrag}`;
        const cleanedFrag = sanitizeSensitiveUrl(fragInput, depth + 1);
        const normalizedCleaned = rawFrag.includes('?')
          ? cleanedFrag
          : cleanedFrag.startsWith('?')
          ? cleanedFrag.slice(1)
          : cleanedFrag;
        if (normalizedCleaned !== rawFrag) {
          parsed.hash = normalizedCleaned ? `#${normalizedCleaned}` : '';
          modified = true;
        }
      }
    }

    if (!modified) {
      return trimmed;
    }

    if (!hasProtocol) {
      if (bareQuery) {
        return parsed.search.startsWith('?')
          ? `${parsed.search.slice(1)}${parsed.hash}`
          : parsed.hash;
      }
      const pathname = startsWithQueryOnly ? '' : parsed.pathname;
      return `${pathname}${parsed.search}${parsed.hash}`;
    }

    return parsed.toString();
  } catch {
    // Fallback stripping for malformed URL strings that cannot be parsed cleanly
    const decoded = safeDecodePercentSequences(trimmed);
    const candidate = decoded !== trimmed && looksUrlOrQueryLike(decoded) ? decoded : trimmed;
    return candidate
      .replace(
        /([?&])(?:[^=&]*(?:token|secret|password|authorization|api_?key|code)[^=&]*)=[^&#]*/gi,
        '$1'
      )
      .replace(/\?&/, '?')
      .replace(/&&+/g, '&')
      .replace(/[?&](?=#|$)/g, '');
  }
}

/**
 * Recursively sanitizes webhook objects/strings within bounded depth (`MAX_WEBHOOK_OBJECT_DEPTH`)
 * and cycle tracking so raw token-bearing URLs (plain, bare key-value, percent-encoded,
 * or nested) and sensitive keys are redacted before persistence in webhook/event logs.
 * Fails closed when maximum traversal depth or circular references are encountered.
 */
export function sanitizeWebhookPayload<T>(
  value: T,
  depth = 0,
  activeAncestors = new WeakSet<object>()
): T {
  if (typeof value === 'string') {
    if (looksUrlOrQueryLike(value)) {
      return sanitizeSensitiveUrl(value) as unknown as T;
    }
    return value;
  }

  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return value;
  }

  if (depth > MAX_WEBHOOK_OBJECT_DEPTH) {
    return '[REDACTED]' as unknown as T;
  }

  const objRef = value as unknown as object;
  if (activeAncestors.has(objRef)) {
    return '[REDACTED_CIRCULAR]' as unknown as T;
  }

  activeAncestors.add(objRef);
  try {
    if (Array.isArray(value)) {
      return value.map((item) =>
        sanitizeWebhookPayload(item, depth + 1, activeAncestors)
      ) as unknown as T;
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k)) {
        continue;
      }
      out[k] = sanitizeWebhookPayload(v, depth + 1, activeAncestors);
    }
    return out as T;
  } finally {
    activeAncestors.delete(objRef);
  }
}

/**
 * Returns invitation lifetime in milliseconds (defaults to 24 hours).
 */
export function getInvitationExpiryMs(): number {
  const parsed = Number(process.env.ADMIN_INVITATION_EXPIRY_HOURS);
  const hours =
    Number.isFinite(parsed) && parsed >= 1 && parsed <= 168
      ? parsed
      : DEFAULT_INVITATION_EXPIRY_HOURS;
  return hours * 60 * 60 * 1000;
}

/**
 * Returns password-reset token lifetime in milliseconds (defaults to 30 minutes).
 */
export function getPasswordResetExpiryMs(): number {
  const parsed = Number(process.env.ADMIN_PASSWORD_RESET_EXPIRY_MINUTES);
  const minutes =
    Number.isFinite(parsed) && parsed >= 5 && parsed <= 120
      ? parsed
      : DEFAULT_PASSWORD_RESET_EXPIRY_MINUTES;
  return minutes * 60 * 1000;
}

/**
 * Resolves the canonical backend base URL from environment configuration without
 * hardcoding production domains.
 */
export function getAppBaseUrl(): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (appUrl && !appUrl.includes('REPLACE_WITH')) {
    return appUrl.replace(/\/+$/, '');
  }

  const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd) {
    return `https://${vercelProd.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  }

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    return `https://${vercelUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  }

  return 'http://localhost:3000';
}
