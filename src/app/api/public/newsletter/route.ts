import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectToDatabase from '@/lib/mongodb';
import NewsletterSubscriber from '@/models/NewsletterSubscriber';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';
import { safeParseJsonObject } from '@/lib/validation';
import { checkRateLimit, getClientIp, getRateLimitKey, recordFailedAttempt } from '@/lib/rateLimit';
import { scheduleBackgroundTask } from '@/lib/background';
import { sendNewsletterConfirmation } from '@/lib/email';

export const dynamic = 'force-dynamic';

export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get('origin');
  return handleCorsPreflight(origin);
}

const newsletterSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
  consent: z.boolean().optional().default(true),
  sourcePage: z.string().trim().optional().default('/contact'),
  _hp: z.string().optional(),
});

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  const corsHeaders = getCorsHeaders(origin);

  try {
    const clientIp = getClientIp(request);
    const rateLimitKey = getRateLimitKey('publicNewsletter', clientIp);

    // Connect to database BEFORE rate-limit check so cold starts evaluate persistent MongoDB records
    try {
      await connectToDatabase();
    } catch (dbErr: unknown) {
      console.error('Database connection failed in public newsletter route:', dbErr);
      return NextResponse.json(
        { error: 'Database service unavailable. Please try again later.' },
        { status: 503, headers: corsHeaders }
      );
    }

    // Rate limiting: max 5 invalid attempts per 15 minutes per IP (see src/lib/rateLimit.ts)
    const rateLimit = await checkRateLimit(rateLimitKey);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait a moment.' },
        { status: 429, headers: corsHeaders }
      );
    }

    const parsedJson = await safeParseJsonObject(request, 'Invalid newsletter request payload.');
    if (!parsedJson.success) {
      return NextResponse.json(
        { error: parsedJson.error },
        { status: 400, headers: corsHeaders }
      );
    }

    const body = parsedJson.data;

    // Honeypot check
    if (typeof body._hp === 'string' && body._hp.trim().length > 0) {
      return NextResponse.json(
        { success: true, message: 'Thank you for subscribing.' },
        { status: 200, headers: corsHeaders }
      );
    }

    const parsed = newsletterSchema.safeParse(body);
    if (!parsed.success) {
      await recordFailedAttempt(rateLimitKey);
      const firstErr = parsed.error.issues[0]?.message || 'Invalid email address.';
      return NextResponse.json({ error: firstErr }, { status: 400, headers: corsHeaders });
    }

    const { email, consent, sourcePage } = parsed.data;

    const existing = await NewsletterSubscriber.findOne({ email });
    if (existing) {
      if (existing.status === 'active') {
        return NextResponse.json(
          {
            success: true,
            message: 'You are already subscribed to SOFISAM Strategic Insights.',
          },
          { status: 200, headers: corsHeaders }
        );
      } else {
        // Resubscribe with fresh consent
        existing.status = 'active';
        existing.consent = consent;
        existing.subscribedAt = new Date();
        existing.unsubscribedAt = undefined;
        await existing.save();

        scheduleBackgroundTask('newsletter-resubscribe-email', async () => {
          await sendNewsletterConfirmation(email);
        });

        return NextResponse.json(
          {
            success: true,
            message: 'Your subscription to SOFISAM Strategic Insights has been reactivated.',
          },
          { status: 200, headers: corsHeaders }
        );
      }
    }

    // Create new subscriber
    const newSubscriber = new NewsletterSubscriber({
      email,
      status: 'active',
      consent,
      sourcePage: sourcePage || 'https://sofisam-seven.vercel.app/contact',
      subscribedAt: new Date(),
    });

    await newSubscriber.save();

    // Schedule confirmation email via Next.js after()
    scheduleBackgroundTask('newsletter-subscribe-email', async () => {
      await sendNewsletterConfirmation(email);
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Thank you for subscribing to SOFISAM Strategic Insights.',
      },
      { status: 201, headers: corsHeaders }
    );
  } catch (error: unknown) {
    console.error('Error in newsletter subscription:', error);
    return NextResponse.json(
      { error: 'An unexpected internal error occurred. Please try again later.' },
      { status: 500, headers: corsHeaders }
    );
  }
}
