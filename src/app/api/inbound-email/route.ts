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

import { NextRequest, NextResponse } from 'next/server';
import {
  isResendWebhookConfigured,
  verifyResendWebhookPayload,
} from '@/lib/resend-webhooks';
import {
  processInboundEmail,
  type InboundReceivedPayload,
} from '@/lib/support/inbound';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'support-inbound-email',
    webhookConfigured: isResendWebhookConfigured(),
    resendApiConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
  });
}

export async function POST(request: NextRequest) {
  if (!isResendWebhookConfigured()) {
    console.error('RESEND_WEBHOOK_SECRET is not configured for inbound email');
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

  let event: InboundReceivedPayload;
  try {
    event = verifyResendWebhookPayload({
      payload,
      id,
      timestamp,
      signature,
    }) as InboundReceivedPayload;
  } catch (err) {
    console.error(
      'Inbound email webhook signature verification failed:',
      err instanceof Error ? err.name : 'unknown'
    );
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  try {
    const result = await processInboundEmail(event);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status ?? 500 }
      );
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
    console.error(
      'Inbound email handler failed:',
      err instanceof Error ? err.message : 'unknown'
    );
    return NextResponse.json({ error: 'Handler failed' }, { status: 500 });
  }
}
