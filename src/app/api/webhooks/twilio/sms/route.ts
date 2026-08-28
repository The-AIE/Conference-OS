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

import { createLogger, logWarn, redactPhone } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  applySmsStop,
  isSmsStopBody,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { isTwilioConfigured, validateTwilioSignature } from '@/lib/twilio';
import { publicAppUrl } from '@/lib/public-app-url';
import { isNextControlFlowError } from '@/lib/api-validation';
import { errorResponseFromUnknown } from '@/lib/errors';

const log = createLogger("twilio-sms-route");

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

/**
 * Twilio always POSTs inbound-SMS webhooks as x-www-form-urlencoded and signs
 * over exactly those params. `params` is only populated (and only trustworthy
 * for signature verification) in that case — the JSON/fallback branches exist
 * for defensive parsing only and are never Twilio-signed.
 */
async function parseTwilioForm(request: NextRequest): Promise<{
  from: string;
  body: string;
  params: Record<string, string> | null;
}> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const form = await request.formData();
    const params: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      params[key] = String(value);
    }
    return {
      from: String(form.get('From') ?? form.get('from') ?? ''),
      body: String(form.get('Body') ?? form.get('body') ?? ''),
      params,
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
      params: null,
    };
  }
  // Fallback: try form then text
  try {
    const form = await request.formData();
    const params: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      params[key] = String(value);
    }
    return {
      from: String(form.get('From') ?? ''),
      body: String(form.get('Body') ?? ''),
      params,
    };
  } catch {
    return { from: '', body: '', params: null };
  }
}

export async function POST(request: NextRequest) {
  try {
    // Always accept the webhook — even when Twilio outbound is unconfigured —
    // so inbound STOP from a previously connected number still works and the
    // endpoint never 500s on missing env.
    const { from, body, params } = await parseTwilioForm(request);

    if (!isSmsStopBody(body)) {
      // Non-STOP inbound: acknowledge quietly (no auto-reply bot here).
      return twimlOk();
    }

    // Verify Twilio's signature before applying any mutation. An unsigned or
    // invalid request is soft-rejected (still 200, no retry-storm) rather than
    // allowed to flip someone else's opt-in state.
    const signature = request.headers.get('x-twilio-signature');
    const webhookUrl = publicAppUrl('/api/webhooks/twilio/sms');
    const isValid =
      params !== null && validateTwilioSignature(signature, webhookUrl, params);
    if (!isValid) {
      log.warn('Twilio SMS webhook: signature verification failed, ignoring');
      return twimlOk();
    }

    const db = prisma as unknown as CommPreferenceDb;
    const result = await applySmsStop(from, db);

    if (!result.ok) {
      log.info('Twilio STOP received but phone could not be normalized', { arg0: isTwilioConfigured() ? '' : '(Twilio outbound unconfigured)' });
      // Honest copy: nothing was recorded. Do not claim the sender is unsubscribed.
      return twimlOk(
        'We could not process that request. Contact the event organizer if you continue to receive messages you did not request.'
      );
    }

    if (result.emailsUpdated.length === 0) {
      // Phone normalized, but no CommPreference/Registration row is linked
      // to it — nothing was durably recorded, and no phone-keyed suppression
      // exists. Do not claim the sender is unsubscribed.
      logWarn(
        'Twilio STOP: no linked email found for phone, opt-out not durably recorded (no phone-keyed suppression exists)',
        { phone: redactPhone(result.phone ?? '') }
      );
      return twimlOk(
        'We could not process that request. Contact the event organizer if you continue to receive messages you did not request.'
      );
    }

    log.info('Twilio STOP applied', {
      phone: redactPhone(result.phone ?? ''),
      emailCount: result.emailsUpdated.length,
    });

    return twimlOk(
      'You are unsubscribed from SMS marketing and event updates. Transactional messages may still be sent when required.'
    );
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error('Twilio SMS webhook failed:', error instanceof Error ? error.name : 'unknown');
    // Never 5xx for STOP — opt-out must be soft-fail at the wire.
    return twimlOk();
  }
}

/** Health / Twilio console GET checks. */
export async function GET() {
  try {
    return NextResponse.json({
      ok: true,
      service: 'twilio-sms-inbound',
      twilioConfigured: isTwilioConfigured(),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
