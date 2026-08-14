/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bugReportCreate: vi.fn(),
  checkRateLimitPreset: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { bugReport: { create: mocks.bugReportCreate } },
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimitPreset: mocks.checkRateLimitPreset,
  clientIpFromRequest: () => '127.0.0.1',
  rateLimitResponse: () =>
    new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 }),
}));

import { POST } from '@/app/api/public/report-problem/route';

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost/api/public/report-problem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/public/report-problem (#46a, anonymous-safe BugReport path)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRateLimitPreset.mockResolvedValue({ allowed: true });
  });

  it('persists a valid report into BugReport (existing #291 model, no new table) and returns 201', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-1' });

    const res = await POST(
      makeRequest({
        path: '/events/demo/register',
        description: 'The submit button did nothing',
        errorCode: 'ERR_CLI_001',
        source: 'error-boundary',
        eventSlug: 'demo',
      })
    );
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body).toEqual({ ok: true, id: 'bug-1' });

    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.title).toBe('Reported problem on /events/demo/register');
    expect(call.data.description).toContain('code: ERR_CLI_001');
    expect(call.data.description).toContain('source: error-boundary');
    expect(call.data.description).toContain('event: demo');
    expect(call.data.description).toContain('The submit button did nothing');
    expect(call.data.status).toBe('OPEN');
    expect(call.data.reporterClerkId).toBeNull();
    expect(call.data.eventId).toBeNull();
  });

  it('normalizes the path and drops the query string', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-2' });
    await POST(
      makeRequest({ path: 'events/demo?foo=1', description: 'broke' })
    );
    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageUrl).toBe('/events/demo');
  });

  it('clamps a very long path so the auto-derived title never exceeds bug-reports.ts TITLE_MAX (200) (regression: a legitimate long-route report must not 400 on an invisible "Title" field)', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-3' });
    const longPath = `/events/demo/${'a'.repeat(280)}`; // > MAX_PATH_LENGTH before normalization

    const res = await POST(makeRequest({ path: longPath, description: 'broke' }));

    expect(res.status).toBe(201);
    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.title.length).toBeLessThanOrEqual(200);
  });

  it('returns 422 without touching the database when the description is missing', async () => {
    const res = await POST(makeRequest({ path: '/events/demo' }));
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('returns 422 when the moderation gate rejects the description', async () => {
    const res = await POST(
      makeRequest({
        path: '/events/demo',
        // Same class of string the shared moderation gate already rejects
        // elsewhere in this codebase (tests/unit/bug-reports.test.ts).
        description: 'fuck this is broken',
      })
    );
    expect(res.status).toBe(422);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('is rate-limited before any validation/DB work', async () => {
    mocks.checkRateLimitPreset.mockResolvedValue({ allowed: false });

    const res = await POST(
      makeRequest({ path: '/x', description: 'spam attempt' })
    );
    expect(res.status).toBe(429);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('never throws on a malformed body (invalid JSON)', async () => {
    const req = new NextRequest('http://localhost/api/public/report-problem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('never throws when persistence fails (204, not a 500)', async () => {
    mocks.bugReportCreate.mockRejectedValue(new Error('db down'));
    const res = await POST(
      makeRequest({ path: '/x', description: 'still broken' })
    );
    expect(res.status).toBe(204);
  });

  // Retroactive cross-vendor review of merged PR #982 (Codex, post-merge)
  // found the original path went into title/pageUrl/pageContext/logs
  // verbatim, including the bearer-token segment on single-use magic-link
  // routes reachable through the same root AppErrorBoundary. Fixed
  // fix-forward; regression-tested here.
  it.each([
    ['/embed/abc123tok', '/embed/[redacted]'],
    ['/support/csat/abc123tok', '/support/csat/[redacted]'],
    ['/reports/abc123tok', '/reports/[redacted]'],
    ['/api/invoices/abc123tok', '/api/invoices/[redacted]'],
    ['/api/support/csat/abc123tok', '/api/support/csat/[redacted]'],
    ['/events/demo/invite/abc123tok', '/events/demo/invite/[redacted]'],
    [
      '/events/demo/reviewer-invite/abc123tok',
      '/events/demo/reviewer-invite/[redacted]',
    ],
    [
      '/events/demo/sponsor-claim/abc123tok',
      '/events/demo/sponsor-claim/[redacted]',
    ],
    ['/events/demo/connect/abc123tok', '/events/demo/connect/[redacted]'],
    [
      '/events/demo/register/transfer/abc123tok',
      '/events/demo/register/transfer/[redacted]',
    ],
    [
      '/events/demo/register/group/claim/abc123tok',
      '/events/demo/register/group/claim/[redacted]',
    ],
  ])(
    'redacts the bearer-token segment on known token routes: %s -> %s',
    async (rawPath, expectedRedactedPath) => {
      mocks.bugReportCreate.mockResolvedValue({ id: 'bug-redacted' });
      const res = await POST(
        makeRequest({ path: rawPath, description: 'broke here' })
      );
      expect(res.status).toBe(201);

      const call = mocks.bugReportCreate.mock.calls[0]?.[0];
      expect(call.data.pageUrl).toBe(expectedRedactedPath);
      expect(call.data.title).toBe(
        `Reported problem on ${expectedRedactedPath}`
      );
      expect(call.data.pageContext.pathname).toBe(expectedRedactedPath);
      // The real token value must never appear anywhere in the stored row.
      expect(JSON.stringify(call.data)).not.toContain('abc123tok');
    }
  );

  it('does not redact an ordinary, non-token event route', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-ordinary' });
    await POST(
      makeRequest({
        path: '/events/demo/register',
        description: 'broke here',
      })
    );
    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageUrl).toBe('/events/demo/register');
  });

  it('strips control characters from the captured User-Agent before storing it (pageContext bypasses assertClean)', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-ua' });
    // A raw control byte in a header value is rejected by the standard
    // Headers/fetch API at construction time (confirmed: `new NextRequest`
    // throws "invalid header value" for one), so this drives the code path
    // directly with a minimal fake request rather than going through that
    // constructor -- proving stripControlChars actually runs on this field
    // as defense-in-depth, independent of whether every possible HTTP
    // client/proxy in front of this route enforces the same validation.
    const uaWithControlBytes = 'Mozilla/5.0\x07\x00(evil)';
    const fakeReq = {
      headers: { get: (name: string) => (name === 'user-agent' ? uaWithControlBytes : null) },
      json: async () => ({ path: '/x', description: 'broke here' }),
    } as unknown as NextRequest;

    const res = await POST(fakeReq);
    expect(res.status).toBe(201);

    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageContext.userAgent).toBe('Mozilla/5.0(evil)');
  });

  it('caps the captured User-Agent length before storing it in pageContext', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-ua-long' });
    const longUa = 'X'.repeat(500);
    const req = new NextRequest('http://localhost/api/public/report-problem', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': longUa,
      },
      body: JSON.stringify({ path: '/x', description: 'broke here' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);

    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageContext.userAgent.length).toBeLessThanOrEqual(300);
  });

  // Round 1 of retroactive review correctly flagged that stripControlChars
  // alone does not remove zero-width/bidi-override characters (they are
  // not C0/C1 controls) -- the RTL-override char below (U+202E) can visually
  // spoof a displayed string's direction/content if it survives into a
  // triage view or mirrored GitHub issue.
  it('strips zero-width and bidi-override characters from the path', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-bidi-path' });
    const pathWithBidi = '/events/demo\u202eevil\u200b';
    await POST(
      makeRequest({ path: pathWithBidi, description: 'broke here' })
    );
    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageUrl).toBe('/events/demoevil');
    expect(call.data.pageUrl).not.toContain('\u202e');
    expect(call.data.pageUrl).not.toContain('\u200b');
  });

  it('strips zero-width and bidi-override characters from the User-Agent', async () => {
    mocks.bugReportCreate.mockResolvedValue({ id: 'bug-bidi-ua' });
    // Headers/fetch can only carry ByteString (Latin-1) header values, so a
    // real U+202E/U+200B can never arrive via `new NextRequest(...)` in this
    // test harness -- same constraint as the control-byte test above. Drive
    // the code path directly with a minimal fake request instead.
    const uaWithBidi = 'Mozilla/5.0\u202eevil\u200b';
    const fakeReq = {
      headers: { get: (name: string) => (name === 'user-agent' ? uaWithBidi : null) },
      json: async () => ({ path: '/x', description: 'broke here' }),
    } as unknown as NextRequest;

    const res = await POST(fakeReq);
    expect(res.status).toBe(201);
    const call = mocks.bugReportCreate.mock.calls[0]?.[0];
    expect(call.data.pageContext.userAgent).toBe('Mozilla/5.0evil');
  });
});
