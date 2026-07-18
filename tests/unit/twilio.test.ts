/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTwilioConfigured, normalizePhone, sendSms } from '@/lib/twilio';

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
        error: 'Twilio not configured',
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
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(init.body)).toContain('To=%2B19195550123');
    expect(String(init.body)).toContain('From=%2B19195550000');
    expect(String(init.body)).not.toContain('secret-token');
  });
});
