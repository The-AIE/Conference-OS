/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Verify Svix signatures on operator-configured Resend bounce, complaint, and suppression events
 * before suppressing nontransactional email preferences. Mark the SpeakerComm row
 * the event names, and do not rewrite acceptance rows when it names none.
 * Return 503 when RESEND_WEBHOOK_SECRET is absent so misconfiguration is
 * visible and forged events are not accepted.
 */

import { createLogger } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import {
  applyEmailDeliverabilityEvent,
  bounceErrorMessage,
  extractEventRecipients,
  extractSpeakerCommId,
  isEmailDeliverabilityEvent,
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
} from '@/lib/resend-webhooks';
import { isNextControlFlowError, parseValue } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';

const log = createLogger("webhooks-resend-route");

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    return NextResponse.json({
      ok: true,
      service: 'resend-webhooks',
      webhookConfigured: isResendWebhookConfigured(),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!isResendWebhookConfigured()) {
      log.error('RESEND_WEBHOOK_SECRET is not configured');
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

    let event: { type: string };
    try {
      event = verifyResendWebhookPayload({
        payload,
        id,
        timestamp,
        signature,
      }) as { type: string };
    } catch (err) {
      log.error(
        'Resend webhook signature verification failed:',
        err instanceof Error ? err.name : 'unknown'
      );
      return errorResponse('ERR_EMAIL_004', { message: 'Invalid signature' });
    }

    const verified = parseValue(z.unknown(), event);
    if (verified instanceof Response) return verified;

    if (!isEmailDeliverabilityEvent(event.type)) {
      // Acknowledge other event types so Resend does not retry forever.
      return NextResponse.json({ received: true, handled: false });
    }

    const recipients = extractEventRecipients(event);
    if (recipients.length === 0) {
      return NextResponse.json({ received: true, handled: false, reason: 'no_recipients' });
    }

    const errorDetail = bounceErrorMessage(event);
    const results = [];

    try {
      for (const email of recipients) {
        const speakerCommId = extractSpeakerCommId(event);
        const result = await applyEmailDeliverabilityEvent(
          event.type,
          email,
          prisma,
          speakerCommId ? { errorDetail, speakerCommId } : { errorDetail }
        );
        results.push(result);
      }
    } catch (err) {
      // Do not 5xx after signature OK when possible — log and ack to avoid
      // retry storms on permanent data issues. Transient DB errors should retry.
      log.error(
        'Resend deliverability handler failed:',
        err instanceof Error ? err.name : 'unknown'
      );
      return errorResponse('ERR_API_004', { message: 'Handler failed' });
    }

    return NextResponse.json({
      received: true,
      handled: true,
      type: event.type,
      results: results.map((r) => ({
        email: r.email,
        ok: r.ok,
        broadcastRecipientsUpdated: r.broadcastRecipientsUpdated,
        speakerCommsUpdated: r.speakerCommsUpdated,
      })),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
