/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  applySmsStop: vi.fn(),
  applySmsStart: vi.fn(),
  isSmsStopBody: vi.fn(),
  isTwilioConfigured: vi.fn(),
  validateTwilioSignature: vi.fn(),
  upsert: vi.fn(),
  findMany: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('@/lib/comm-preferences', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/comm-preferences')>(
    '@/lib/comm-preferences'
  );
  return {
    ...actual,
    applySmsStop: mocks.applySmsStop,
    applySmsStart: mocks.applySmsStart,
    isSmsStopBody: mocks.isSmsStopBody,
  };
});

vi.mock('@/lib/twilio', () => ({
  isTwilioConfigured: mocks.isTwilioConfigured,
  validateTwilioSignature: mocks.validateTwilioSignature,
  normalizePhone: (v: string) =>
    v?.includes('555') ? '+19195550123' : null,
}));

vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => `http://localhost${path}`,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    commPreference: {
      findMany: mocks.findMany,
      upsert: mocks.upsert,
    },
    registration: { findMany: mocks.findMany },
  },
}));

vi.mock('@/lib/logger', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/logger')>(
    '@/lib/logger'
  );
  return {
    ...actual,
    // Bare `logWarn` is asserted on directly (the #1608 no-linked-email
    // case); `createLogger` stays real so `log.info(...)` still writes the
    // console.info JSON payload the redaction test spies on.
    logWarn: mocks.logWarn,
  };
});

import { GET, POST } from '@/app/api/webhooks/twilio/sms/route';

