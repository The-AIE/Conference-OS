/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isTicketRoleKind,
  normalizeTicketRoleKind,
  resolveTicketRoleFields,
  ticketRoleBadgeLabel,
} from '@/lib/ticket-role';

describe('ticket role helpers (#48)', () => {
  it('validates and normalizes roleKind values', () => {
    expect(isTicketRoleKind('VENDOR')).toBe(true);
    expect(isTicketRoleKind('nope')).toBe(false);
    expect(normalizeTicketRoleKind('VOLUNTEER')).toBe('VOLUNTEER');
    expect(normalizeTicketRoleKind('garbage')).toBe('ATTENDEE');
    expect(ticketRoleBadgeLabel('SPEAKER_GUEST')).toBe('Speaker Guest');
    expect(ticketRoleBadgeLabel('ATTENDEE')).toBeNull();
  });

  it('syncs isVendor true only for VENDOR roleKind', () => {
    expect(resolveTicketRoleFields({ roleKind: 'VENDOR' })).toEqual({
      roleKind: 'VENDOR',
      isVendor: true,
    });
    expect(resolveTicketRoleFields({ roleKind: 'VOLUNTEER' })).toEqual({
      roleKind: 'VOLUNTEER',
      isVendor: false,
    });
    expect(resolveTicketRoleFields({ roleKind: 'SPEAKER_GUEST' })).toEqual({
      roleKind: 'SPEAKER_GUEST',
      isVendor: false,
    });
    expect(resolveTicketRoleFields({ roleKind: 'ATTENDEE' })).toEqual({
      roleKind: 'ATTENDEE',
      isVendor: false,
    });
  });

  it('derives VENDOR from legacy isVendor when roleKind is omitted', () => {
    expect(resolveTicketRoleFields({ isVendor: true })).toEqual({
      roleKind: 'VENDOR',
      isVendor: true,
    });
    expect(resolveTicketRoleFields({ isVendor: false })).toEqual({
      roleKind: 'ATTENDEE',
      isVendor: false,
    });
    expect(resolveTicketRoleFields({})).toEqual({
      roleKind: 'ATTENDEE',
      isVendor: false,
    });
  });

  it('roleKind wins over a conflicting isVendor flag', () => {
    expect(
      resolveTicketRoleFields({ roleKind: 'VOLUNTEER', isVendor: true })
    ).toEqual({ roleKind: 'VOLUNTEER', isVendor: false });
    expect(
      resolveTicketRoleFields({ roleKind: 'VENDOR', isVendor: false })
    ).toEqual({ roleKind: 'VENDOR', isVendor: true });
  });
});

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  ticketTypeCreate: vi.fn(),
  ticketTypeFindUnique: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  ticketTypeUpdate: vi.fn(),
  eventFindUnique: vi.fn(),
  getTicketInventoryCounts: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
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

vi.mock('@/lib/db', () => ({
  prisma: {
    ticketType: {
      create: mocks.ticketTypeCreate,
      findUnique: mocks.ticketTypeFindUnique,
      findMany: mocks.ticketTypeFindMany,
      update: mocks.ticketTypeUpdate,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: mocks.revalidateTag,
}));

vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: mocks.getTicketInventoryCounts,
  cleanupExpiredPendingRegistrations: vi.fn(),
  occupyingInventoryWhere: vi.fn(),
  runInventoryTransaction: vi.fn(),
  TicketInventoryError: class TicketInventoryError extends Error {},
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: vi.fn(),
}));

import {
  createTicketType,
  updateTicketType,
} from '@/app/(admin)/organizer/events/[slug]/tickets/actions';

