/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveQueueWorkflowConfig } from '@/lib/support/workflow-config';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  sendEmail: vi.fn(),
  isResendConfigured: vi.fn(() => true),
  loadWorkflowConfig: vi.fn(),
  publicAppUrl: vi.fn((path: string) => `https://app.example${path}`),
  checkRateLimitPreset: vi.fn(async () => ({
    allowed: true,
    remaining: 10,
    resetAt: Date.now() + 60_000,
    limit: 10,
  })),
  clientIpFromRequest: vi.fn(() => '203.0.113.10'),
  rateLimitResponse: vi.fn(
    () =>
      new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 }),
  ),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  assertNotBot: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    supportCase: {
      findFirst: mocks.findFirst,
      findMany: mocks.findMany,
      update: mocks.update,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => mocks.isResendConfigured(),
  sendEmail: (...args: unknown[]) => mocks.sendEmail(...args),
}));

vi.mock('@/lib/support/workflows', () => ({
  loadWorkflowConfig: (...args: unknown[]) => mocks.loadWorkflowConfig(...args),
}));

vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => mocks.publicAppUrl(path),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimitPreset: mocks.checkRateLimitPreset,
  clientIpFromRequest: mocks.clientIpFromRequest,
  rateLimitResponse: mocks.rateLimitResponse,
}));

vi.mock('next/navigation', () => ({
  notFound: () => mocks.notFound(),
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: () => mocks.assertNotBot(),
}));

import {
  generateCsatToken,
  isCsatScore,
  maybeSendCsatOnResolve,
  recordCsatResponse,
} from '@/lib/support/csat';
import { GET, POST } from '@/app/api/support/csat/[token]/route';
import CsatCommentPage from '@/app/support/csat/[token]/page';

// generateCsatToken is in server-only module - import may pull server-only.
// If vitest fails, re-export pure helpers to core. Try first.

describe('CSAT core (#893)', () => {
  it('generateCsatToken is high-entropy (not cuid)', () => {
    const a = generateCsatToken();
    const b = generateCsatToken();
    expect(a).not.toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    // Deterministic shape check for randomBytes(32).toString('base64url'):
    // exactly 43 url-safe base64 chars. Catches any accidental swap to a
    // cuid/uuid generator without flaking on token content (the previous
    // startsWith('c') check failed on ~1/64 of valid random tokens).
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('isCsatScore accepts 1|2|3 only', () => {
    expect(isCsatScore(1)).toBe(true);
    expect(isCsatScore(2)).toBe(true);
    expect(isCsatScore(3)).toBe(true);
    expect(isCsatScore(0)).toBe(false);
    expect(isCsatScore(4)).toBe(false);
    expect(isCsatScore('3')).toBe(false);
  });

  it('csatEnabled defaults to false', () => {
    const resolved = resolveQueueWorkflowConfig({
      config: null,
      queueSlug: 'general',
    });
    expect(resolved.csatEnabled).toBe(false);
  });

  it('csatEnabled can be enabled per queue', () => {
    const resolved = resolveQueueWorkflowConfig({
      config: {
        queues: { sponsors: { csatEnabled: true } },
      },
      queueSlug: 'sponsors',
    });
    expect(resolved.csatEnabled).toBe(true);
  });
});

const VALID_TOKEN =
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // 43 chars base64url-shaped

describe('recordCsatResponse atomic redeem (#924)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redeems with a single conditional updateMany (unconsumed WHERE)', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });

    const result = await recordCsatResponse({
      token: VALID_TOKEN,
      score: 3,
      comment: '  great job  ',
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        csatToken: VALID_TOKEN,
        csatRespondedAt: null,
        csatScore: null,
      },
      data: {
        csatScore: 3,
        csatComment: 'great job',
        csatRespondedAt: expect.any(Date),
      },
    });
    // No non-atomic find-then-update path for the happy path
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('treats concurrent race (updateMany count 0 + already scored) as alreadyResponded', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue({
      csatRespondedAt: new Date('2026-07-30T12:00:00.000Z'),
      csatScore: 2,
    });

    const result = await recordCsatResponse({
      token: VALID_TOKEN,
      score: 1,
    });

    expect(result).toEqual({ ok: true, alreadyResponded: true });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { csatToken: VALID_TOKEN },
      select: { csatRespondedAt: true, csatScore: true },
    });
  });

  it('returns not_found when token is unknown', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue(null);

    const result = await recordCsatResponse({
      token: VALID_TOKEN,
      score: 2,
    });

    expect(result).toEqual({ ok: false, reason: 'not_found' });
  });

  it('rejects short tokens without hitting the DB', async () => {
    const result = await recordCsatResponse({ token: 'short', score: 3 });
    expect(result).toEqual({ ok: false, reason: 'invalid_token' });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});

