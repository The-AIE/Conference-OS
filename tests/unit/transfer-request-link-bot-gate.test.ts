/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 (BotID Phase 3) — requestTicketTransferLink (the transfer
 * *requester* side) was missing `assertNotBot()`, unlike its sibling
 * transferTicket (the claim side) in the same file. Proves the gate is
 * wired in and short-circuits before any DB read.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  registrationFindFirst: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    registration: { findFirst: mocks.registrationFindFirst },
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/ticket-transfer', () => ({
  auditFingerprint: vi.fn(),
  escapeEmailHtml: (s: string) => s,
  hashTransferToken: vi.fn(),
  isTransferTokenShape: (v: string) => v.length > 10,
  issueTransferToken: vi.fn(),
  TRANSFER_LINK_COOLDOWN_MS: 60_000,
  transferUnavailableReason: vi.fn().mockReturnValue(null),
  validateTransferIdentity: vi.fn().mockResolvedValue({ ok: true }),
}));

import { requestTicketTransferLink } from '../../src/app/(public)/events/[eventSlug]/register/transfer/actions';

const VALID_INPUT = { eventSlug: 'acme-2027', registrationId: 'reg-1' };

describe('requestTicketTransferLink (#963 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.registrationFindFirst.mockResolvedValue(null);
  });

  it('rejects a bot-classified request before any DB read', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await requestTicketTransferLink(VALID_INPUT);

    expect(result).toEqual({ error: 'blocked' });
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    const result = await requestTicketTransferLink(VALID_INPUT);

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.registrationFindFirst).toHaveBeenCalled();
    expect(result.error).not.toBe('blocked');
  });
});
