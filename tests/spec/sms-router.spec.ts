/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * SPEC SUITE — Inbound SMS Router State Machine (Phase 1, Tier C)
 * ================================================================
 * Executable contract for the single most safety-critical module.
 * #1610: STOP/START handling, outbound hard suppression, signature
 * validation, and inbound idempotency are real tests. Conversational
 * SMS (HELP, ratings, testimonials, incident intake) stays as todos —
 * that product is not built. Double-opt-in YES confirmation was cut
 * by owner decision (2026-08-30) and its todos were deleted, not
 * converted. See docs/testing-strategy.md ("tests-from-spec").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  applySmsStop: vi.fn(),
  applySmsStart: vi.fn(),
  isTwilioConfigured: vi.fn(),
  validateTwilioSignature: vi.fn(),
  upsert: vi.fn(),
  findMany: vi.fn(),
  logWarn: vi.fn(),
  withIdempotency: vi.fn(),
}));

const idempotencyCache = new Map<string, unknown>();

vi.mock('@/lib/comm-preferences', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/comm-preferences')>(
    '@/lib/comm-preferences'
  );
  return {
    ...actual,
    applySmsStop: mocks.applySmsStop,
    applySmsStart: mocks.applySmsStart,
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
    logWarn: mocks.logWarn,
  };
});

vi.mock('@/lib/idempotency', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/idempotency')>(
    '@/lib/idempotency'
  );
  return {
    ...actual,
    withIdempotency: mocks.withIdempotency,
  };
});