describe('maybeSendCsatOnResolve persist-before-send (#924 rework)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isResendConfigured.mockReturnValue(true);
    mocks.loadWorkflowConfig.mockResolvedValue({
      queues: { general: { csatEnabled: true } },
    });
    mocks.findFirst.mockResolvedValue({
      id: 'case_1',
      number: 42,
      subject: 'Help',
      fromEmail: 'human@example.com',
      csatToken: null,
      csatSentAt: null,
      queue: { id: 'q1', slug: 'general', name: 'General' },
      event: {
        id: 'ev1',
        slug: 'cosmic',
        name: 'Cosmic',
        supportEmail: 'support@example.com',
      },
    });
  });

  it('claims csatToken (pending) BEFORE send, confirms csatSentAt only AFTER success', async () => {
    mocks.sendEmail.mockResolvedValue({ success: true });
    // 1st updateMany = pending claim; 2nd = confirm sentAt
    mocks.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });

    const result = await maybeSendCsatOnResolve({
      caseId: 'case_1',
      eventId: 'ev1',
    });

    expect(result).toEqual({ sent: true });
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);

    const claimOrder = mocks.updateMany.mock.invocationCallOrder[0];
    const sendOrder = mocks.sendEmail.mock.invocationCallOrder[0];
    const confirmOrder = mocks.updateMany.mock.invocationCallOrder[1];
    // Persist-before-send ordering: claim → send → confirm
    expect(claimOrder).toBeLessThan(sendOrder);
    expect(sendOrder).toBeLessThan(confirmOrder);

    // Pending claim: token only, no csatSentAt
    expect(mocks.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: 'case_1',
        csatToken: null,
        csatSentAt: null,
      },
      data: {
        csatToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      },
    });

    const claimedToken = mocks.updateMany.mock.calls[0][0].data.csatToken as string;

    // Confirm: same token, set csatSentAt
    expect(mocks.updateMany.mock.calls[1][0]).toEqual({
      where: {
        id: 'case_1',
        csatToken: claimedToken,
        csatSentAt: null,
      },
      data: {
        csatSentAt: expect.any(Date),
      },
    });

    // Email body must use the claimed token (same idempotency payload)
    const sendArgs = mocks.sendEmail.mock.calls[0][0] as {
      text: string;
      idempotencyKey: string;
    };
    expect(sendArgs.text).toContain(claimedToken);
    expect(sendArgs.idempotencyKey).toBe('support-csat-case_1');
  });

  it('on send failure keeps pending token (no csatSentAt) so retry can reuse it', async () => {
    mocks.sendEmail.mockResolvedValue({ success: false });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }); // claim only

    const result = await maybeSendCsatOnResolve({
      caseId: 'case_1',
      eventId: 'ev1',
    });

    expect(result).toEqual({ sent: false, reason: 'send_failed' });
    expect(mocks.sendEmail).toHaveBeenCalled();
    // Only the pending claim — never confirm csatSentAt on failure
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany.mock.calls[0][0].data).toEqual({
      csatToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(mocks.updateMany.mock.calls[0][0].data).not.toHaveProperty(
      'csatSentAt',
    );
  });

  it('on send throw keeps pending token (no csatSentAt)', async () => {
    mocks.sendEmail.mockRejectedValue(new Error('network'));
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });

    const result = await maybeSendCsatOnResolve({
      caseId: 'case_1',
      eventId: 'ev1',
    });

    expect(result).toEqual({ sent: false, reason: 'send_error' });
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany.mock.calls[0][0].data).not.toHaveProperty(
      'csatSentAt',
    );
  });

  it('reuses pending token on retry (same payload / no new mint)', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'case_1',
      number: 42,
      subject: 'Help',
      fromEmail: 'human@example.com',
      csatToken: VALID_TOKEN, // pending-send: token set, sentAt null
      csatSentAt: null,
      queue: { id: 'q1', slug: 'general', name: 'General' },
      event: {
        id: 'ev1',
        slug: 'cosmic',
        name: 'Cosmic',
        supportEmail: 'support@example.com',
      },
    });
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }); // confirm only

    const result = await maybeSendCsatOnResolve({
      caseId: 'case_1',
      eventId: 'ev1',
    });

    expect(result).toEqual({ sent: true });
    // No new claim — pending token already held
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'case_1',
        csatToken: VALID_TOKEN,
        csatSentAt: null,
      },
      data: {
        csatSentAt: expect.any(Date),
      },
    });

    const sendArgs = mocks.sendEmail.mock.calls[0][0] as {
      text: string;
      html: string;
      idempotencyKey: string;
    };
    expect(sendArgs.text).toContain(VALID_TOKEN);
    expect(sendArgs.html).toContain(VALID_TOKEN);
    expect(sendArgs.idempotencyKey).toBe('support-csat-case_1');
  });

  it('skips when already fully sent (csatSentAt set)', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'case_1',
      number: 42,
      subject: 'Help',
      fromEmail: 'human@example.com',
      csatToken: VALID_TOKEN,
      csatSentAt: new Date(),
      queue: { id: 'q1', slug: 'general', name: 'General' },
      event: {
        id: 'ev1',
        slug: 'cosmic',
        name: 'Cosmic',
        supportEmail: null,
      },
    });

    const result = await maybeSendCsatOnResolve({
      caseId: 'case_1',
      eventId: 'ev1',
    });

    expect(result).toEqual({ sent: false, reason: 'already_sent' });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});

