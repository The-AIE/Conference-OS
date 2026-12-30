/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import { claimSponsorCompTicketAction } from '@/app/(public)/events/[eventSlug]/sponsor-claim/actions';
import { ALREADY_REGISTERED_MESSAGE, AlreadyRegisteredError } from '@/lib/registrations/existing';
import { scheduleRegistrationRecoveryEmail } from '@/lib/registrations/recovery-email';

vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: vi.fn(async () => null),
}));
vi.mock('@/lib/registrations/recovery-email', () => ({
  scheduleRegistrationRecoveryEmail: vi.fn(),
}));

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
      event: {
        findUnique: vi.fn().mockResolvedValue({ id: 'event-1', slug: 'summit' }),
      },
      eventSponsor: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sponsor-1', eventId: 'event-1', tierId: 'tier-1', addOns: [],
        }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'sponsor-1', eventId: 'event-1', notes: null, customBenefits: null,
          tier: { ticketsIncluded: 1 }, event: { slug: 'summit' },
        }),
      },
      sponsorEntitlementPolicy: { findUnique: vi.fn().mockResolvedValue(null) },
      sponsorTicketRule: { findMany: vi.fn().mockResolvedValue([]) },
      sponsorEntitlementSource: { findMany: vi.fn().mockResolvedValue([]) },
      sponsorCompTicket: {
        findMany: vi.fn().mockResolvedValue([{ id: 'comp-1', status: 'ALLOCATED', claimedByRegistrationId: null }]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'comp-1', eventSponsorId: 'sponsor-1',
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
      registration: {
        update: registrationUpdate,
        findFirst: vi.fn().mockResolvedValue(null),
      },
      $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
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
      registration: {
        update: registrationUpdate,
        findFirst: vi.fn().mockResolvedValue(null),
      },
      $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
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

describe('invite and sponsor comp claims refuse duplicates with the explicit message (#2001)', () => {
  const ALREADY_REGISTERED = { error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED' };
  const activeRow = { id: 'reg-existing', clerkUserId: null, status: 'CONFIRMED' };
  const event = { id: 'event-1', slug: 'summit', name: 'Summit' };
  const compInput = {
    claimToken: 'a'.repeat(43),
    eventSlug: 'summit',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ADA@example.com',
  };

  function sponsorCompTx(updateMany = vi.fn()) {
    return {
      $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
      event: {
        findUnique: vi.fn().mockResolvedValue({ id: 'event-1', slug: 'summit' }),
      },
      eventSponsor: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'sponsor-1', eventId: 'event-1', tierId: 'tier-1', addOns: [],
        }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'sponsor-1', eventId: 'event-1', notes: null, customBenefits: null,
          tier: { ticketsIncluded: 1 }, event: { slug: 'summit' },
        }),
      },
      sponsorEntitlementPolicy: { findUnique: vi.fn().mockResolvedValue(null) },
      sponsorTicketRule: { findMany: vi.fn().mockResolvedValue([]) },
      sponsorEntitlementSource: { findMany: vi.fn().mockResolvedValue([]) },
      sponsorCompTicket: {
        findMany: vi.fn().mockResolvedValue([{ id: 'comp-1', status: 'ALLOCATED', claimedByRegistrationId: null }]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'comp-1', eventSponsorId: 'sponsor-1',
          eventId: 'event-1',
          ticketTypeId: 'ticket-1',
          status: 'ALLOCATED',
          claimTokenExpiresAt: null,
          event,
        }),
        updateMany,
      },
      registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
      registration: { findFirst: vi.fn().mockResolvedValue(activeRow) },
    };
  }

  it('sponsor comp service refuses an email that already holds an active registration', async () => {
    const updateMany = vi.fn();
    mocks.tx = sponsorCompTx(updateMany);

    await expect(claimCompTicket(compInput)).rejects.toBeInstanceOf(AlreadyRegisteredError);
    expect(mocks.createRegistration).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('sponsor comp claim action gives the explicit message and emails the registrant', async () => {
    mocks.tx = sponsorCompTx();

    await expect(claimSponsorCompTicketAction(compInput)).resolves.toEqual(ALREADY_REGISTERED);
    expect(vi.mocked(scheduleRegistrationRecoveryEmail)).toHaveBeenCalledWith('reg-existing');
  });

  it('invitation claim gives the explicit message, emails the registrant, and creates nothing', async () => {
    const updateMany = vi.fn();
    mocks.tx = {
      $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
      invitee: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'invitee-1',
          status: 'INVITED',
          suppressed: false,
          claimTokenHash: 'hash',
          claimTokenExpiresAt: null,
          registrationId: null,
          openedAt: null,
          inviteList: { eventId: 'event-1', event },
        }),
        updateMany,
      },
      ticketType: {
        findFirst: vi.fn().mockResolvedValue({ id: 'ticket-1', price: 0, name: 'Guest' }),
      },
      registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
      registration: { findFirst: vi.fn().mockResolvedValue(activeRow) },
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
    ).resolves.toEqual(ALREADY_REGISTERED);

    expect(vi.mocked(scheduleRegistrationRecoveryEmail)).toHaveBeenCalledWith('reg-existing');
    expect(mocks.createRegistration).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  describe('an unpaid PENDING registration for the email does not block a claim', () => {
    const pendingOnly = () =>
      vi.fn(async ({ where }: { where: { status: { in: string[] } } }) =>
        where.status.in.includes('PENDING') ? { id: 'reg-pending', clerkUserId: null, status: 'PENDING' } : null
      );

    it('sponsor comp: the guard passes and the registration is created', async () => {
      const findFirst = pendingOnly();
      mocks.tx = {
        ...sponsorCompTx(vi.fn().mockResolvedValue({ count: 0 })),
        registration: { findFirst, update: vi.fn().mockResolvedValue({}) },
        registrationAnswer: { createMany: vi.fn() },
      };

      // count 0 makes the claim lose a race after the create, so the flow stops right after the guard.
      await expect(claimCompTicket(compInput)).rejects.toThrow('already been claimed');
      expect(findFirst).toHaveBeenCalledTimes(1);
      expect(mocks.createRegistration).toHaveBeenCalledTimes(1);
      expect(vi.mocked(scheduleRegistrationRecoveryEmail)).not.toHaveBeenCalled();
    });

    it('invitation: the guard passes and the registration is created', async () => {
      const findFirst = pendingOnly();
      mocks.tx = {
        $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
        invitee: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'invitee-1',
            status: 'INVITED',
            suppressed: false,
            claimTokenHash: 'hash',
            claimTokenExpiresAt: null,
            registrationId: null,
            openedAt: null,
            inviteList: { eventId: 'event-1', event },
          }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        ticketType: {
          findFirst: vi.fn().mockResolvedValue({ id: 'ticket-1', price: 0, name: 'Guest' }),
        },
        registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
        registrationAnswer: { createMany: vi.fn() },
        registration: { findFirst, update: vi.fn().mockResolvedValue({}) },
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
      ).resolves.toEqual({ error: 'This invitation has already been used to register.' });
      expect(findFirst).toHaveBeenCalledTimes(1);
      expect(mocks.createRegistration).toHaveBeenCalledTimes(1);
      expect(vi.mocked(scheduleRegistrationRecoveryEmail)).not.toHaveBeenCalled();
    });
  });
});
