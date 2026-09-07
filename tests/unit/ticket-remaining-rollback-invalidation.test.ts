/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  assertPublicActionRateLimit: vi.fn(),
  createRegistration: vi.fn(),
  invalidate: vi.fn(),
  runInventoryTransaction: vi.fn(),
  tx: {} as Record<string, unknown>,
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: mocks.assertPublicActionRateLimit,
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({
    ok: true,
    values: [],
  }),
}));
vi.mock('@/lib/registration-answer-encryption', () => ({
  toRegistrationAnswerCreateRows: vi.fn().mockReturnValue([]),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  createRegistrationInInventoryTransaction: mocks.createRegistration,
  runInventoryTransaction: mocks.runInventoryTransaction,
  TicketInventoryError: class TicketInventoryError extends Error {},
}));
vi.mock('@/lib/public-ticket-remaining-cache', () => ({
  invalidatePublicTicketRemainingCounts: mocks.invalidate,
}));

import { claimInviteRegistrationAction } from '@/app/(public)/events/[eventSlug]/invite/actions';
import { claimCompTicket } from '@/lib/services/sponsorship';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  mocks.createRegistration.mockResolvedValue({ id: 'registration-1' });
  mocks.runInventoryTransaction.mockImplementation(
    async (operation: (tx: unknown) => Promise<unknown>) =>
      operation(mocks.tx),
  );
});

describe('rolled-back claim races do not invalidate public counts (#1832)', () => {
  it('does not invalidate when the sponsor comp claim callback cancels then throws', async () => {
    const registrationUpdate = vi.fn().mockResolvedValue({});
    mocks.tx = {
      sponsorCompTicket: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'comp-1',
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          status: 'ALLOCATED',
          claimTokenExpiresAt: null,
          event: { id: 'event-1', slug: 'summit', name: 'Summit' },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
      registrationAnswer: { createMany: vi.fn() },
      registration: { update: registrationUpdate },
    };

    await expect(
      claimCompTicket({
        claimToken: 'a'.repeat(43),
        eventSlug: 'summit',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
      }),
    ).rejects.toThrow('already been claimed');

    expect(registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it('does not invalidate when the invitation claim callback cancels then throws', async () => {
    const registrationUpdate = vi.fn().mockResolvedValue({});
    mocks.tx = {
      invitee: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'invitee-1',
          status: 'INVITED',
          suppressed: false,
          claimTokenHash: 'hash',
          claimTokenExpiresAt: null,
          registrationId: null,
          openedAt: null,
          inviteList: {
            eventId: 'event-1',
            event: { id: 'event-1', slug: 'summit', name: 'Summit' },
          },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      ticketType: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ticket-1',
          price: 0,
          name: 'Guest',
        }),
      },
      registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
      registrationAnswer: { createMany: vi.fn() },
      registration: { update: registrationUpdate },
    };

    await expect(
      claimInviteRegistrationAction({
        claimToken: 'b'.repeat(43),
        eventSlug: 'summit',
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'grace@example.com',
        ticketTypeId: 'ticket-1',
      }),
    ).resolves.toEqual({
      error: 'This invitation has already been used to register.',
    });

    expect(registrationUpdate).toHaveBeenCalledWith({
      where: { id: 'registration-1' },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });
});
