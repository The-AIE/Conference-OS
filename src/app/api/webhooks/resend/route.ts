/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Resend delivery webhooks (#97).
 *
 * Subscribes (operator-configured) to email.bounced / email.complained /
 * email.suppressed. Verifies Svix signature, suppresses non-transactional
 * email preferences, and marks matching BroadcastRecipient / SpeakerComm rows
 * as BOUNCED.
 *
 * Graceful when RESEND_WEBHOOK_SECRET is unset: returns 503 so the operator
 * notices misconfiguration without silently accepting forged events.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  applyEmailDeliverabilityEvent,
  bounceErrorMessage,
  extractEventRecipients,
  isEmailDeliverabilityEvent,
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
} from '@/lib/resend-webhooks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'resend-webhooks',
    webhookConfigured: isResendWebhookConfigured(),
  });
}

export async function POST(request: NextRequest) {
  if (!isResendWebhookConfigured()) {
    console.error('RESEND_WEBHOOK_SECRET is not configured');
    return NextResponse.json(
      { error: 'Webhook secret not configured' },
      { status: 503 }
    );
  }

  const payload = await request.text();
  const id = request.headers.get('svix-id') ?? '';
  const timestamp = request.headers.get('svix-timestamp') ?? '';
  const signature = request.headers.get('svix-signature') ?? '';

  if (!id || !timestamp || !signature) {
    return NextResponse.json(
      { error: 'Missing svix signature headers' },
      { status: 400 }
    );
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
    console.error(
      'Resend webhook signature verification failed:',
      err instanceof Error ? err.name : 'unknown'
    );
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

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
      const result = await applyEmailDeliverabilityEvent(
        event.type,
        email,
        prisma,
        { errorDetail }
      );
      results.push(result);
    }
  } catch (err) {
    // Do not 5xx after signature OK when possible — log and ack to avoid
    // retry storms on permanent data issues. Transient DB errors should retry.
    console.error(
      'Resend deliverability handler failed:',
      err instanceof Error ? err.name : 'unknown'
    );
    return NextResponse.json({ error: 'Handler failed' }, { status: 500 });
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
}
