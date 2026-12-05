/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runInventoryTransaction: vi.fn(),
  registrationUpdate: vi.fn(),
  registrationFindFirst: vi.fn(),
  groupSeatUpdateMany: vi.fn(),
  emailMatchQuery: vi.fn(),
  getCurrentUser: vi.fn(),
  scheduleRecovery: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: vi.fn().mockResolvedValue({ name: 'Summit', slug: 'summit' }) },
    groupSeat: { findUnique: vi.fn().mockResolvedValue({ groupOrder: { eventId: 'event-1' } }) },
  },
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUser,
}));
vi.mock('@/lib/registrations/recovery-email', () => ({
  scheduleRegistrationRecoveryEmail: mocks.scheduleRecovery,
}));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  runInventoryTransaction: mocks.runInventoryTransaction,
  createRegistrationInInventoryTransaction: vi.fn(),
  occupyingInventoryWhere: vi.fn(),
  TicketInventoryError: class extends Error {},
}));
vi.mock('@/lib/registration-questions', () => ({
  validateRegistrationAnswers: vi.fn().mockReturnValue({ ok: true, values: [] }),
}));
vi.mock('@/lib/registration-answer-encryption', () => ({
  toRegistrationAnswerCreateRows: vi.fn().mockReturnValue([]),
}));
vi.mock('@/lib/marketing-attribution-server', () => ({
  registrationAttributionData: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/sponsor-consent-server', () => ({
  captureSponsorConsentAfterRegistration: vi.fn(),
  badgeScanReferenceAtSubmit: vi.fn(),
  loadEventSponsorTierScope: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
}));
vi.mock('@/lib/community-opt-in', () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock('@/lib/confirmation-token', () => ({
  issueConfirmationToken: vi.fn().mockReturnValue('tok'),
}));
vi.mock('next/headers', () => ({ headers: vi.fn() }));

import { claimGroupSeat } from '@/app/(public)/events/[eventSlug]/register/group/actions';
import { badgeScanReferenceAtSubmit, captureSponsorConsentAfterRegistration } from '@/lib/sponsor-consent-server';
import { ALREADY_REGISTERED_MESSAGE } from '@/lib/registrations/existing';
import { assertNotBot } from '@/lib/bot-protection';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { prisma } from '@/lib/db';

const seat = {
  id: 'seat-1',
  registrationId: 'reg-seat-1',
  revokedAt: null,
  claimedAt: null,
  groupOrder: {
    eventId: 'event-1',
    ticketTypeId: 'ticket-1',
    status: 'ACTIVE',
    paymentStatus: 'PAID',
    claimExpiresAt: new Date(Date.now() + 86_400_000),
  },
};

const input = { firstName: 'Grace', lastName: 'Hopper', email: ' Grace@Example.com ' };
const activeRow = { id: 'reg-existing', clerkUserId: null, status: 'CONFIRMED' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.registrationUpdate.mockResolvedValue({ count: 1 });
  mocks.groupSeatUpdateMany.mockResolvedValue({ count: 1 });
  mocks.registrationFindFirst.mockResolvedValue(null);
  mocks.emailMatchQuery.mockResolvedValue([{ id: 'email-match' }]);
  mocks.getCurrentUser.mockResolvedValue(null);
  mocks.runInventoryTransaction.mockImplementation(
    async (operation: (tx: unknown) => Promise<unknown>) =>
      operation({
        $queryRaw: mocks.emailMatchQuery,
        groupSeat: {
          findUnique: vi.fn().mockResolvedValue(seat),
          updateMany: mocks.groupSeatUpdateMany,
        },
        registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
        registrationAnswer: { createMany: vi.fn() },
        registration: {
          updateMany: mocks.registrationUpdate,
          findFirst: mocks.registrationFindFirst,
        },
      })
  );
});

