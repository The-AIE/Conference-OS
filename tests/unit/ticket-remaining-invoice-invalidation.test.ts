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
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>()),
  cleanupExpiredPendingRegistrations: vi.fn(),
  occupyingInventoryWhere: vi.fn(),
  runInventoryTransaction: mocks.runInventoryTransaction,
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

it('rechecks capacity before confirming a legacy invoice past the one-hour ceiling (#524)', async () => {
  const now = Date.now();
  const registration = {
    id: 'registration-524', status: 'PENDING', ticketTypeId: 'ticket-524',
    createdAt: new Date(now - 60 * 60 * 1000),
    inventoryExpiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
    ticketType: { name: 'General', quantity: 1 },
  };
  const invoice = {
    id: 'invoice-524', ticketOrderId: 'order-524', status: 'OUTSTANDING',
    ticketOrder: { event: { slug: 'summit', totalCapacity: null }, registrations: [registration] },
  };
  mocks.runInventoryTransaction.mockImplementation(async operation => operation({
    ticketInvoice: {
      findFirst: async () => invoice,
      update: async ({ data }: { data: { status: string } }) => Object.assign(invoice, data),
    },
    registration: {
      count: async () => 1, // The released seat has already been sold to someone else.
      update: async ({ data }: { data: { status: string } }) => Object.assign(registration, data),
      updateMany: async () => ({ count: 0 }),
    },
    ticketOrder: { update: async () => ({}) },
    groupOrder: { updateMany: async () => ({ count: 0 }) },
  }));
  expect(await markInvoicePaid(invoice.id, 'event-1')).toEqual({ error: '"General" is sold out' });
  expect(registration.status).toBe('PENDING');
  expect(invoice.status).toBe('OUTSTANDING');
});

it.each(['PENDING', 'CANCELLED'])('refuses a late %s invoice when the released discount use was reassigned (#524)', async status => {
  const registration = { id: 'reg', status, ticketTypeId: 'ticket', discountCodeId: 'discount',
    createdAt: new Date(0), inventoryExpiresAt: new Date(0), ticketType: { quantity: 10, name: 'General' } };
  const invoice = { id: 'invoice', status: 'OUTSTANDING', ticketOrderId: 'order',
    ticketOrder: { event: { slug: 'summit', totalCapacity: 10 }, registrations: [registration] } };
  mocks.runInventoryTransaction.mockImplementation(async operation => operation({
    ticketInvoice: { findFirst: async () => invoice, update: async ({ data }: { data: object }) => Object.assign(invoice, data) },
    discountCode: { findFirst: async () => ({ id: 'discount', eventId: 'event-1', code: 'LAST', maxUses: 1, expiresAt: null }) },
    registration: { count: async () => 1, update: async ({ data }: { data: object }) => Object.assign(registration, data), updateMany: async () => ({ count: 0 }) },
    ticketOrder: { update: async () => ({}) }, groupOrder: { updateMany: async () => ({ count: 0 }) },
  }));
  expect(await markInvoicePaid('invoice', 'event-1')).toEqual({ error: 'This discount code has reached its usage limit' });
  expect(registration.status).toBe(status);
  expect(invoice.status).toBe('OUTSTANDING');
});
