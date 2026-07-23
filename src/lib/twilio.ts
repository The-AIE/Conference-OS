/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Optional SMS via Twilio, called from the group-messaging suite. Env-gated
 * like every other integration (non-negotiable contract: only DATABASE_URL is
 * required). No `twilio` npm dependency — we hit the REST API with fetch so the
 * build stays install-free. When unconfigured, sends degrade gracefully to
 * { success: false, skipped: true } rather than throwing.
 *
 * Env:
 *   TWILIO_ACCOUNT_SID          — required to enable SMS
 *   TWILIO_AUTH_TOKEN           — required to enable SMS
 *   TWILIO_MESSAGING_SERVICE_SID  (preferred sender) OR
 *   TWILIO_PHONE_NUMBER         — E.164 sender number (canonical), or the
 *   legacy-compatible TWILIO_FROM_NUMBER alias
 */

import { createHmac, timingSafeEqual } from 'crypto';
import { ERROR_CODES } from '@/lib/errors';
import { createLogger } from '@/lib/logger';

const log = createLogger('twilio');

interface TwilioConfig {
  accountSid: string;
  authToken: string;
  messagingServiceSid: string;
  fromNumber: string;
}

function getTwilioConfig(): TwilioConfig {
  return {
    accountSid: process.env.TWILIO_ACCOUNT_SID?.trim() ?? '',
    authToken: process.env.TWILIO_AUTH_TOKEN?.trim() ?? '',
    messagingServiceSid:
      process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() ?? '',
    fromNumber:
      process.env.TWILIO_PHONE_NUMBER?.trim() ||
      process.env.TWILIO_FROM_NUMBER?.trim() ||
      '',
  };
}

export function isTwilioConfigured(): boolean {
  const config = getTwilioConfig();
  return Boolean(
    config.accountSid &&
      config.authToken &&
      (config.messagingServiceSid || config.fromNumber)
  );
}

/**
 * Validate an inbound Twilio webhook's `X-Twilio-Signature` per Twilio's
 * request-validation spec: HMAC-SHA1 (auth token as key) over the full
 * webhook URL with all POST params sorted by key and appended as `key+value`,
 * base64-encoded, compared in constant time. See
 * https://www.twilio.com/docs/usage/security#validating-requests
 *
 * Returns false (never throws) when unconfigured or the signature is
 * missing/malformed — callers should treat that as "reject the mutation,
 * still 200 the webhook" so Twilio doesn't retry-storm.
 */
export function validateTwilioSignature(
  signature: string | null | undefined,
  url: string,
  params: Record<string, string>
): boolean {
  const config = getTwilioConfig();
  if (!signature || !config.authToken) return false;

  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);

  const expected = createHmac('sha1', config.authToken)
    .update(data, 'utf8')
    .digest('base64');

  const expectedBuf = Buffer.from(expected);
  const signatureBuf = Buffer.from(signature);
  if (expectedBuf.length !== signatureBuf.length) return false;
  return timingSafeEqual(expectedBuf, signatureBuf);
}

export interface SendSmsResult {
  success: boolean;
  skipped?: boolean;
  sid?: string;
  error?: string;
  /** Registry code when success is false (#516). */
  code?: string;
}

/**
 * Normalize a phone number to a naive E.164. Accepts already-formatted
 * numbers, US 10-digit, and US 11-digit (leading 1). Returns null when it
 * can't confidently format — the caller then skips that recipient.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("+")) {
    const digits = trimmed.slice(1).replace(/\D/g, "");
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export async function sendSms({
  to,
  body,
}: {
  to: string;
  body: string;
}): Promise<SendSmsResult> {
  const config = getTwilioConfig();
  if (
    !config.accountSid ||
    !config.authToken ||
    (!config.messagingServiceSid && !config.fromNumber)
  ) {
    return {
      success: false,
      skipped: true,
      error: ERROR_CODES.ERR_SMS_001.message,
      code: 'ERR_SMS_001',
    };
  }

  const normalized = normalizePhone(to);
  if (!normalized) {
    return {
      success: false,
      error: ERROR_CODES.ERR_SMS_002.message,
      code: 'ERR_SMS_002',
    };
  }
  const text = body.trim();
  if (!text || text.length > 1_600) {
    return {
      success: false,
      error: ERROR_CODES.ERR_SMS_004.message,
      code: 'ERR_SMS_004',
    };
  }

  const params = new URLSearchParams();
  params.set('To', normalized);
  params.set('Body', text);
  if (config.messagingServiceSid) {
    params.set('MessagingServiceSid', config.messagingServiceSid);
  } else {
    params.set('From', config.fromNumber);
  }

  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(
            `${config.accountSid}:${config.authToken}`
          ).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
        signal: AbortSignal.timeout(10_000),
      }
    );

    const data = (await res.json().catch(() => ({}))) as {
      sid?: string;
    };

    if (!res.ok) {
      log.error('Twilio rejected SMS delivery', undefined, {
        code: 'ERR_SMS_003',
        status: res.status,
      });
      return {
        success: false,
        error: `Twilio rejected the message (${res.status})`,
        code: 'ERR_SMS_003',
      };
    }

    return { success: true, sid: data.sid };
  } catch (error) {
    log.error('sendSms failed', error, { code: 'ERR_SMS_003' });
    return {
      success: false,
      error: ERROR_CODES.ERR_SMS_003.message,
      code: 'ERR_SMS_003',
    };
  }
}
