import { z } from 'zod';

export const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one number')
  .max(100, 'Password cannot exceed 100 characters');

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Email is required')
    .email('Please enter a valid email address')
    .toLowerCase(),
  password: z
    .string()
    .min(1, 'Password is required')
    .min(6, 'Password must be at least 6 characters'),
});

export const registerSuperAdminSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name cannot exceed 100 characters'),
    email: z
      .string()
      .trim()
      .min(1, 'Email address is required')
      .email('Please enter a valid email address')
      .toLowerCase(),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your password'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

export const createAdminSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Full name must be at least 2 characters')
    .max(100, 'Full name cannot exceed 100 characters'),
  email: z
    .string()
    .trim()
    .min(1, 'Email address is required')
    .email('Please enter a valid email address')
    .toLowerCase(),
  initialPassword: strongPasswordSchema,
});

export const updateAdminSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name cannot exceed 100 characters')
      .optional(),
    email: z
      .string()
      .trim()
      .min(1, 'Email address is required')
      .email('Please enter a valid email address')
      .toLowerCase()
      .optional(),
  })
  .refine((data) => data.name !== undefined || data.email !== undefined, {
    message: 'Provide at least one profile field to update.',
  });

export const updateAdminStatusSchema = z.object({
  isActive: z.boolean({ message: 'isActive must be a boolean value' }),
});

export const resetAdminPasswordSchema = z.object({
  newPassword: strongPasswordSchema,
  requirePasswordChange: z.boolean().optional().default(true),
});

export const changeOwnPasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must differ from the current password',
    path: ['newPassword'],
  });

export const inviteAdminSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Email address is required')
    .email('Please enter a valid email address')
    .toLowerCase(),
});

export const acceptInvitationSchema = z
  .object({
    token: z.string().trim().min(16, 'Invalid or missing invitation token'),
    name: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name cannot exceed 100 characters'),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your password'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

export const forgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'Email address is required')
    .email('Please enter a valid email address')
    .toLowerCase(),
});

export const completePasswordResetSchema = z
  .object({
    token: z.string().trim().min(16, 'Invalid or missing password reset token'),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

export const enquirySubmissionSchema = z.object({
  formType: z.enum(['private_enquiry', 'contact']).default('private_enquiry'),
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  title: z.string().trim().max(100).optional().nullable(),
  email: z.string().trim().email('Invalid email address').toLowerCase(),
  company: z.string().trim().max(150).optional().nullable(),
  areaOfInterest: z.string().trim().max(200).optional().nullable(),
  message: z.string().trim().min(10, 'Message must be at least 10 characters').max(5000),
  sourcePage: z.string().trim().url().optional().default('https://sofisam-seven.vercel.app/'),
});

export const contactSubmissionSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().email('Invalid email address').toLowerCase(),
  company: z.string().trim().max(150).optional().nullable(),
  message: z.string().trim().min(10, 'Message must be at least 10 characters').max(5000),
  sourcePage: z.string().trim().url().optional().default('https://sofisam-seven.vercel.app/contact'),
});

export const newsletterSubmissionSchema = z.object({
  email: z.string().trim().email('Invalid email address').toLowerCase(),
  sourcePage: z.string().trim().url().optional().default('https://sofisam-seven.vercel.app/'),
});

/**
 * Safely parses and clamps `page` and `limit` query parameters so malformed,
 * non-numeric, or negative inputs never produce `NaN` in MongoDB `.skip()` / `.limit()`.
 */
export function parsePaginationParams(
  searchParams: URLSearchParams,
  options?: { defaultLimit?: number; maxLimit?: number }
): { page: number; limit: number; skip: number } {
  const defaultLimit = options?.defaultLimit ?? 10;
  const maxLimit = options?.maxLimit ?? 100;

  const pageRaw = Number.parseInt(searchParams.get('page') || '', 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;

  const limitRaw = Number.parseInt(searchParams.get('limit') || '', 10);
  const limit =
    Number.isFinite(limitRaw) && limitRaw >= 1
      ? Math.min(limitRaw, maxLimit)
      : defaultLimit;

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export type JsonObjectParseResult =
  | { success: true; data: Record<string, unknown> }
  | { success: false; error: string };

/**
 * Safely parses a request JSON object body without allowing malformed JSON,
 * empty bodies, JSON `null`, arrays, or primitives to throw into generic
 * HTTP 500 error handlers.
 */
export async function safeParseJsonObject(
  request: { text: () => Promise<string> },
  invalidMessage = 'Invalid request payload. Expected a JSON object.'
): Promise<JsonObjectParseResult> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { success: false, error: invalidMessage };
  }

  if (!rawText || !rawText.trim()) {
    return { success: false, error: invalidMessage };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { success: false, error: invalidMessage };
    }
    return { success: true, data: parsed as Record<string, unknown> };
  } catch {
    return { success: false, error: invalidMessage };
  }
}
