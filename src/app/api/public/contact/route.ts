/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import { assertNotBot } from '@/lib/bot-protection';
import {
  buildContactOrganizerNotification,
  CONTACT_MESSAGE_MAX,
  CONTACT_NAME_MAX,
  isContactCategory,
} from '@/lib/contact-form-core';
import { prisma } from '@/lib/db';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  InputSecurityError,
  normalizeEmail,
  stripControlChars,
} from '@/lib/input-security';
import { createLogger } from '@/lib/logger';
import { publicAppUrl } from '@/lib/public-app-url';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { persistContactFormIntake } from '@/lib/support/form-intake';

const contactBodySchema = z
  .object({
    website: z.unknown().optional(),
    email: z.unknown().optional(),
    category: z.unknown().optional(),
    name: z.unknown().optional(),
    message: z.unknown().optional(),
    submissionId: z.unknown().optional(),
  })
  .passthrough();

const log = createLogger('public-contact');

/**
 * POST /api/public/contact
 *
 * Public contact form (#1123/#1216). Persists into the featured event's
 * support desk before attempting a best-effort organizer notification.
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

    const body = await parseBody(contactBodySchema, request, {
      message: 'Invalid request body.',
    });
    if (body instanceof Response) return body;

    // Honeypot — bots fill this; humans never see it. Fake success.
    const website = typeof body.website === 'string' ? body.website : '';
    if (website.length > 0) {
      return NextResponse.json({ success: true, saved: true });
    }

    const bot = await assertNotBot();
    if (!bot.ok) {
      return errorResponse('ERR_AUTH_002', { message: bot.error });
    }

    const rawEmail = body.email;
    let visitorEmail: string;
    try {
      const normalized = normalizeEmail(rawEmail);
      if (!normalized) {
        return errorResponse('ERR_API_001', {
          message: 'Valid email address is required.',
        });
      }
      visitorEmail = normalized;
    } catch (err) {
      if (err instanceof InputSecurityError) {
        return errorResponse('ERR_API_001', { message: err.message });
      }
      throw err;
    }

    const rawCategory = body.category;
    if (!isContactCategory(rawCategory)) {
      return errorResponse('ERR_API_001', {
        message:
          'Please select a category: General, Sponsor, Speak, Volunteer, or Partner.',
      });
    }
    const category = rawCategory;

    const rawName = body.name;
    let visitorName: string | null = null;
    if (typeof rawName === 'string' && rawName.trim()) {
      visitorName = stripControlChars(rawName).trim().slice(0, CONTACT_NAME_MAX);
    }

    const rawMessage = body.message;
    let message: string | null = null;
    if (typeof rawMessage === 'string' && rawMessage.trim()) {
      message = stripControlChars(rawMessage)
        .trim()
        .slice(0, CONTACT_MESSAGE_MAX);
    }

    const submissionIdResult = z.string().uuid().safeParse(body.submissionId);
    if (!submissionIdResult.success) {
      return errorResponse('ERR_API_001', {
        message: 'A valid submission identifier is required.',
      });
    }
    const submissionId = submissionIdResult.data.toLowerCase();

    const org = await prisma.organization.findFirst({
      orderBy: { createdAt: 'asc' },
      select: {
        contactEmail: true,
        name: true,
        featuredEvent: { select: { id: true, slug: true } },
      },
    });
    const featuredEvent = org?.featuredEvent;
    if (!featuredEvent) {
      return errorResponse('ERR_EMAIL_001', {
        message:
          'Contact is not configured for a featured event. Please try again later.',
      });
    }

    const persisted = await persistContactFormIntake({
      eventId: featuredEvent.id,
      eventSlug: featuredEvent.slug,
      orgName: org.name,
      submissionId,
      category,
      visitorEmail,
      visitorName,
      message,
    });
    if (!persisted.ok) {
      if (persisted.reason === 'idempotency_conflict') {
        return NextResponse.json(
          {
            success: false,
            error: 'This submission identifier was already used.',
          },
          { status: 409 },
        );
      }
      return errorResponse('ERR_EMAIL_001', {
        message:
          'Contact support is not configured for this event. Please try again later.',
      });
    }

    const to = org.contactEmail?.trim();
    if (!to) {
      log.warn('contact form saved without organizer contact email', {
        caseId: persisted.caseId,
      });
      return NextResponse.json({ success: true, saved: true });
    }
    if (!isResendConfigured()) {
      log.warn('contact form saved while resend unconfigured', {
        caseId: persisted.caseId,
      });
      return NextResponse.json({ success: true, saved: true });
    }

    const caseUrl = publicAppUrl(
      `/organizer/events/${encodeURIComponent(featuredEvent.slug)}/support/cases/${encodeURIComponent(persisted.caseId)}`,
    );
    const { subject, html, text } = buildContactOrganizerNotification({
      category,
      visitorEmail,
      visitorName,
      message,
      orgName: org.name,
      caseNumber: persisted.caseNumber,
      caseUrl,
    });

    const delivery = await sendEmail({
      to,
      subject,
      html,
      text,
      replyTo: visitorEmail,
      idempotencyKey: `contact-form-notify-${submissionId}`,
    });

    if (!delivery.success) {
      log.error('contact form: send failed', undefined, {
        code: 'code' in delivery ? delivery.code : 'ERR_EMAIL_002',
      });
      log.warn('contact form submission remains saved after send failure', {
        caseId: persisted.caseId,
      });
    }

    log.info('contact form submitted', {
      category,
      caseId: persisted.caseId,
      created: persisted.created,
    });
    return NextResponse.json({ success: true, saved: true });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    log.error('contact form: unexpected error', err);
    return errorResponseFromUnknown(err, 'ERR_API_004', {
      message: 'Something went wrong. Please try again.',
    });
  }
}