describe('claimGroupSeat duplicate registration guard (#2001)', () => {
  const ALREADY_REGISTERED = { error: ALREADY_REGISTERED_MESSAGE, code: 'ALREADY_REGISTERED' };

  it('refuses the seat with the explicit message and emails the registrant', async () => {
    mocks.registrationFindFirst.mockResolvedValue(activeRow);

    await expect(claimGroupSeat('claim-token', input)).resolves.toEqual(ALREADY_REGISTERED);
    expect(mocks.emailMatchQuery.mock.calls[0][0].values).toEqual(['event-1', expect.any(String), ['grace@example.com']]);
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: 'event-1', id: { in: ['email-match'] } }),
      })
    );
    expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.groupSeatUpdateMany).not.toHaveBeenCalled();
  });

  it('gives a claimant signed in with that email verified the same answer and email', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_grace', email: 'grace@example.com' });
    mocks.registrationFindFirst.mockResolvedValue(activeRow);

    await expect(claimGroupSeat('claim-token', input)).resolves.toEqual(ALREADY_REGISTERED);
    expect(mocks.scheduleRecovery).toHaveBeenCalledWith('reg-existing');
    expect(mocks.groupSeatUpdateMany).not.toHaveBeenCalled();
  });

  it('an unpaid PENDING registration for the email does not block the claim', async () => {
    mocks.registrationFindFirst.mockImplementation(
      async ({ where }: { where: { status: { in: string[] } } }) =>
        where.status.in.includes('PENDING') ? { id: 'reg-pending', clerkUserId: null, status: 'PENDING' } : null
    );

    const result = await claimGroupSeat('claim-token', input);

    expect(result.error).toBeUndefined();
    expect(mocks.registrationFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.groupSeatUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleRecovery).not.toHaveBeenCalled();
  });

  it('claims the seat when the claimant has no other active registration', async () => {
    const result = await claimGroupSeat('claim-token', input);

    expect(result.error).toBeUndefined();
    expect(mocks.registrationUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'reg-seat-1', status: 'GROUP_RESERVED' } })
    );
    expect(mocks.scheduleRecovery).not.toHaveBeenCalled();
  });

  it('dates consent capture from the submit, before the seat claim commits (#329 r4689212152)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const submitted = new Date('2026-11-24T18:00:00.000Z');
      vi.setSystemTime(submitted);
      mocks.groupSeatUpdateMany.mockImplementation(async () => {
        vi.setSystemTime(new Date(Date.now() + 5_000));
        return { count: 1 };
      });

      const result = await claimGroupSeat('claim-token', input);

      expect(result.error).toBeUndefined();
      const capture = vi.mocked(captureSponsorConsentAfterRegistration);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls[0][0].submittedAt).toEqual(submitted);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads an opt-out's badge-scan reference before the claim commits and passes it to capture (#329 r4690143370)", async () => {
    const reference = { badgeScan: new Date('2026-11-20T00:00:00.000Z'), sponsorSharing: null };
    vi.mocked(badgeScanReferenceAtSubmit).mockResolvedValue(reference);

    const result = await claimGroupSeat('claim-token', { ...input, badgeScanOptOut: true });

    expect(result.error).toBeUndefined();
    expect(vi.mocked(badgeScanReferenceAtSubmit)).toHaveBeenCalledWith({
      eventId: 'event-1',
      attendeeEmail: 'grace@example.com',
      badgeScanOptOut: true,
    });
    expect(vi.mocked(badgeScanReferenceAtSubmit).mock.invocationCallOrder[0]).toBeLessThan(
      mocks.groupSeatUpdateMany.mock.invocationCallOrder[0]
    );
    expect(vi.mocked(captureSponsorConsentAfterRegistration).mock.calls[0][0].choicesBefore).toBe(reference);
  });

  it('takes the submit together with the reference read, right after the bot check (#329 r4690457882)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const submitted = new Date('2026-11-24T18:00:01.000Z');
      vi.setSystemTime(new Date('2026-11-24T18:00:00.000Z'));
      vi.mocked(assertNotBot).mockImplementationOnce(async () => {
        vi.setSystemTime(submitted);
        return { ok: true };
      });
      vi.mocked(badgeScanReferenceAtSubmit).mockImplementationOnce(async () => {
        vi.setSystemTime(new Date(submitted.getTime() + 5_000));
        return undefined;
      });

      const result = await claimGroupSeat('claim-token', { ...input, badgeScanOptOut: true });

      expect(result.error).toBeUndefined();
      const bot = vi.mocked(assertNotBot).mock.invocationCallOrder[0];
      expect(bot).toBeGreaterThan(vi.mocked(assertPublicActionRateLimit).mock.invocationCallOrder[0]);
      // The seat lookup and the reference read both wait for the bot check.
      expect(vi.mocked(prisma.groupSeat.findUnique).mock.invocationCallOrder[0]).toBeGreaterThan(bot);
      expect(vi.mocked(badgeScanReferenceAtSubmit).mock.invocationCallOrder[0]).toBeGreaterThan(bot);
      expect(vi.mocked(captureSponsorConsentAfterRegistration).mock.calls[0][0].submittedAt).toEqual(submitted);
    } finally {
      vi.useRealTimers();
    }
  });

  it('looks up no seat and reads no reference for a submit the bot check refuses, even with an opt-out and a bad email', async () => {
    vi.mocked(assertNotBot).mockResolvedValueOnce({ ok: false, error: 'Request blocked' });

    const result = await claimGroupSeat('claim-token', { ...input, email: 'not-an-email', badgeScanOptOut: true });

    expect(result).toEqual({ error: 'Request blocked' });
    expect(prisma.groupSeat.findUnique).not.toHaveBeenCalled();
    expect(badgeScanReferenceAtSubmit).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });

  it('looks up no seat and reads no reference for a well-formed opt-out the bot check refuses', async () => {
    // With a valid email the lookup would run, so this pins the bot check
    // ahead of it.
    vi.mocked(assertNotBot).mockResolvedValueOnce({ ok: false, error: 'Request blocked' });

    const result = await claimGroupSeat('claim-token', { ...input, badgeScanOptOut: true });

    expect(result).toEqual({ error: 'Request blocked' });
    expect(prisma.groupSeat.findUnique).not.toHaveBeenCalled();
    expect(badgeScanReferenceAtSubmit).not.toHaveBeenCalled();
  });

  it('looks up no seat and reads no reference for an opt-out with a bad email that passes the bot check', async () => {
    const result = await claimGroupSeat('claim-token', { ...input, email: 'not-an-email', badgeScanOptOut: true });

    expect(result).toEqual({ error: 'Enter a valid name and email' });
    expect(prisma.groupSeat.findUnique).not.toHaveBeenCalled();
    expect(badgeScanReferenceAtSubmit).not.toHaveBeenCalled();
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
  });
});
