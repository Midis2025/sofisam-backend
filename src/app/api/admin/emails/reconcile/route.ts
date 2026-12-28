import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, toAuthErrorResponse } from '@/lib/auth';
import { verifyAdminCsrf } from '@/lib/csrf';
import { reconcileEmailsWithResend } from '@/lib/email-reconciliation';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const csrfError = verifyAdminCsrf(req);
    if (csrfError) {
      return csrfError;
    }

    await requireSuperAdmin();

    let targetId: string | undefined;
    try {
      const body = await req.json();
      if (body?.id) targetId = body.id;
    } catch {
      // Empty body is fine — reconciles all
    }

    const result = await reconcileEmailsWithResend(targetId);

    return NextResponse.json({
      success: true,
      message: `Reconciled ${result.updatedCount} of ${result.totalChecked} email logs against Resend.`,
      data: result,
    });
  } catch (error: unknown) {
    const authErr = toAuthErrorResponse(error);
    if (authErr) return authErr;
    console.error('Error reconciling email logs:', error);
    return NextResponse.json(
      { error: 'Failed to reconcile email logs. Please try again later.' },
      { status: 500 }
    );
  }
}