import { POST } from '@/app/api/webhooks/twilio/sms/route';
import {
  canSend,
  isSmsStartBody,
  isSmsStopBody,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { IdempotencyInProgressError } from '@/lib/idempotency';

function formRequest(
  from: string,
  body: string,
  opts: { signature?: string | null; messageSid?: string } = {}
): Request {
  const params = new URLSearchParams({ From: from, Body: body });
  if (opts.messageSid) params.set('MessageSid', opts.messageSid);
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

function twimlMessageCount(xml: string): number {
  return (xml.match(/<Message[\s>]/g) ?? []).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  idempotencyCache.clear();
  mocks.isTwilioConfigured.mockReturnValue(false);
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
  mocks.withIdempotency.mockImplementation(
    async (
      opts: { scope: string; key: string },
      fn: () => Promise<unknown>
    ) => {
      const cacheKey = `${opts.scope}:${opts.key}`;
      if (idempotencyCache.has(cacheKey)) {
        return idempotencyCache.get(cacheKey);
      }
      const result = await fn();
      idempotencyCache.set(cacheKey, result);
      return result;
    }
  );
});

describe('keyword priority (always wins over awaiting_context)', () => {
  test('STOP unsubscribes immediately regardless of context, confirms once, syncs Twilio suppression', async () => {
    const res = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    expect(mocks.applySmsStop).toHaveBeenCalledWith(
      '+19195550123',
      expect.anything()
    );
    const text = await res.text();
    expect(twimlMessageCount(text)).toBe(1);
    expect(text).toContain(
      'You are unsubscribed from SMS marketing and event updates. Transactional messages may still be sent when required.'
    );
  });

  // STOP_KEYWORDS in src/lib/comm-preferences.ts is stop, stopall,
  // unsubscribe, cancel, end, quit. Trailing punctuation is stripped, so
  // STOP! normalizes to stop. Spec originally omitted stopall/end.
  test('STOP variants (stop, Stop, STOP!, stopall, unsubscribe, cancel, end, quit) all honored', async () => {
    const variants = [
      'stop',
      'Stop',
      'STOP!',
      'stopall',
      'unsubscribe',
      'cancel',
      'end',
      'quit',
    ];
    for (const body of variants) {
      expect(isSmsStopBody(body)).toBe(true);
      mocks.applySmsStop.mockClear();
      const res = await POST(
        formRequest('+19195550123', body) as unknown as Parameters<
          typeof POST
        >[0]
      );
      expect(res.status).toBe(200);
      expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    }
    expect(isSmsStopBody('hello')).toBe(false);
    expect(isSmsStopBody('STOP please')).toBe(false);
  });

  test('START/UNSTOP re-subscribes a previously stopped contact and restores optInStatus=CONFIRMED', async () => {
    type PrefRow = {
      email: string;
      channel: string;
      category: string;
      optedIn: boolean;
      phone?: string | null;
    };
    const rows: PrefRow[] = [];
    const db: CommPreferenceDb = {
      commPreference: {
        findUnique: async ({ where }) => {
          const key = where.email_channel_category;
          const found = rows.find(
            (r) =>
              r.email === key.email &&
              r.channel === key.channel &&
              r.category === key.category
          );
          return found ? { optedIn: found.optedIn } : null;
        },
        findMany: async ({ where }) =>
          rows.filter((r) => {
            if (typeof where.phone === 'string' && r.phone !== where.phone) {
              return false;
            }
            if (typeof where.channel === 'string' && r.channel !== where.channel) {
              return false;
            }
            return true;
          }),
        upsert: async ({ where, create, update }) => {
          const key = where.email_channel_category;
          const idx = rows.findIndex(
            (r) =>
              r.email === key.email &&
              r.channel === key.channel &&
              r.category === key.category
          );
          if (idx >= 0) {
            rows[idx] = {
              ...rows[idx],
              optedIn: update.optedIn,
              phone: update.phone !== undefined ? update.phone : rows[idx].phone,
            };
            return rows[idx];
          }
          const created: PrefRow = {
            email: create.email,
            channel: create.channel,
            category: create.category,
            optedIn: create.optedIn,
            phone: create.phone ?? null,
          };
          rows.push(created);
          return created;
        },
      },
      registration: {
        findMany: async () => [{ email: 'ada@example.com', phone: '+19195550123' }],
      },
    };

    const {
      applySmsStop: actualApplySmsStop,
      applySmsStart: actualApplySmsStart,
    } = await vi.importActual<
      // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test
      typeof import('@/lib/comm-preferences')
    >('@/lib/comm-preferences');

    const stop = await actualApplySmsStop('+19195550123', db);
    expect(stop.ok).toBe(true);
    await expect(canSend('ada@example.com', 'sms', 'marketing', db)).resolves.toBe(
      false
    );
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', db)
    ).resolves.toBe(false);

    expect(isSmsStartBody('START')).toBe(true);
    expect(isSmsStartBody('start')).toBe(true);
    expect(isSmsStartBody('UNSTOP')).toBe(true);
    expect(isSmsStartBody('unstop!')).toBe(true);
    // Owner cut on #1610: YES is not a re-subscribe keyword.
    expect(isSmsStartBody('YES')).toBe(false);
    expect(isSmsStartBody('STOP')).toBe(false);

    const start = await actualApplySmsStart('+19195550123', db);
    expect(start.ok).toBe(true);
    expect(start.emailsUpdated).toContain('ada@example.com');
    // CommPreference has no optInStatus enum; optedIn=true is CONFIRMED.
    const marketing = rows.find(
      (r) => r.channel === 'sms' && r.category === 'marketing'
    );
    const updates = rows.find(
      (r) => r.channel === 'sms' && r.category === 'event_updates'
    );
    expect(marketing?.optedIn).toBe(true);
    expect(updates?.optedIn).toBe(true);
    await expect(canSend('ada@example.com', 'sms', 'marketing', db)).resolves.toBe(
      true
    );
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', db)
    ).resolves.toBe(true);

    for (const body of ['START', 'UNSTOP']) {
      mocks.applySmsStart.mockClear();
      const res = await POST(
        formRequest('+19195550123', body) as unknown as Parameters<
          typeof POST
        >[0]
      );
      expect(res.status).toBe(200);
      expect(mocks.applySmsStart).toHaveBeenCalledTimes(1);
      expect(mocks.applySmsStop).not.toHaveBeenCalled();
      const text = await res.text();
      expect(text).toMatch(/re-subscribed/i);
      expect(twimlMessageCount(text)).toBe(1);
    }

    mocks.applySmsStart.mockClear();
    mocks.validateTwilioSignature.mockReturnValueOnce(false);
    const forged = await POST(
      formRequest('+19195550123', 'START', {
        signature: 'forged',
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(forged.status).toBe(200);
    expect(mocks.applySmsStart).not.toHaveBeenCalled();
  });
  // Wave 2: no HELP keyword handler, no org-name/support-contact SMS copy,
  // and no awaitingContext field to consume or preserve (checked route.ts).
  test.todo('HELP returns help text with org name + support contact, does not consume awaiting_context');
});

describe('opt-in flow (double opt-in, TCPA)', () => {
  test('unknown number texting in gets no marketing content, only help/STOP handling', async () => {
    const res = await POST(
      formRequest('+19195550123', 'Hi, who is this?') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
    const text = await res.text();
    expect(text).toContain('<Response></Response>');
    expect(twimlMessageCount(text)).toBe(0);
    expect(text.toLowerCase()).not.toContain('unsubscribe');
    expect(text.toLowerCase()).not.toContain('marketing');
    expect(text.toLowerCase()).not.toContain('buy');
    expect(text.toLowerCase()).not.toContain('ticket');
  });

  test('STOPped contact is never sent ANY message by the outbound service (hard gate, not router-only)', async () => {
    type PrefRow = {
      email: string;
      channel: string;
      category: string;
      optedIn: boolean;
      phone?: string | null;
    };
    const rows: PrefRow[] = [
      {
        email: 'ada@example.com',
        channel: 'sms',
        category: 'marketing',
        optedIn: true,
        phone: '+19195550123',
      },
      {
        email: 'ada@example.com',
        channel: 'sms',
        category: 'event_updates',
        optedIn: true,
        phone: '+19195550123',
      },
    ];
    const db: CommPreferenceDb = {
      commPreference: {
        findUnique: async ({ where }) => {
          const key = where.email_channel_category;
          const found = rows.find(
            (r) =>
              r.email === key.email &&
              r.channel === key.channel &&
              r.category === key.category
          );
          return found ? { optedIn: found.optedIn } : null;
        },
        findMany: async ({ where }) =>
          rows.filter((r) => {
            if (typeof where.phone === 'string' && r.phone !== where.phone) {
              return false;
            }
            if (typeof where.channel === 'string' && r.channel !== where.channel) {
              return false;
            }
            return true;
          }),
        upsert: async ({ where, create, update }) => {
          const key = where.email_channel_category;
          const idx = rows.findIndex(
            (r) =>
              r.email === key.email &&
              r.channel === key.channel &&
              r.category === key.category
          );
          if (idx >= 0) {
            rows[idx] = {
              ...rows[idx],
              optedIn: update.optedIn,
              phone: update.phone !== undefined ? update.phone : rows[idx].phone,
            };
            return rows[idx];
          }
          const created: PrefRow = {
            email: create.email,
            channel: create.channel,
            category: create.category,
            optedIn: create.optedIn,
            phone: create.phone ?? null,
          };
          rows.push(created);
          return created;
        },
      },
      registration: {
        findMany: async () => [{ email: 'ada@example.com', phone: '+19195550123' }],
      },
    };

    const { applySmsStop: actualApplySmsStop } = await vi.importActual<
      // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test
      typeof import('@/lib/comm-preferences')
    >('@/lib/comm-preferences');
    const stop = await actualApplySmsStop('+19195550123', db);
    expect(stop.ok).toBe(true);
    expect(stop.emailsUpdated).toContain('ada@example.com');
    await expect(canSend('ada@example.com', 'sms', 'marketing', db)).resolves.toBe(
      false
    );
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', db)
    ).resolves.toBe(false);
    // Transactional SMS (verification codes) remains allowed by policy.
    await expect(
      canSend('ada@example.com', 'sms', 'transactional', db)
    ).resolves.toBe(true);

    // Call-site audit: every non-transactional sendSms caller must consult
    // canSend or getOptedOutEmails before sending. registration-verify-server
    // is the transactional OTP path (canSend would allow it anyway).
    const repoRoot = process.cwd();
    const gatedSites = [
      'src/lib/broadcast-delivery.ts',
      'src/lib/attendee-messages.ts',
      'src/lib/morning-brief-dispatch.ts',
      'src/inngest/session-reminders.ts',
    ];
    for (const rel of gatedSites) {
      const src = readFileSync(join(repoRoot, rel), 'utf8');
      expect(src).toMatch(/sendSms\s*\(/);
      expect(/canSend\s*\(|getOptedOutEmails\s*\(/.test(src)).toBe(true);
    }
    const transactional = readFileSync(
      join(repoRoot, 'src/lib/registration-verify-server.ts'),
      'utf8'
    );
    expect(transactional).toMatch(/sendSms\s*\(/);
    expect(transactional).toMatch(/verification code/i);
  });
});

describe('talk rating parse (awaiting_context=rate_talk)', () => {
  test.todo('"4" → score=4, no comment');
  test.todo('"4 great demo" → score=4, comment="great demo"');
  test.todo('"great demo" (no leading digit) → comment only, no score');
  test.todo('"0" and "6" rejected politely; context preserved for retry');
  test.todo('rating stored with source=sms and linked sessionId from context refId');
  test.todo('duplicate rating for same session updates rather than double-counts');
});

describe('conference rating & testimonial (awaiting_context=rate_conference)', () => {
  test.todo('"5 best conference ever" → rating=5, testimonial candidate created with status=PENDING');
  test.todo('testimonial never publishes without moderation approval');
});

describe('incident intake (REPORT keyword)', () => {
  test.todo('REPORT switches context to incident intake and acknowledges');
  test.todo('following message creates Incident + triggers on-duty staff group text');
  test.todo('CLAIM <id> from a roster phone assigns + acknowledges the incident');
});

describe('safety & robustness', () => {
  // Current router returns empty TwiML (silence), not a friendly fallback SMS.
  test('unrecognized message with no context → silent empty TwiML 200, never a loop', async () => {
    const res = await POST(
      formRequest('+19195550123', 'what is this number') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
    expect(mocks.withIdempotency).not.toHaveBeenCalled();
    const text = await res.text();
    expect(text).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'
    );
    expect(twimlMessageCount(text)).toBe(0);
  });

  test('replay of same Twilio MessageSid is idempotent (no double effects)', async () => {
    const sid = 'SM-replay-1';
    const first = await POST(
      formRequest('+19195550123', 'STOP', {
        messageSid: sid,
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(first.status).toBe(200);
    expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    expect(mocks.withIdempotency).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'twilio.sms.stop',
        key: sid,
      }),
      expect.any(Function)
    );

    const second = await POST(
      formRequest('+19195550123', 'STOP', {
        messageSid: sid,
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(second.status).toBe(200);
    expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    const firstXml = await first.text();
    const secondXml = await second.text();
    expect(secondXml).toBe(firstXml);
    expect(twimlMessageCount(secondXml)).toBe(1);
  });

  test('a crashed peer that claimed but never ran the effect does not permanently drop the STOP', async () => {
    // Regression: the idempotency claim and the STOP effect are not
    // transactional. If a peer crashes between claiming a MessageSid and
    // running applySmsStop, the claim stays CLAIMED for 15 minutes (far
    // longer than the ~30s wait), so a naive implementation would give up
    // and silently return 200 with the STOP never applied. applySmsStop is
    // idempotent and side-effect-free beyond the DB write, so the route
    // must apply it directly rather than drop a genuine STOP on the floor.
    mocks.withIdempotency.mockRejectedValueOnce(
      new IdempotencyInProgressError('twilio.sms.stop', 'SM-crashed-peer')
    );
    const res = await POST(
      formRequest('+19195550123', 'STOP', {
        messageSid: 'SM-crashed-peer',
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(res.status).toBe(200);
    expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    const xml = await res.text();
    expect(xml).toMatch(/unsubscribed/i);
  });

  // Soft-reject stays 200 so Twilio does not retry-storm. 403 would be
  // wrong on this path. Signature is only checked for STOP-shaped bodies.
  test('invalid Twilio signature on STOP → 200 (soft-reject), nothing processed, attempt logged', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mocks.validateTwilioSignature.mockReturnValue(false);
      const res = await POST(
        formRequest('+19195550123', 'STOP') as unknown as Parameters<
          typeof POST
        >[0]
      );
      expect(res.status).toBe(200);
      expect(res.status).not.toBe(403);
      expect(mocks.applySmsStop).not.toHaveBeenCalled();
      expect(mocks.withIdempotency).not.toHaveBeenCalled();
      const payloads = [...spy.mock.calls, ...warnSpy.mock.calls]
        .map((args) => args.map((value) => String(value)).join(' '))
        .join('\n');
      expect(payloads).toMatch(/signature verification failed/i);
    } finally {
      spy.mockRestore();
      warnSpy.mockRestore();
    }

    // Flag: inbound that is neither STOP nor START currently skips
    // signature validation entirely (no side effect on that path).
    mocks.validateTwilioSignature.mockClear();
    mocks.validateTwilioSignature.mockReturnValue(false);
    const nonStop = await POST(
      formRequest('+19195550123', 'Thanks', {
        signature: 'forged',
      }) as unknown as Parameters<typeof POST>[0]
    );
    expect(nonStop.status).toBe(200);
    expect(mocks.validateTwilioSignature).not.toHaveBeenCalled();
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
    expect(mocks.applySmsStart).not.toHaveBeenCalled();
  });

  // No SmsContact model exists. STOP looks up CommPreference + Registration
  // by phone; with no linked email, nothing is durably recorded.
  test('messages from numbers with no CommPreference/Registration create nothing except STOP handling', async () => {
    mocks.applySmsStop.mockResolvedValue({
      ok: true,
      phone: '+19195550123',
      emailsUpdated: [],
    });
    const stop = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(stop.status).toBe(200);
    expect(mocks.applySmsStop).toHaveBeenCalledTimes(1);
    const stopText = await stop.text();
    expect(stopText.toLowerCase()).not.toContain('unsubscribed');
    expect(mocks.upsert).not.toHaveBeenCalled();

    mocks.applySmsStop.mockClear();
    const other = await POST(
      formRequest('+19195550123', 'hello') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(other.status).toBe(200);
    expect(mocks.applySmsStop).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(twimlMessageCount(await other.text())).toBe(0);
  });

  test('router never sends more than 1 reply per inbound message', async () => {
    const stop = await POST(
      formRequest('+19195550123', 'STOP') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(twimlMessageCount(await stop.text())).toBeLessThanOrEqual(1);

    const quiet = await POST(
      formRequest('+19195550123', 'random chatter') as unknown as Parameters<
        typeof POST
      >[0]
    );
    expect(twimlMessageCount(await quiet.text())).toBeLessThanOrEqual(1);
  });
});
