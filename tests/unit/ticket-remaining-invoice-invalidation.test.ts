/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invalidate: vi.fn(),
  notifyDiscord: vi.fn(),
  notifySlack: vi.fn(),
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  runInventoryTransaction: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/stripe', () => ({ getStripe: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  cleanupExpiredPendingRegistrations: vi.fn(),
  occupyingInventoryWhere: vi.fn(),
  runInventoryTransaction: mocks.runInventoryTransaction,
  TicketInventoryError: class TicketInventoryError extends Error {},
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlack,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: mocks.notifyDiscord,
}));
vi.mock('@/lib/public-ticket-remaining-cache', () => ({
  invalidatePublicTicketRemainingCounts: mocks.invalidate,
}));

import { markInvoicePaid } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';

const committedResult = {
  slug: 'summit',
  eventId: 'event-1',
  ticketOrderId: 'order-1',
  registrationCount: 1,
  alreadyPaid: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin-1');
});

describe('invoice-paid remaining-count invalidation (#1832)', () => {
  it('invalidates only after the inventory transaction commits a transition', async () => {
    mocks.runInventoryTransaction.mockResolvedValue(committedResult);

    await expect(markInvoicePaid('invoice-1', 'event-1')).resolves.toEqual({
      data: committedResult,
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
    expect(
      mocks.runInventoryTransaction.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.invalidate.mock.invocationCallOrder[0]);
  });

  it('does not read or write when markInvoicePaid is denied', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(markInvoicePaid('invoice-1', 'event-1')).resolves.toEqual({
      error: 'Unauthorized',
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(mocks.runInventoryTransaction).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(mocks.notifySlack).not.toHaveBeenCalled();
    expect(mocks.notifyDiscord).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('does not explicitly invalidate an already-paid no-op', async () => {
    mocks.runInventoryTransaction.mockResolvedValue({
      ...committedResult,
      alreadyPaid: true,
    });

    await markInvoicePaid('invoice-1', 'event-1');

    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it('does not invalidate when the inventory transaction rejects', async () => {
    mocks.runInventoryTransaction.mockRejectedValue(new Error('rolled back'));

    await expect(markInvoicePaid('invoice-1', 'event-1')).resolves.toEqual({
      error: 'rolled back',
    });
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });
});
