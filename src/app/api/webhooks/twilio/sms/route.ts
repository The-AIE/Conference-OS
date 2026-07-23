/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Twilio inbound SMS webhook — honors STOP (and common variants) by flipping
 * CommPreference sms marketing + event_updates to optedIn=false.
 *
 * Graceful when Twilio is unconfigured: endpoint always responds 200 so
 * Twilio does not retry-storm; no crash if env is missing.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  applySmsStop,
  isSmsStopBody,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { isTwilioConfigured } from '@/lib/twilio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** TwiML empty response (Twilio accepts empty body or minimal TwiML). */
function twimlOk(message?: string): NextResponse {
  const body = message
    ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`
    : '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
  return new NextResponse(body, {
    status: 200,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function parseTwilioForm(
  request: NextRequest
): Promise<{ from: string; body: string }> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const form = await request.formData();
    return {
      from: String(form.get('From') ?? form.get('from') ?? ''),
      body: String(form.get('Body') ?? form.get('body') ?? ''),
    };
  }
  if (contentType.includes('application/json')) {
    const json = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    return {
      from: String(json.From ?? json.from ?? ''),
      body: String(json.Body ?? json.body ?? ''),
    };
  }
  // Fallback: try form then text
  try {
    const form = await request.formData();
    return {
      from: String(form.get('From') ?? ''),
      body: String(form.get('Body') ?? ''),
    };
  } catch {
    return { from: '', body: '' };
  }
}

export async function POST(request: NextRequest) {
  try {
    // Always accept the webhook — even when Twilio outbound is unconfigured —
    // so inbound STOP from a previously connected number still works and the
    // endpoint never 500s on missing env.
    const { from, body } = await parseTwilioForm(request);

    if (!isSmsStopBody(body)) {
      // Non-STOP inbound: acknowledge quietly (no auto-reply bot here).
      return twimlOk();
    }

    const db = prisma as unknown as CommPreferenceDb;
    const result = await applySmsStop(from, db);

    if (!result.ok) {
      console.info(
        'Twilio STOP received but phone could not be normalized',
        isTwilioConfigured() ? '' : '(Twilio outbound unconfigured)'
      );
      return twimlOk(
        'You are unsubscribed from SMS updates. Reply START only if your organizer supports re-subscribe.'
      );
    }

    console.info(
      `Twilio STOP applied for ${result.phone}: ${result.emailsUpdated.length} email(s)`
    );

    return twimlOk(
      'You are unsubscribed from SMS marketing and event updates. Transactional messages may still be sent when required.'
    );
  } catch (error) {
    console.error(
      'Twilio SMS webhook failed:',
      error instanceof Error ? error.name : 'unknown'
    );
    // Never 5xx for STOP — opt-out must be soft-fail at the wire.
    return twimlOk();
  }
}

/** Health / Twilio console GET checks. */
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'twilio-sms-inbound',
    twilioConfigured: isTwilioConfigured(),
  });
}
