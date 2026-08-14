/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Resend inbound email webhook (#877).
 *
 * Operator configures MX on a support subdomain and points Resend's
 * `email.received` webhook here. Signature-verified via the same
 * RESEND_WEBHOOK_SECRET path as /api/webhooks/resend (deliverability).
 *
 * Pipeline (see src/lib/support/inbound.ts JSDoc):
 *   parse → Message-ID dedupe → thread-match / reopen → routing → General
 *   → CRM link → sanitize HTML → UploadThing attachments.
 *
 * Naming: creates SupportCase rows — never "tickets".
 */

import { createLogger } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
} from '@/lib/resend-webhooks';
import {
  processInboundEmail,
  type InboundReceivedPayload,
} from '@/lib/support/inbound';
import { isNextControlFlowError, parseValue } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';

const log = createLogger("api-inbound-email-route");

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    return NextResponse.json({
      ok: true,
      service: 'support-inbound-email',
      webhookConfigured: isResendWebhookConfigured(),
      resendApiConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!isResendWebhookConfigured()) {
      log.error('RESEND_WEBHOOK_SECRET is not configured for inbound email');
      return errorResponse('ERR_INT_001', {
        message: 'Webhook secret not configured',
      });
    }

    const payload = await request.text();
    const id = request.headers.get('svix-id') ?? '';
    const timestamp = request.headers.get('svix-timestamp') ?? '';
    const signature = request.headers.get('svix-signature') ?? '';

    if (!id || !timestamp || !signature) {
      return errorResponse('ERR_EMAIL_003');
    }

    let event: InboundReceivedPayload;
    try {
      event = verifyResendWebhookPayload({
        payload,
        id,
        timestamp,
        signature,
      }) as InboundReceivedPayload;
    } catch (err) {
      log.error(
        'Inbound email webhook signature verification failed:',
        err instanceof Error ? err.name : 'unknown'
      );
      return errorResponse('ERR_EMAIL_004', { message: 'Invalid signature' });
    }

    const verified = parseValue(z.unknown(), event);
    if (verified instanceof Response) return verified;

    try {
      const result = await processInboundEmail(event);
      if (!result.ok) {
        if (result.status === 503) {
          return errorResponse('ERR_EMAIL_001', { message: result.error });
        }
        if (result.status === 502) {
          return errorResponse('ERR_INT_002', { message: result.error });
        }
        return errorResponse('ERR_API_001', { message: result.error });
      }
      return NextResponse.json({
        received: true,
        ...result,
      });
    } catch (err) {
      // Unique violation on messageId = concurrent replay; treat as duplicate.
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      if (code === 'P2002') {
        return NextResponse.json({
          received: true,
          ok: true,
          outcome: 'duplicate',
        });
      }
      log.error(
        'Inbound email handler failed:',
        err instanceof Error ? err.message : 'unknown'
      );
      return errorResponse('ERR_API_004', { message: 'Handler failed' });
    }
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
