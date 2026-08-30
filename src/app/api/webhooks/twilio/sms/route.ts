/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Twilio inbound SMS webhook — honors STOP (and common variants) by flipping
 * CommPreference sms marketing + event_updates to optedIn=false, and START/
 * UNSTOP by restoring optedIn=true (the CONFIRMED re-subscribe state).
 *
 * Graceful when Twilio is unconfigured: endpoint always responds 200 so
 * Twilio does not retry-storm; no crash if env is missing.
 */

import { createLogger, logWarn, redactPhone } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  applySmsStart,
  applySmsStop,
  isSmsStartBody,
  isSmsStopBody,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { isTwilioConfigured, validateTwilioSignature } from '@/lib/twilio';
import { IdempotencyInProgressError, withIdempotency } from '@/lib/idempotency';
import { publicAppUrl } from '@/lib/public-app-url';
import { isNextControlFlowError } from '@/lib/api-validation';
import { errorResponseFromUnknown } from '@/lib/errors';

/** Idempotency scope for inbound STOP processing keyed by Twilio MessageSid. */
export const TWILIO_SMS_STOP_IDEMPOTENCY_SCOPE = 'twilio.sms.stop';
/** Idempotency scope for inbound START/UNSTOP processing keyed by MessageSid. */
export const TWILIO_SMS_START_IDEMPOTENCY_SCOPE = 'twilio.sms.start';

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

    const isStop = isSmsStopBody(body);
    const isStart = isSmsStartBody(body);
    if (!isStop && !isStart) {
      // Neither STOP nor START: acknowledge quietly (no auto-reply bot here).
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

    const messageSid =
      typeof params?.MessageSid === 'string' ? params.MessageSid.trim() : '';

    const cannotProcessReply =
      'We could not process that request. Contact the event organizer if you continue to receive messages you did not request.';

    const applyStop = async (): Promise<{ reply: string | null }> => {
      const db = prisma as unknown as CommPreferenceDb;
      const result = await applySmsStop(from, db);

      if (!result.ok) {
        log.info('Twilio STOP received but phone could not be normalized', { arg0: isTwilioConfigured() ? '' : '(Twilio outbound unconfigured)' });
        // Honest copy: nothing was recorded. Do not claim the sender is unsubscribed.
        return {
          reply: cannotProcessReply,
        };
      }

      if (result.emailsUpdated.length === 0) {
        // Phone normalized, but no CommPreference/Registration row is linked
        // to it — nothing was durably recorded, and no phone-keyed suppression
        // exists. Do not claim the sender is unsubscribed.
        logWarn(
          'Twilio STOP: no linked email found for phone, opt-out not durably recorded (no phone-keyed suppression exists)',
          { phone: redactPhone(result.phone ?? '') }
        );
        return {
          reply: cannotProcessReply,
        };
      }

      log.info('Twilio STOP applied', {
        phone: redactPhone(result.phone ?? ''),
        emailCount: result.emailsUpdated.length,
      });

      return {
        reply:
          'You are unsubscribed from SMS marketing and event updates. Transactional messages may still be sent when required.',
      };
    };

    const applyStart = async (): Promise<{ reply: string | null }> => {
      const db = prisma as unknown as CommPreferenceDb;
      const result = await applySmsStart(from, db);

      if (!result.ok) {
        log.info('Twilio START received but phone could not be normalized', { arg0: isTwilioConfigured() ? '' : '(Twilio outbound unconfigured)' });
        return { reply: cannotProcessReply };
      }

      if (result.emailsUpdated.length === 0) {
        logWarn(
          'Twilio START: no linked email found for phone, opt-in not durably recorded',
          { phone: redactPhone(result.phone ?? '') }
        );
        return { reply: cannotProcessReply };
      }

      log.info('Twilio START applied', {
        phone: redactPhone(result.phone ?? ''),
        emailCount: result.emailsUpdated.length,
      });

      return {
        reply:
          'You are re-subscribed to SMS marketing and event updates. Reply STOP to unsubscribe.',
      };
    };

    const runIdempotent = async (
      scope: string,
      apply: () => Promise<{ reply: string | null }>,
      inFlightLog: string
    ): Promise<{ reply: string | null }> => {
      if (!messageSid) return apply();
      return withIdempotency(
        {
          scope,
          key: messageSid,
          payload: { messageSid },
        },
        apply
      ).catch(async (error) => {
        if (!(error instanceof IdempotencyInProgressError)) throw error;
        // The claim+effect pair is not transactional: a peer can crash
        // after claiming but before running the effect, leaving a CLAIMED
        // row that will not go stale for 15 minutes — far longer than
        // this wait (30s) or Twilio's own retry window. Silently giving
        // up here would permanently drop a genuine STOP/START. Both
        // applyStop and applyStart are fully idempotent (they only upsert
        // CommPreference rows; no other side effects), so it is always
        // safe to run directly rather than leave the request unprocessed.
        log.warn(inFlightLog, { messageSid });
        return apply();
      });
    };

    // STOP always wins over START when both would match (they never do on
    // a single-token body, but keep the priority explicit).
    const outcome = isStop
      ? await runIdempotent(
          TWILIO_SMS_STOP_IDEMPOTENCY_SCOPE,
          applyStop,
          'Twilio STOP: idempotency claim in-flight past wait window, applying directly'
        )
      : await runIdempotent(
          TWILIO_SMS_START_IDEMPOTENCY_SCOPE,
          applyStart,
          'Twilio START: idempotency claim in-flight past wait window, applying directly'
        );

    return twimlOk(outcome.reply ?? undefined);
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
