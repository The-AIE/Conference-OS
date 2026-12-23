/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The public bug-report route must treat a thrown BotID classifier as
 * unavailable (503), using the result assertNotBot returns. Mocking
 * assertNotBot to reject never reaches that conversion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  checkBotId: vi.fn(),
  bugReportCreate: vi.fn(),
}));

vi.mock('botid/server', () => ({
  checkBotId: mocks.checkBotId,
}));

vi.mock('@/lib/db', () => ({
  prisma: { bugReport: { create: mocks.bugReportCreate } },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { POST } from '@/app/api/public/bug-reports/route';
import { assertNotBot } from '@/lib/bot-protection';

function makeRequest() {
  return new NextRequest('https://events.example/api/public/bug-reports', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.44',
    },
    body: JSON.stringify({
      title: 'Register button does nothing',
      description: 'I clicked register and nothing happened.',
      type: 'BUG',
      website: '',
    }),
  });
}

describe('public bug report classifier outage (#2341)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    mocks.checkBotId.mockReset();
    mocks.bugReportCreate.mockReset();
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-should-not-write' });
  });

  it('a classifier throw under failClosedOnError is a returned classifier_error and the route answers 503', async () => {
    mocks.checkBotId.mockRejectedValue(new Error('classifier down'));

    const result = await assertNotBot({ failClosedOnError: true });
    expect(result).toEqual({
      ok: false,
      reason: 'classifier_error',
      error: "We couldn't verify this request. Please try again in a moment.",
    });

    const res = await POST(makeRequest());
    const json = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(503);
    expect(json).toEqual({
      error: "We couldn't verify this request. Please try again in a moment.",
    });
    expect(json).not.toHaveProperty('code');
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('a real bot classification still answers 403 and writes nothing', async () => {
    mocks.checkBotId.mockResolvedValue({
      isHuman: false,
      isBot: true,
      isVerifiedBot: false,
      bypassed: false,
    });

    const result = await assertNotBot({ failClosedOnError: true });
    expect(result).toMatchObject({ ok: false, reason: 'bot' });

    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    {},
    { isBot: null },
    { isBot: 'false' },
    { isBot: 0 },
  ])(
    'a returned malformed classifier result (%j) is 503 and writes nothing',
    async (value) => {
      mocks.checkBotId.mockResolvedValue(value);

      const result = await assertNotBot({ failClosedOnError: true });
      expect(result).toEqual({
        ok: false,
        reason: 'classifier_error',
        error: "We couldn't verify this request. Please try again in a moment.",
      });

      const res = await POST(makeRequest());
      const json = (await res.json()) as Record<string, unknown>;
      expect(res.status).toBe(503);
      expect(json).toEqual({
        error: "We couldn't verify this request. Please try again in a moment.",
      });
      expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    },
  );

  it('a boolean isBot false still records the report', async () => {
    mocks.checkBotId.mockResolvedValue({ isBot: false });

    const result = await assertNotBot({ failClosedOnError: true });
    expect(result).toEqual({ ok: true });

    const res = await POST(makeRequest());
    expect(res.status).toBe(201);
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
  });
});

afterEach(() => vi.unstubAllEnvs());
