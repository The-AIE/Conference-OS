/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { assertNotBot } from '@/lib/bot-protection';
import {
  buildContactEmailBodies,
  CONTACT_MESSAGE_MAX,
  CONTACT_NAME_MAX,
  isContactCategory,
} from '@/lib/contact-form-core';
import { prisma } from '@/lib/db';
import {
  InputSecurityError,
  normalizeEmail,
  stripControlChars,
} from '@/lib/input-security';
import { createLogger } from '@/lib/logger';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { isResendConfigured, sendEmail } from '@/lib/resend';

const log = createLogger('public-contact');

/**
 * POST /api/public/contact
 *
 * Public contact form (#1123). Email-send-only: no ContactSubmission model.
 * Routes to Organization.contactEmail, subject-tagged by category.
 *
 * Protection mirrors /api/subscribe conventions:
 * - publicSensitive rate limit (5/min)
 * - honeypot (`website`)
 * - assertNotBot (same-origin only; path is in BOTID_PROTECTED_PATHS)
 */
export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset(
      'public:contact',
      ip,
      'publicSensitive',
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid request body.' },
        { status: 400 },
      );
    }

    // Honeypot — bots fill this; humans never see it. Fake success.
    const website =
      typeof (body as { website?: unknown }).website === 'string'
        ? (body as { website: string }).website
        : '';
    if (website.length > 0) {
      return NextResponse.json({ success: true });
    }

    const bot = await assertNotBot();
    if (!bot.ok) {
      return NextResponse.json({ error: bot.error }, { status: 403 });
    }

    const rawEmail = (body as { email?: unknown }).email;
    let visitorEmail: string;
    try {
      const normalized = normalizeEmail(rawEmail);
      if (!normalized) {
        return NextResponse.json(
          { error: 'Valid email address is required.' },
          { status: 400 },
        );
      }
      visitorEmail = normalized;
    } catch (err) {
      if (err instanceof InputSecurityError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }

    const rawCategory = (body as { category?: unknown }).category;
    if (!isContactCategory(rawCategory)) {
      return NextResponse.json(
        {
          error:
            'Please select a category: General, Sponsor, Speak, Volunteer, or Partner.',
        },
        { status: 400 },
      );
    }
    const category = rawCategory;

    const rawName = (body as { name?: unknown }).name;
    let visitorName: string | null = null;
    if (typeof rawName === 'string' && rawName.trim()) {
      visitorName = stripControlChars(rawName).trim().slice(0, CONTACT_NAME_MAX);
    }

    const rawMessage = (body as { message?: unknown }).message;
    let message: string | null = null;
    if (typeof rawMessage === 'string' && rawMessage.trim()) {
      message = stripControlChars(rawMessage)
        .trim()
        .slice(0, CONTACT_MESSAGE_MAX);
    }

    const org = await prisma.organization.findFirst({
      select: { contactEmail: true, name: true },
    });
    const to = org?.contactEmail?.trim();
    if (!to) {
      return NextResponse.json(
        {
          error:
            'Contact is not configured for this site. Please try again later.',
        },
        { status: 503 },
      );
    }

    if (!isResendConfigured()) {
      log.warn('contact form: resend unconfigured');
      return NextResponse.json(
        {
          error:
            'Email delivery is temporarily unavailable. Please try again later.',
        },
        { status: 503 },
      );
    }

    const { subject, html, text } = buildContactEmailBodies({
      category,
      visitorEmail,
      visitorName,
      message,
      orgName: org?.name ?? null,
    });

    const delivery = await sendEmail({
      to,
      subject,
      html,
      text,
      replyTo: visitorEmail,
    });

    if (!delivery.success) {
      log.error('contact form: send failed', undefined, {
        code: 'code' in delivery ? delivery.code : 'ERR_EMAIL_002',
      });
      return NextResponse.json(
        {
          error:
            'Could not send your message. Please try again in a few minutes.',
        },
        { status: 502 },
      );
    }

    log.info('contact form submitted', { category });
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error('contact form: unexpected error', err);
    return NextResponse.json(
      { error: 'Something went wrong. Please try again.' },
      { status: 500 },
    );
  }
}
