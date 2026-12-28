import mongoose from 'mongoose';
import AdminActivityLog, { AdminActivityAction } from '@/models/AdminActivityLog';

const SENSITIVE_KEY_PATTERN =
  /password|hash|token|jwt|cookie|secret|authorization/i;

function sanitizeMetadata(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      sanitized[key] = sanitizeMetadata(value);
    } else if (Array.isArray(value)) {
      sanitized[key] = value.filter(
        (item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
      );
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null ||
      value instanceof Date
    ) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export async function recordAdminActivity(params: {
  actorId: string;
  targetId: string;
  action: AdminActivityAction;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (
    !mongoose.Types.ObjectId.isValid(params.actorId) ||
    !mongoose.Types.ObjectId.isValid(params.targetId)
  ) {
    return;
  }

  try {
    await AdminActivityLog.create({
      actorId: new mongoose.Types.ObjectId(params.actorId),
      targetId: new mongoose.Types.ObjectId(params.targetId),
      action: params.action,
      metadata: sanitizeMetadata(params.metadata),
    });
  } catch (err) {
    console.error('Failed to record admin activity log:', err);
  }
}
