/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
    mocks.eventFindUnique.mockResolvedValue({ slug: 'ata-2026' });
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

    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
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

    expect(mocks.ticketTypeUpdate).toHaveBeenCalledWith({
      where: { id: 'tt_1' },
      data: expect.objectContaining({ publishRemainingCount: true }),
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      'public-ticket-remaining-counts',
      { expire: 0 },
    );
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

  it('isVendor sync does not regress vendor-class filtering semantics', async () => {
    // Vendor reports and messaging use isVendor === true. Creating a VENDOR
    // role must set that flag; non-vendor roles must clear it.
    const vendor = resolveTicketRoleFields({ roleKind: 'VENDOR' });
    const volunteer = resolveTicketRoleFields({ roleKind: 'VOLUNTEER' });
    expect(vendor.isVendor).toBe(true);
    expect(volunteer.isVendor).toBe(false);

    // Filters that query isVendor: true only match VENDOR role tickets.
    const tickets = (
      ['ATTENDEE', 'VENDOR', 'VOLUNTEER', 'SPEAKER_GUEST'] as const
    ).map((roleKind) => resolveTicketRoleFields({ roleKind }));
    const vendorClass = tickets.filter((t) => t.isVendor === true);
    expect(vendorClass).toHaveLength(1);
    expect(vendorClass[0]?.roleKind).toBe('VENDOR');
  });
});