function formRequest(
  from: string,
  body: string,
  opts: { signature?: string | null } = {}
): Request {
  const params = new URLSearchParams({ From: from, Body: body });
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const hasSignatureOpt = Object.prototype.hasOwnProperty.call(
    opts,
    'signature'
  );
  const signature = hasSignatureOpt ? opts.signature : 'valid-test-signature';
  if (signature) headers['X-Twilio-Signature'] = signature;
  return new Request('http://localhost/api/webhooks/twilio/sms', {
    method: 'POST',
    headers,
    body: params.toString(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isTwilioConfigured.mockReturnValue(false);
  mocks.isSmsStopBody.mockImplementation((body: string) =>
    /^stop$/i.test(String(body).trim())
  );
  mocks.validateTwilioSignature.mockImplementation(
    (signature: string | null | undefined) => Boolean(signature)
  );
  mocks.applySmsStop.mockResolvedValue({
    ok: true,
    phone: '+19195550123',
    emailsUpdated: ['ada@example.com'],
  });
  mocks.applySmsStart.mockResolvedValue({
    ok: true,
    phone: '+19195550123',
    emailsUpdated: ['ada@example.com'],
  });
  mocks.logWarn.mockReset();
});

describe('Twilio SMS STOP webhook', () => {
  it('GET is healthy even when Twilio is unconfigured', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      ok: true,
      service: 'twilio-sms-inbound',
      twilioConfigured: false,
    });
  });

  it('STOP sets sms marketing opted out via applySmsStop', async () => {
    const res = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.isSmsStopBody).toHaveBeenCalledWith('STOP');
    expect(mocks.applySmsStop).toHaveBeenCalledWith(
      '+19195550123',
      expect.anything()
    );
    const text = await res.text();
    expect(text).toContain(
      'You are unsubscribed from SMS marketing and event updates. Transactional messages may still be sent when required.'
    );
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });

  it('does not claim unsubscribe when the phone cannot be normalized', async () => {
    mocks.applySmsStop.mockResolvedValue({
      ok: false,
      phone: null,
      emailsUpdated: [],
      error: 'Invalid phone number',
    });
    const res = await POST(
      formRequest('not-a-phone', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.toLowerCase()).not.toContain('unsubscribed');
    expect(text).toContain(
      'We could not process that request. Contact the event organizer if you continue to receive messages you did not request.'
    );
  });

  it('logs a distinct #1608 warning when STOP matches a phone with no linked email', async () => {
    mocks.applySmsStop.mockResolvedValue({
      ok: true,
      phone: '+19195550123',
      emailsUpdated: [],
    });
    const res = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.toLowerCase()).not.toContain('unsubscribed');
    expect(text).toContain(
      'We could not process that request. Contact the event organizer if you continue to receive messages you did not request.'
    );
    expect(mocks.logWarn).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'Twilio STOP: no linked email found for phone, opt-out not durably recorded (no phone-keyed suppression exists)',
      { phone: '***-***-0123' }
    );
  });

  it('redacts the attendee phone on the STOP-applied log line', async () => {
    const rawPhone = '+19195550123';
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      mocks.applySmsStop.mockResolvedValue({
        ok: true,
        phone: rawPhone,
        emailsUpdated: ['ada@example.com'],
      });
      const res = await POST(
        formRequest(rawPhone, 'STOP') as unknown as Parameters<typeof POST>[0]
      );
      expect(res.status).toBe(200);

      const payloads = spy.mock.calls.map((args) =>
        args.map((value) => String(value)).join(' ')
      );
      const stopLine = payloads.find((line) => line.includes('Twilio STOP applied'));
      expect(stopLine).toBeDefined();
      const entry = JSON.parse(stopLine as string) as {
        message: string;
        context?: { phone?: string; emailCount?: number };
      };
      expect(entry.message).toBe('Twilio STOP applied');
      expect(entry.context?.phone).toBe('***-***-0123');
      expect(entry.context?.emailCount).toBe(1);
      expect(stopLine).not.toContain(rawPhone);
      expect(stopLine).not.toContain('ada@example.com');
      expect(payloads.join('\n')).not.toContain(rawPhone);
    } finally {
      spy.mockRestore();
    }
  });

  it('non-STOP inbound does not call applySmsStop', async () => {
    mocks.isSmsStopBody.mockReturnValue(false);
    const res = await POST(
      formRequest('+19195550123', 'Thanks') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
    expect(mocks.applySmsStart).not.toHaveBeenCalled();
  });

  it('never 500s when applySmsStop throws', async () => {
    mocks.applySmsStop.mockRejectedValue(new Error('db down'));
    const res = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.toLowerCase()).not.toContain('unsubscribed');
  });

  it('rejects a STOP with an invalid signature without mutating anything', async () => {
    mocks.validateTwilioSignature.mockReturnValue(false);
    const res = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
  });

  it('rejects a STOP with a missing signature header without mutating anything', async () => {
    const res = await POST(
      formRequest('+19195550123', 'STOP', {
        signature: null,
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
  });

  // #1329 (Batch D, §8): third negative case — an UNSET secret (Twilio auth
  // token unconfigured). Rather than re-mock validateTwilioSignature to false
  // (which would only duplicate the invalid-signature case above), this drives
  // the REAL @/lib/twilio helper with TWILIO_AUTH_TOKEN deleted, so the route's
  // signature gate is exercised end to end against an unconfigured secret. The
  // real helper returns false at its `!config.authToken` guard, and the route
  // soft-rejects (still 200, no retry-storm) without mutating opt-in state.
  // NON-VACUOUS: a valid-looking signature is supplied, so if the route dropped
  // its verification the STOP would apply and `applySmsStop` would be called —
  // the assertion below would then fail.
  it('rejects a STOP when the Twilio auth token is UNSET (unconfigured secret) without mutating anything', async () => {
    const actualTwilio =
      // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1329: import() type in test mock (matches the file's existing convention)
      await vi.importActual<typeof import('@/lib/twilio')>('@/lib/twilio');
    const previousToken = process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_AUTH_TOKEN;
    mocks.validateTwilioSignature.mockImplementation(
      actualTwilio.validateTwilioSignature
    );
    try {
      const res = await POST(
        formRequest('+19195550123', 'STOP', {
          signature: 'a-plausible-but-unverifiable-signature',
        }) as unknown as Parameters<typeof POST>[0]
      );
      expect(res.status).toBe(200);
      expect(mocks.applySmsStop).not.toHaveBeenCalled();
    } finally {
      if (previousToken === undefined) {
        delete process.env.TWILIO_AUTH_TOKEN;
      } else {
        process.env.TWILIO_AUTH_TOKEN = previousToken;
      }
    }
  });
});
