/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Anonymous bug / feedback submission (#2341).
 *
 * Each guard below is asserted by an effect (status + zero writes), so
 * deleting that guard makes the test fail.
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';
afterAll(() => {
  if (_prevRateLimitDisabled === undefined) {
    delete process.env.RATE_LIMIT_DISABLED;
  } else {
    process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
  }
});

import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import {
  RATE_LIMIT_PRESETS,
  _resetRateLimitForTests,
  _setRateLimitStoreForTests,
} from '@/lib/rate-limit';

const mocks = vi.hoisted(() => ({
  bugReportCreate: vi.fn(),
  assertNotBot: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { bugReport: { create: mocks.bugReportCreate } },
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { POST } from '@/app/api/public/bug-reports/route';
import {
  bugReportsToCsv,
  bugReportsToJson,
  buildGitHubIssueBody,
  shapeBugReportsForExport,
} from '@/lib/bug-reports';
import * as bugReports from '@/lib/bug-reports';

let testIpCounter = 0;

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Register button does nothing',
    description: 'I clicked register on the public event page and nothing happened.',
    type: 'BUG',
    severity: 'HIGH',
    reporterName: 'Ada',
    reporterEmail: 'Ada@Example.com',
    pageUrl: 'https://events.example.org/events/demo',
    pageContext: {
      pathname: '/events/demo',
      pageUrl: 'https://events.example.org/events/demo',
      viewport: { width: 390, height: 844 },
      userAgent: 'TestBrowser',
      capturedAt: '2026-10-16T12:00:00.000Z',
    },
    website: '',
    ...overrides,
  };
}

function makeRequest(
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new NextRequest('https://events.example/api/public/bug-reports', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `203.0.113.${(testIpCounter++ % 200) + 1}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/public/bug-reports (#2341)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    _resetRateLimitForTests();
    mocks.bugReportCreate.mockReset();
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-anon-1' });
    mocks.assertNotBot.mockReset();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.revalidatePath.mockReset();
  });

  it('writes one anonymous row and never auto-publishes to GitHub', async () => {
    const res = await POST(
      makeRequest(
        validBody({
          reporterClerkId: 'user_spoofed',
          eventId: 'event_spoofed',
          pageContext: {
            pathname: '/events/demo',
            pageUrl: 'https://events.example.org/events/demo',
            viewport: { width: 390, height: 844 },
            userAgent: 'TestBrowser',
            capturedAt: '2026-10-16T12:00:00.000Z',
            qaWalkthrough: true,
            qaPageKey: 'register',
            errorCode: 'ERR_SPOOF',
            source: 'error-boundary',
          },
        }),
      ),
    );
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json).toEqual({ success: true, id: 'bug-anon-1' });
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
    const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
    expect(data.reporterClerkId).toBeNull();
    expect(data.eventId).toBeNull();
    expect(data.screenshotUrl).toBeNull();
    expect(data.status).toBe('OPEN');
    expect(data.type).toBe('BUG');
    expect(data.severity).toBe('HIGH');
    expect(data.title).toBe('Register button does nothing');
    expect(data.reporterEmail).toBe('Ada@example.com');
    expect(data.reporterName).toBe('Ada');
    expect(data.pageContext.viewport).toEqual({ width: 390, height: 844 });
    expect(data.pageContext.qaWalkthrough).toBeUndefined();
    expect(data.pageContext.qaPageKey).toBeUndefined();
    expect(data.pageContext.errorCode).toBeUndefined();
    expect(data.pageContext.source).toBeUndefined();
    expect(data.pageUrl).toBe('https://events.example.org/events/demo');
    expect(mocks.assertNotBot).toHaveBeenCalledWith({ failClosedOnError: true });
    expect(mocks.assertNotBot.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.bugReportCreate.mock.invocationCallOrder[0],
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/bug-reports');

    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(
        new URL(
          '../../src/app/api/public/bug-reports/route.ts',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    expect(source).not.toMatch(/createGitHubIssueFromBugReport/);
    expect(source).not.toMatch(/sendBugReportToGitHubAction/);
  });

  it('stores FEEDBACK with a null severity', async () => {
    const res = await POST(
      makeRequest(validBody({ type: 'FEEDBACK', severity: 'HIGH' })),
    );
    expect(res.status).toBe(201);
    const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
    expect(data.type).toBe('FEEDBACK');
    expect(data.severity).toBeNull();
  });

  it('returns 429 on the 6th submission from one IP (publicSensitive is 5/min, stricter than publicBurst)', async () => {
    expect(RATE_LIMIT_PRESETS.publicSensitive).toMatchObject({
      limit: 5,
      failOpenOnBackendError: false,
    });
    expect(RATE_LIMIT_PRESETS.publicSensitive.limit).toBeLessThan(
      RATE_LIMIT_PRESETS.publicBurst.limit,
    );

    const ip = '198.51.100.20';
    for (let n = 0; n < 5; n += 1) {
      const ok = await POST(
        makeRequest(validBody({ title: `Report ${n}` }), {
          'x-forwarded-for': ip,
        }),
      );
      expect(ok.status).toBe(201);
    }
    const blocked = await POST(
      makeRequest(validBody({ title: 'Report 6' }), { 'x-forwarded-for': ip }),
    );
    expect(blocked.status).toBe(429);
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(5);
  });

  it('honeypot success is indistinguishable from a real success and writes nothing', async () => {
    // Prisma BugReport.id is @default(cuid()) — cuid v1, same predicate the
    // engine uses (c + 20–32 base36 chars). The mock id must match that shape
    // so the comparison is format, not the stub string "bug-anon-1".
    const realId = 'cm0publicbugreport0000001';
    mocks.bugReportCreate.mockResolvedValue({ id: realId });

    const honeypot = await POST(
      makeRequest(validBody({ website: 'x', title: 'Honeypot title here' })),
    );
    const real = await POST(
      makeRequest(validBody({ website: '', title: 'Real title here now' })),
    );
    const honeypotJson = (await honeypot.json()) as {
      success?: boolean;
      id?: string;
    };
    const realJson = (await real.json()) as { success?: boolean; id?: string };

    const shape = (res: Response, json: { success?: boolean; id?: string }) => ({
      status: res.status,
      keys: Object.keys(json).sort(),
      successType: typeof json.success,
      idType: typeof json.id,
      headers: [...res.headers.entries()]
        .map(([key, value]) => `${key}: ${value}`)
        .sort(),
    });
    expect(shape(honeypot, honeypotJson)).toEqual(shape(real, realJson));
    expect(honeypot.status).toBe(201);
    expect(honeypotJson).toEqual({
      success: true,
      id: expect.stringMatching(/^c[a-z0-9]{20,32}$/),
    });
    expect(realJson).toEqual({ success: true, id: realId });
    expect(realJson.id).toMatch(/^c[a-z0-9]{20,32}$/);
    expect(honeypotJson.id).not.toBe(realJson.id);

    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
    expect(mocks.bugReportCreate.mock.calls[0]?.[0].data.title).toBe(
      'Real title here now',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(1);
    expect(mocks.assertNotBot).toHaveBeenCalledTimes(2);
    expect(mocks.assertNotBot).toHaveBeenCalledWith({ failClosedOnError: true });
    expect(mocks.assertNotBot.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.bugReportCreate.mock.invocationCallOrder[0],
    );

    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });
    mocks.bugReportCreate.mockClear();
    const honeypotBlocked = await POST(
      makeRequest(validBody({ website: 'https://spam.example' })),
    );
    const realBlocked = await POST(makeRequest(validBody()));
    const honeypotBlockedJson = (await honeypotBlocked.json()) as Record<
      string,
      unknown
    >;
    const realBlockedJson = (await realBlocked.json()) as Record<string, unknown>;
    expect(honeypotBlocked.status).toBe(realBlocked.status);
    expect(honeypotBlocked.status).toBe(403);
    expect(Object.keys(honeypotBlockedJson).sort()).toEqual(
      Object.keys(realBlockedJson).sort(),
    );
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  // Route caps run before normalizeCreateBugReportInput. The stub returns a
  // writable row, so deleting the route check lets the write through and
  // these assertions fail. The shared caps are locked in bug-reports.test.ts.
  function stubNormalizeToSucceed() {
    return vi.spyOn(bugReports, 'normalizeCreateBugReportInput').mockReturnValue({
      title: 'stub',
      description: 'stub',
      pageUrl: null,
      pageContext: null,
      screenshotUrl: null,
      reporterName: null,
      reporterEmail: null,
      reporterClerkId: null,
      eventId: null,
      status: 'OPEN',
      type: 'BUG',
      severity: null,
    });
  }

  it('rejects a title over 200 characters and writes nothing', async () => {
    const normalize = stubNormalizeToSucceed();
    const res = await POST(makeRequest(validBody({ title: 'T'.repeat(201) })));
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    normalize.mockRestore();
  });

  it('rejects a description over 20000 characters and writes nothing', async () => {
    const normalize = stubNormalizeToSucceed();
    const res = await POST(
      makeRequest(validBody({ description: 'D'.repeat(20_001) })),
    );
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    normalize.mockRestore();
  });

  it('rejects an email over 254 characters and writes nothing', async () => {
    const normalize = stubNormalizeToSucceed();
    const res = await POST(
      makeRequest(
        validBody({ reporterEmail: `${'a'.repeat(243)}@example.com` }),
      ),
    );
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    normalize.mockRestore();
  });

  it('rejects a name over 120 characters and writes nothing', async () => {
    const normalize = stubNormalizeToSucceed();
    const res = await POST(
      makeRequest(validBody({ reporterName: 'N'.repeat(121) })),
    );
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    normalize.mockRestore();
  });

  it('refuses a screenshot URL from a signed-out caller and writes nothing', async () => {
    const res = await POST(
      makeRequest(
        validBody({ screenshotUrl: 'https://utfs.io/f/example-shot.png' }),
      ),
    );
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('returns 503 when the rate-limit backend throws and writes nothing', async () => {
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('limiter store down');
      },
    });
    const res = await POST(makeRequest(validBody()));
    expect(res.status).toBe(503);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });

  it('pins the runbook to the shared unknown-address quota and outage behavior (#533)', () => {
    const runbook = readFileSync(
      new URL('../../docs/runbooks/rate-limiting.md', import.meta.url),
      'utf8',
    );
    const paragraph = runbook.split('`POST /api/public/bug-reports`')[1]
      ?.split('## Monitoring')[0]?.replace(/\s+/g, ' ').trim();

    // Independent prose contract: the route tests below exercise stored rows,
    // shared quota exhaustion, and BotID outages; the backend outage is above.
    // Pin the entire paragraph so contradictory claims cannot be appended.
    expect(paragraph).toBe(
      '(bucket `public:bug-report`, #2341) uses preset `publicSensitive` ' +
      '(5 requests per 60 seconds, fail closed — stricter than `publicBurst`). ' +
      'Unknown or blank client addresses share the conservative `public:bug-report` ' +
      'limiter identity and pass through `checkRateLimitPreset`. Valid reports ' +
      'that pass validation and BotID checks with an empty honeypot remain usable ' +
      'and are stored until that endpoint quota is exhausted. Exhaustion returns ' +
      '429; 503 is reserved for limiter-backend or BotID failure. An unknown or ' +
      'blank address alone does not cause 503, skip the limiter, or prevent storage. ' +
      'This shared quota does not trust unconfigured proxy headers or relax address ' +
      'validation or rate limits.',
    );
  });

  it.each([
    ['default headers', '', '0', false],
    ['missing self-hosted chain', '', '1', true],
    ['missing Vercel platform header', '1', '0', true],
    ['malformed Vercel platform header', '1', '0', false],
  ])('writes unknown-address reports until the shared limit: %s', async (_label, vercel, hops, missing) => {
    vi.stubEnv('VERCEL', vercel);
    vi.stubEnv('TRUSTED_PROXY_HOPS', hops);
    const keys: string[] = [];
    _setRateLimitStoreForTests({ hit: async (key) => {
      keys.push(key);
      return { count: keys.length, resetAt: Date.now() + 60_000 };
    } });
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const headers = new Headers({ 'content-type': 'application/json',
        'x-real-ip': `203.0.113.${i}`, 'cf-connecting-ip': `203.0.113.${i}`,
        forwarded: `for=203.0.113.${i}` });
      if (!missing) {
        headers.set('x-forwarded-for', `203.0.113.${i}`);
        headers.set('x-vercel-forwarded-for', vercel ? 'malformed' : `198.51.100.${i}`);
      }
      const res = await POST(new NextRequest('https://events.example/api/public/bug-reports', {
        method: 'POST', headers, body: JSON.stringify(validBody({ title: `Report ${i}` })),
      }));
      statuses.push(res.status);
      if (i <= 5) expect(await res.json()).toEqual({ success: true, id: 'bug-anon-1' });
      else expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    expect(new Set(keys).size).toBe(1);
    expect(keys).toHaveLength(6);
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(5);
    expect(mocks.assertNotBot).toHaveBeenCalledTimes(5);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(5);
    expect(mocks.bugReportCreate.mock.calls.map(([arg]) => arg.data.title)).toEqual(
      ['Report 1', 'Report 2', 'Report 3', 'Report 4', 'Report 5']);
    expect(JSON.stringify(mocks.bugReportCreate.mock.calls)).not.toMatch(/203\.0\.113|198\.51\.100/);
  });

  it('returns 403 when BotID classifies a bot and writes nothing', async () => {
    mocks.assertNotBot.mockResolvedValue({
      ok: false,
      reason: 'bot',
      error: 'blocked',
    });
    const res = await POST(makeRequest(validBody()));
    expect(res.status).toBe(403);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('returns 503 when the bot check returns classifier_error and writes nothing', async () => {
    // The helper returns this result; it does not throw. A mocked rejection
    // only exercises the route catch, which the real helper never reaches.
    mocks.assertNotBot.mockResolvedValue({
      ok: false,
      reason: 'classifier_error',
      error: "We couldn't verify this request. Please try again in a moment.",
    });
    const res = await POST(makeRequest(validBody()));
    const json = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(503);
    expect(json).toEqual({
      error: "We couldn't verify this request. Please try again in a moment.",
    });
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('writes nothing when the bot check throws', async () => {
    mocks.assertNotBot.mockRejectedValue(new Error('botid unavailable'));
    const res = await POST(makeRequest(validBody()));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).not.toBe(201);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  // Present non-strings must 422 before normalize. Coercing them to null
  // stores type BUG and a null severity and skips the shared validator.
  async function expectRejectedNonString(body: Record<string, unknown>) {
    const normalize = vi.spyOn(bugReports, 'normalizeCreateBugReportInput');
    const res = await POST(makeRequest(validBody(body)));
    const json = (await res.json()) as { code?: string; error?: string };
    expect(res.status).toBe(422);
    expect(json.code).toBe('ERR_API_001');
    expect(typeof json.error).toBe('string');
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    normalize.mockRestore();
  }

  it.each([
    ['number', 1],
    ['object', { kind: 'FEEDBACK' }],
    ['array', ['FEEDBACK']],
    ['boolean', false],
  ])(
    'rejects type provided as a %s with 422 and writes nothing',
    async (_label, type) => {
      await expectRejectedNonString({ type });
    },
  );

  it.each([
    ['number', 2],
    ['object', { level: 'HIGH' }],
    ['array', ['HIGH']],
    ['boolean', true],
  ])(
    'rejects severity provided as a %s with 422 and writes nothing',
    async (_label, severity) => {
      await expectRejectedNonString({ severity });
    },
  );

  it.each([
    ['pageUrl', { pageUrl: 12 }],
    ['reporterName', { reporterName: { first: 'Ada' } }],
    ['reporterEmail', { reporterEmail: ['ada@example.com'] }],
  ])(
    'rejects %s provided as a non-string with 422 and writes nothing',
    async (_label, override) => {
      await expectRejectedNonString(override);
    },
  );

  it('stores defaults when type and severity are absent or null', async () => {
    const absent = await POST(
      makeRequest(validBody({ type: undefined, severity: undefined })),
    );
    expect(absent.status).toBe(201);
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
    expect(mocks.bugReportCreate.mock.calls[0]?.[0].data.type).toBe('BUG');
    expect(mocks.bugReportCreate.mock.calls[0]?.[0].data.severity).toBeNull();

    mocks.bugReportCreate.mockClear();
    const nulled = await POST(
      makeRequest(
        validBody({
          type: null,
          severity: null,
          pageUrl: null,
          reporterName: null,
          reporterEmail: null,
        }),
      ),
    );
    expect(nulled.status).toBe(201);
    const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
    expect(data.type).toBe('BUG');
    expect(data.severity).toBeNull();
    expect(data.pageUrl).toBeNull();
    expect(data.reporterName).toBeNull();
    expect(data.reporterEmail).toBeNull();
  });

  it('keeps valid type and severity strings', async () => {
    const res = await POST(
      makeRequest(validBody({ type: 'bug', severity: 'medium' })),
    );
    expect(res.status).toBe(201);
    const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
    expect(data.type).toBe('BUG');
    expect(data.severity).toBe('MEDIUM');
    expect(data.reporterName).toBe('Ada');
    expect(data.reporterEmail).toBe('Ada@example.com');
    expect(data.pageUrl).toBe('https://events.example.org/events/demo');
  });

  async function expectHoneypotCamouflage(override: Record<string, unknown>) {
    const realId = 'cm0publicbugreport0000001';
    mocks.bugReportCreate.mockResolvedValue({ id: realId });
    const real = await POST(
      makeRequest(validBody({ website: '', title: 'Real title here now' })),
    );
    const malformed = await POST(
      makeRequest(
        validBody({
          website: 'x',
          title: 'Malformed honeypot title',
          ...override,
        }),
      ),
    );
    const realJson = (await real.json()) as { success?: boolean; id?: string };
    const malformedJson = (await malformed.json()) as {
      success?: boolean;
      id?: string;
    };
    const shape = (res: Response, json: { success?: boolean; id?: string }) => ({
      status: res.status,
      keys: Object.keys(json).sort(),
      successType: typeof json.success,
      idType: typeof json.id,
      success: json.success,
      headers: [...res.headers.entries()]
        .map(([key, value]) => `${key}: ${value}`)
        .sort(),
    });

    expect(malformed.status).toBe(201);
    expect(shape(malformed, malformedJson)).toEqual(shape(real, realJson));
    expect(malformedJson).toEqual({
      success: true,
      id: expect.stringMatching(/^c[a-z0-9]{20,32}$/),
    });
    expect(realJson).toEqual({ success: true, id: realId });
    expect(malformedJson.id).not.toBe(realJson.id);
    expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
    expect(mocks.bugReportCreate.mock.calls[0]?.[0].data.title).toBe(
      'Real title here now',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(1);
  }

  it.each([
    ['number', 1],
    ['object', { kind: 'FEEDBACK' }],
    ['array', ['FEEDBACK']],
    ['boolean', false],
  ])(
    'honeypot with type as a %s returns the real 201 shape and writes nothing',
    async (_label, type) => {
      await expectHoneypotCamouflage({ type });
    },
  );

  it.each([
    ['number', 2],
    ['object', { level: 'HIGH' }],
    ['array', ['HIGH']],
    ['boolean', true],
  ])(
    'honeypot with severity as a %s returns the real 201 shape and writes nothing',
    async (_label, severity) => {
      await expectHoneypotCamouflage({ severity });
    },
  );

  it.each([
    [
      'query only',
      'https://events.example.org/events/demo?token=query-only-token',
      '/events/demo?token=query-only-token',
      'query-only-token',
    ],
    [
      'fragment only',
      'https://events.example.org/events/demo#fragment-only-token',
      '/events/demo#fragment-only-token',
      'fragment-only-token',
    ],
    [
      'query and fragment',
      'https://events.example.org/events/demo?token=combined-query-token#combined-fragment-token',
      '/events/demo?token=combined-query-token#combined-fragment-token',
      'combined-query-token',
    ],
    [
      'relative path',
      '/events/demo?token=relative-query-token#relative-fragment-token',
      '/events/demo?token=relative-path-token#relative-path-fragment',
      'relative-query-token',
    ],
  ])(
    'stores, exports, and mirrors a %s page location without the synthetic token',
    async (_label, pageUrl, pathname, token) => {
      const res = await POST(
        makeRequest(
          validBody({
            pageUrl,
            pageContext: {
              pathname,
              pageUrl,
              viewport: { width: 390, height: 844 },
              userAgent: 'TestBrowser',
              capturedAt: '2026-10-16T12:00:00.000Z',
              qaWalkthrough: true,
              qaPageKey: 'register',
              errorCode: 'ERR_SPOOF',
              source: 'error-boundary',
            },
          }),
        ),
      );
      expect(res.status).toBe(201);
      expect(mocks.bugReportCreate).toHaveBeenCalledTimes(1);
      const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
      const stored = JSON.stringify(data);
      expect(stored).not.toContain(token);
      expect(stored).not.toContain('combined-fragment-token');
      expect(stored).not.toContain('relative-fragment-token');
      expect(stored).not.toContain('relative-path-token');
      expect(stored).not.toContain('relative-path-fragment');
      expect(data.screenshotUrl).toBeNull();
      expect(data.reporterClerkId).toBeNull();
      expect(data.eventId).toBeNull();
      expect(data.reporterEmail).toBe('Ada@example.com');
      expect(data.pageContext.qaWalkthrough).toBeUndefined();
      expect(data.pageContext.viewport).toEqual({ width: 390, height: 844 });
      expect(data.pageUrl === null || data.pageUrl.includes('/events/demo')).toBe(
        true,
      );
      expect(String(data.pageUrl ?? '')).not.toContain('?');
      expect(String(data.pageUrl ?? '')).not.toContain('#');
      expect(String(data.pageContext.pathname ?? '')).not.toContain('?');
      expect(String(data.pageContext.pageUrl ?? '')).not.toContain('?');

      const row = {
        id: 'bug-anon-1',
        status: data.status,
        type: data.type,
        severity: data.severity,
        title: data.title,
        description: data.description,
        pageUrl: data.pageUrl,
        pageContext: data.pageContext,
        screenshotUrl: data.screenshotUrl,
        reporterName: data.reporterName,
        reporterEmail: data.reporterEmail,
        reporterClerkId: data.reporterClerkId,
        eventId: data.eventId,
        githubIssueUrl: null,
        createdAt: new Date('2026-10-16T12:00:00.000Z'),
        updatedAt: new Date('2026-10-16T12:00:00.000Z'),
      };
      const shaped = shapeBugReportsForExport([row]);
      const bundle = `${bugReportsToJson([row])}\n${bugReportsToCsv([row])}\n${buildGitHubIssueBody(row)}`;
      expect(shaped[0]?.pageUrl ?? '').not.toContain(token);
      expect(bundle).not.toContain(token);
      expect(bundle).toContain('/events/demo');
    },
  );

  it('rejects a crafted credentialed page URL and writes nothing', async () => {
    const res = await POST(
      makeRequest(
        validBody({
          pageUrl:
            'https://user:crafted-secret@events.example.org/events/demo?token=crafted-query',
        }),
      ),
    );
    const json = (await res.json()) as { error?: string };
    expect(res.status).toBe(422);
    expect(json.error ?? '').not.toContain('crafted-secret');
    expect(json.error ?? '').not.toContain('crafted-query');
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('drops a crafted unsafe page URL instead of storing it', async () => {
    const res = await POST(
      makeRequest(
        validBody({
          pageUrl: 'javascript:alert(1)?token=crafted-unsafe',
          pageContext: {
            pathname: 'javascript:alert(1)?token=crafted-unsafe-path',
            pageUrl: 'not-a-url?token=crafted-unsafe-context',
          },
        }),
      ),
    );
    expect(res.status).toBe(201);
    const data = mocks.bugReportCreate.mock.calls[0]?.[0].data;
    const stored = JSON.stringify(data);
    expect(data.pageUrl).toBeNull();
    expect(stored).not.toContain('crafted-unsafe');
    expect(data.reporterEmail).toBe('Ada@example.com');
    expect(data.type).toBe('BUG');
  });
});

afterEach(() => vi.unstubAllEnvs());
