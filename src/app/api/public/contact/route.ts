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
  buildContactEmailBodies,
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
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { isResendConfigured, sendEmail } from '@/lib/resend';

const contactBodySchema = z
  .object({
    website: z.unknown().optional(),
    email: z.unknown().optional(),
    category: z.unknown().optional(),
    name: z.unknown().optional(),
    message: z.unknown().optional(),
  })
  .passthrough();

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

    const body = await parseBody(contactBodySchema, request, {
      message: 'Invalid request body.',
    });
    if (body instanceof Response) return body;

    // Honeypot — bots fill this; humans never see it. Fake success.
    const website = typeof body.website === 'string' ? body.website : '';
    if (website.length > 0) {
      return NextResponse.json({ success: true });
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

    const org = await prisma.organization.findFirst({
      select: { contactEmail: true, name: true },
    });
    const to = org?.contactEmail?.trim();
    if (!to) {
      return errorResponse('ERR_EMAIL_001', {
        message:
          'Contact is not configured for this site. Please try again later.',
      });
    }

    if (!isResendConfigured()) {
      log.warn('contact form: resend unconfigured');
      return errorResponse('ERR_EMAIL_001', {
        message:
          'Email delivery is temporarily unavailable. Please try again later.',
      });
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
      return errorResponse('ERR_EMAIL_002', {
        message:
          'Could not send your message. Please try again in a few minutes.',
      });
    }

    log.info('contact form submitted', { category });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    log.error('contact form: unexpected error', err);
    return errorResponseFromUnknown(err, 'ERR_API_004', {
      message: 'Something went wrong. Please try again.',
    });
  }
}