describe('ticket type actions persist roleKind (#48)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.eventFindUnique.mockResolvedValue({ slug: 'example-conf-2026' });
    // #198 ladder validation loads event siblings before create/update.
    mocks.ticketTypeFindMany.mockResolvedValue([]);
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([['tt_1', { occupied: 0, sold: 0, held: 0, remaining: 100 }]])
    );
  });

  it('createTicketType writes roleKind and synced isVendor', async () => {
    mocks.ticketTypeCreate.mockResolvedValue({
      id: 'tt_1',
      roleKind: 'VOLUNTEER',
      isVendor: false,
    });

    const result = await createTicketType({
      eventId: 'event_1',
      name: 'Volunteer Pass',
      price: 0,
      quantity: 50,
      isVirtual: false,
      roleKind: 'VOLUNTEER',
    });

    expect(result.error).toBeUndefined();
    expect(mocks.ticketTypeCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event_1',
        name: 'Volunteer Pass',
        roleKind: 'VOLUNTEER',
        isVendor: false,
      }),
    });
  });

  it('requires admin before writes and defaults public remaining counts off', async () => {
    mocks.ticketTypeCreate.mockResolvedValue({
      id: 'tt_default_private',
      publishRemainingCount: false,
    });

    await createTicketType({
      eventId: 'event_1',
      name: 'General Admission',
      price: 10000,
      quantity: 100,
      isVirtual: false,
    });

    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.ticketTypeCreate.mock.invocationCallOrder[0],
    );
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.ticketTypeCreate.mock.invocationCallOrder[0],
    );
    expect(mocks.ticketTypeCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ publishRemainingCount: false }),
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });

  it('persists an explicit public remaining-count choice on edit', async () => {
    mocks.ticketTypeFindUnique.mockResolvedValue({
      id: 'tt_1',
      eventId: 'event_1',
      quantity: 100,
      publishRemainingCount: false,
      roleKind: 'ATTENDEE',
      isVendor: false,
    });
    mocks.ticketTypeUpdate.mockResolvedValue({
      id: 'tt_1',
      publishRemainingCount: true,
    });

    await updateTicketType({
      id: 'tt_1',
      publishRemainingCount: true,
    });

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.ticketTypeUpdate).toHaveBeenCalledWith({
      where: { id: 'tt_1' },
      data: expect.objectContaining({ publishRemainingCount: true }),
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
  });

  it('createTicketType deny runs no read or write', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await createTicketType({
      eventId: 'event_1',
      name: 'General Admission',
      price: 10000,
      quantity: 100,
      isVirtual: false,
    });
    expect(result).toEqual({ error: 'Failed to create ticket type' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.ticketTypeFindMany).not.toHaveBeenCalled();
    expect(mocks.ticketTypeCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('updateTicketType deny runs no read or write', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await updateTicketType({
      id: 'tt_1',
      publishRemainingCount: true,
    });
    expect(result).toEqual({ error: 'Failed to update ticket type' });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
    expect(mocks.ticketTypeFindMany).not.toHaveBeenCalled();
    expect(mocks.ticketTypeUpdate).not.toHaveBeenCalled();
  });

  it('createTicketType marks vendor role with isVendor true for class filters', async () => {
    mocks.ticketTypeCreate.mockResolvedValue({
      id: 'tt_v',
      roleKind: 'VENDOR',
      isVendor: true,
    });

    await createTicketType({
      eventId: 'event_1',
      name: 'Exhibitor',
      price: 50000,
      quantity: 20,
      isVirtual: false,
      roleKind: 'VENDOR',
    });

    expect(mocks.ticketTypeCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        roleKind: 'VENDOR',
        isVendor: true,
      }),
    });
  });

  it('legacy isVendor-only create still sets VENDOR roleKind', async () => {
    mocks.ticketTypeCreate.mockResolvedValue({
      id: 'tt_legacy',
      roleKind: 'VENDOR',
      isVendor: true,
    });

    await createTicketType({
      eventId: 'event_1',
      name: 'Booth',
      price: 10000,
      quantity: 10,
      isVirtual: false,
      isVendor: true,
    });

    expect(mocks.ticketTypeCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        roleKind: 'VENDOR',
        isVendor: true,
      }),
    });
  });

  it('updateTicketType persists roleKind and keeps isVendor in sync', async () => {
    mocks.ticketTypeFindUnique.mockResolvedValue({
      id: 'tt_1',
      eventId: 'event_1',
      quantity: 100,
      roleKind: 'ATTENDEE',
      isVendor: false,
    });
    mocks.ticketTypeUpdate.mockResolvedValue({
      id: 'tt_1',
      roleKind: 'SPEAKER_GUEST',
      isVendor: false,
    });

    const result = await updateTicketType({
      id: 'tt_1',
      roleKind: 'SPEAKER_GUEST',
    });

    expect(result.error).toBeUndefined();
    expect(mocks.ticketTypeUpdate).toHaveBeenCalledWith({
      where: { id: 'tt_1' },
      data: expect.objectContaining({
        roleKind: 'SPEAKER_GUEST',
        isVendor: false,
      }),
    });
  });
});
