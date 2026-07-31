/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 (BotID Phase 3) — claimInviteRegistrationAction (complimentary
 * invite claim, which creates a confirmed registration and occupies
 * inventory) had no `assertNotBot()` at all. Proves the gate is wired in
 * and short-circuits before any DB read/write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  eventFindUnique: vi.fn(),
  runInventoryTransaction: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    inviteListEntry: { findFirst: vi.fn() },
  },
}));
vi.mock('@/lib/invite-lists', () => ({
  hashInviteClaimToken: vi.fn().mockReturnValue('hashed'),
  inviteClaimUnavailableReason: vi.fn().mockReturnValue(null),
  isInviteClaimTokenShape: vi.fn().mockReturnValue(true),
  isValidInviteEmail: vi.fn().mockReturnValue(true),
  normalizeInviteEmail: vi.fn((e: string) => e.trim().toLowerCase()),
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
}));
// #963 cross-vendor review (Codex): the action's actual first DB boundary is
// `runInventoryTransaction` (it wraps the invitee/registration lookups and
// writes), not `prisma.event.findUnique` — this action never calls that
// directly. Capture the real transaction entrypoint so the blocked-request
// test below proves the correct boundary was never crossed.
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  createRegistrationInInventoryTransaction: vi.fn(),
  runInventoryTransaction: mocks.runInventoryTransaction,
  TicketInventoryError: class extends Error {},
}));
vi.mock('@/lib/public-tickets', () => ({
  publiclyPurchasableTicketTypeWhere: vi.fn().mockReturnValue({}),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));

import { claimInviteRegistrationAction } from '../../src/app/(public)/events/[eventSlug]/invite/actions';

const VALID_INPUT = {
  claimToken: 'a'.repeat(20),
  eventSlug: 'acme-2027',
  firstName: 'A',
  lastName: 'B',
  email: 'a@b.com',
  ticketTypeId: 'tt-1',
};

describe('claimInviteRegistrationAction (#963 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.eventFindUnique.mockResolvedValue(null);
  });

  it('rejects a bot-classified request before any DB read/write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await claimInviteRegistrationAction(VALID_INPUT);

    expect(result).toEqual({ error: 'blocked' });
    // The action's actual first DB boundary — never reached.
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    mocks.runInventoryTransaction.mockResolvedValueOnce({
      registrationId: 'reg-1',
      eventId: 'evt-1',
      eventSlug: 'acme-2027',
      confirmationToken: null,
    });

    const result = await claimInviteRegistrationAction(VALID_INPUT);

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.runInventoryTransaction).toHaveBeenCalledTimes(1);
    expect(result.error).not.toBe('blocked');
  });
});