describe('GET /api/support/csat/:token is read-only w.r.t. CSAT token (#924)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkRateLimitPreset.mockResolvedValue({
      allowed: true,
      remaining: 10,
      resetAt: Date.now() + 60_000,
      limit: 10,
    });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
  });

  it('redirects to the form without recording a score (even with ?score=)', async () => {
    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}?score=3`,
      { method: 'GET' },
    );

    const res = await GET(req, {
      params: Promise.resolve({ token: VALID_TOKEN }),
    });

    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    const location = res.headers.get('location') ?? '';
    expect(location).toContain(`/support/csat/${VALID_TOKEN}`);
    expect(location).toContain('score=3');
    // Must not consume / record CSAT state on GET
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('documents write footprint: rate-limit is called; CSAT tables are not', async () => {
    // GET is read-only w.r.t. the CSAT token (no recordCsatResponse / no
    // supportCase writes). The shared rate-limiter may still write a counter
    // row in production — we assert the route invokes the limiter (that is
    // the only intentional write side-effect) and never mutates CSAT state.
    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}`,
      { method: 'GET' },
    );

    await GET(req, {
      params: Promise.resolve({ token: VALID_TOKEN }),
    });

    expect(mocks.checkRateLimitPreset).toHaveBeenCalledWith(
      'public:support-csat',
      '203.0.113.10',
      'publicSensitive',
    );
    expect(mocks.clientIpFromRequest).toHaveBeenCalled();
    // Zero CSAT state writes
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('POST is the only path that records a score', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });

    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 2, comment: 'ok' }),
      },
    );

    const res = await POST(req, {
      params: Promise.resolve({ token: VALID_TOKEN }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: true, alreadyResponded: false });
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          csatToken: VALID_TOKEN,
          csatRespondedAt: null,
          csatScore: null,
        }),
        data: expect.objectContaining({ csatScore: 2 }),
      }),
    );
  });

  // #963 item 4 / #965 finding 3.
  it('rejects a bot-classified POST before any CSAT DB write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 2, comment: 'ok' }),
      },
    );

    const res = await POST(req, {
      params: Promise.resolve({ token: VALID_TOKEN }),
    });
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe('blocked');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a rate-limited POST before the bot gate or any CSAT DB write', async () => {
    mocks.checkRateLimitPreset.mockResolvedValue({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      limit: 10,
    });

    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 2, comment: 'ok' }),
      },
    );

    const res = await POST(req, {
      params: Promise.resolve({ token: VALID_TOKEN }),
    });

    expect(res.status).toBe(429);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('GET never invokes the bot check (only POST is a protected path)', async () => {
    const req = new Request(
      `https://app.example/api/support/csat/${VALID_TOKEN}`,
      { method: 'GET' },
    );

    await GET(req, { params: Promise.resolve({ token: VALID_TOKEN }) });

    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });
});

describe('CSAT bearer page metadata disclosure (#924)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows case metadata only when survey is still open', async () => {
    mocks.findFirst.mockResolvedValue({
      number: 99,
      subject: 'Secret subject line',
      csatRespondedAt: null,
      csatScore: null,
      event: { name: 'Confidential Event' },
    });

    const ui = await CsatCommentPage({
      params: Promise.resolve({ token: VALID_TOKEN }),
      searchParams: Promise.resolve({}),
    });
    const html = JSON.stringify(ui);

    expect(html).toContain('Confidential Event');
    // React children split "CASE-{n}" as ["Case [CASE-", 99, "] — ", ...]
    expect(html).toContain('CASE-');
    expect(html).toContain(',99,');
    expect(html).toContain('Secret subject line');
    expect(html).toContain('Rate your support');
  });

  it('after response shows generic thank-you without case metadata', async () => {
    mocks.findFirst.mockResolvedValue({
      number: 99,
      subject: 'Secret subject line',
      csatRespondedAt: new Date('2026-07-30T10:00:00.000Z'),
      csatScore: 3,
      event: { name: 'Confidential Event' },
    });

    const ui = await CsatCommentPage({
      params: Promise.resolve({ token: VALID_TOKEN }),
      searchParams: Promise.resolve({}),
    });
    const html = JSON.stringify(ui);

    expect(html).toContain('already recorded');
    expect(html).not.toContain('Confidential Event');
    expect(html).not.toContain('CASE-');
    expect(html).not.toContain(',99,');
    expect(html).not.toContain('Secret subject line');
    expect(html).not.toContain('Rate your support');
  });
});
