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

  it('returns 400 without touching the database when the description is missing', async () => {
    const res = await POST(makeRequest({ path: '/events/demo' }));
    expect(res.status).toBe(400);
    expect(mocks.bugReportCreate).not.toHaveBeenCalled();
  });

  it('returns 400 when the moderation gate rejects the description', async () => {
    const res = await POST(
      makeRequest({
        path: '/events/demo',
        // Same class of string the shared moderation gate already rejects
        // elsewhere in this codebase (tests/unit/bug-reports.test.ts).
        description: 'fuck this is broken',
      })
    );
    expect(res.status).toBe(400);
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
});
