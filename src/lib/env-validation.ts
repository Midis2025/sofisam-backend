/**
 * Edge-safe environment validation helpers shared across Node API routes and
 * Next.js middleware without introducing Node/Mongoose runtime dependencies.
 */

const JWT_PLACEHOLDER_PATTERN = /replace_with/i;
const RESEND_API_KEY_PLACEHOLDER_PATTERN = /replace_with|re_your_/i;
const RESEND_WEBHOOK_SECRET_PLACEHOLDER_PATTERN = /replace_with|whsec_your_/i;

/**
 * Returns the encoded HS256 JWT signing secret when `JWT_SECRET` is configured
 * with a non-empty, non-placeholder value, or `null` otherwise.
 * Distinguishes omitted arguments (reads `process.env.JWT_SECRET`) from explicit `undefined`.
 */
export function getValidatedJwtSecret(rawSecret?: string): Uint8Array | null {
  const secret = arguments.length === 0 ? process.env.JWT_SECRET : rawSecret;
  if (!secret || !secret.trim() || JWT_PLACEHOLDER_PATTERN.test(secret)) {
    return null;
  }
  return new TextEncoder().encode(secret);
}

/**
 * Returns true when `RESEND_API_KEY` is non-empty and does not contain known
 * placeholder patterns (`REPLACE_WITH`, `re_your_`).
 * Distinguishes omitted arguments (reads `process.env.RESEND_API_KEY`) from explicit `undefined`.
 */
export function isConfiguredResendApiKey(rawKey?: string): boolean {
  const key = arguments.length === 0 ? process.env.RESEND_API_KEY : rawKey;
  const trimmed = key?.trim();
  if (!trimmed || RESEND_API_KEY_PLACEHOLDER_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

/**
 * Returns true when `RESEND_WEBHOOK_SECRET` is non-empty and does not contain
 * known placeholder patterns (`REPLACE_WITH`, `whsec_your_`).
 * Distinguishes omitted arguments (reads `process.env.RESEND_WEBHOOK_SECRET`) from explicit `undefined`.
 */
export function isConfiguredResendWebhookSecret(rawSecret?: string): boolean {
  const secret = arguments.length === 0 ? process.env.RESEND_WEBHOOK_SECRET : rawSecret;
  const trimmed = secret?.trim();
  if (!trimmed || RESEND_WEBHOOK_SECRET_PLACEHOLDER_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}
