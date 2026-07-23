/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createHmac } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isTwilioConfigured,
  normalizePhone,
  sendSms,
  validateTwilioSignature,
} from '@/lib/twilio';

const ENV_KEYS = [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_MESSAGING_SERVICE_SID',
  'TWILIO_PHONE_NUMBER',
  'TWILIO_FROM_NUMBER',
] as const;
const originalEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
);

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Twilio SMS adapter', () => {
  it('normalizes supported phone formats and rejects ambiguous values', () => {
    expect(normalizePhone('(919) 555-0123')).toBe('+19195550123');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('555-123')).toBeNull();
    expect(normalizePhone(`+${'1'.repeat(16)}`)).toBeNull();
  });

  it('degrades gracefully without configuration', async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    expect(isTwilioConfigured()).toBe(false);
    await expect(sendSms({ to: '+19195550123', body: 'Update' })).resolves.toEqual(
      {
        success: false,
        skipped: true,
        error: 'SMS is not configured',
        code: 'ERR_SMS_001',
      }
    );
  });

  it('uses the configured sender without exposing provider payloads on failure', async () => {
    process.env.TWILIO_ACCOUNT_SID = 'AC_test';
    process.env.TWILIO_AUTH_TOKEN = 'secret-token';
    process.env.TWILIO_PHONE_NUMBER = '+19195550000';
    delete process.env.TWILIO_FROM_NUMBER;
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'private provider detail' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(sendSms({ to: '919-555-0123', body: 'Update' })).resolves.toEqual({
      success: false,
      error: 'Twilio rejected the message (400)',
      code: 'ERR_SMS_003',
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(init.body)).toContain('To=%2B19195550123');
    expect(String(init.body)).toContain('From=%2B19195550000');
    expect(String(init.body)).not.toContain('secret-token');
  });
});

describe('validateTwilioSignature', () => {
  const url = 'https://example.com/api/webhooks/twilio/sms';
  const params = { Body: 'STOP', From: '+19195550123', To: '+19195559999' };

  function signFor(authToken: string): string {
    const data = Object.keys(params)
      .sort()
      .reduce(
        (acc, key) => acc + key + (params as Record<string, string>)[key],
        url
      );
    return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  }

  it('accepts a correctly computed signature', () => {
    process.env.TWILIO_AUTH_TOKEN = 'secret-token';
    expect(validateTwilioSignature(signFor('secret-token'), url, params)).toBe(
      true
    );
  });

  it('rejects a signature computed with the wrong auth token', () => {
    process.env.TWILIO_AUTH_TOKEN = 'secret-token';
    expect(validateTwilioSignature(signFor('wrong-token'), url, params)).toBe(
      false
    );
  });

  it('rejects a tampered param set even with a validly-formed signature', () => {
    process.env.TWILIO_AUTH_TOKEN = 'secret-token';
    const signature = signFor('secret-token');
    expect(
      validateTwilioSignature(signature, url, { ...params, Body: 'START' })
    ).toBe(false);
  });

  it('rejects when the signature header is missing', () => {
    process.env.TWILIO_AUTH_TOKEN = 'secret-token';
    expect(validateTwilioSignature(null, url, params)).toBe(false);
  });

  it('rejects when Twilio is unconfigured (no auth token)', () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    expect(validateTwilioSignature(signFor(''), url, params)).toBe(false);
  });
});
