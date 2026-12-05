/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  getCurrentUser: vi.fn(),
  findUniqueEvent: vi.fn(),
  findFirstTicketType: vi.fn(),
  setRevenueTarget: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.findUniqueEvent },
    ticketType: { findFirst: mocks.findFirstTicketType },
  },
}));
vi.mock('@/lib/services/revenue-dashboard', () => ({
  setRevenueTarget: mocks.setRevenueTarget,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { setRevenueTargetAction } from '@/app/(admin)/organizer/events/[slug]/revenue/actions';

afterEach(() => {
  vi.clearAllMocks();
});

describe('setRevenueTargetAction event-scoped authorization (#261)', () => {
  it('rejects when the client eventId does not match the route slug', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });
    // Route slug resolves to a DIFFERENT event than the supplied eventId.
    mocks.findUniqueEvent.mockResolvedValue({ id: 'event_REAL' });

    const res = await setRevenueTargetAction(
      'event-a',
      'event_SPOOFED',
      'sponsorship',
      100000
    );

    expect(res.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_SPOOFED',
    });
    expect(mocks.setRevenueTarget).not.toHaveBeenCalled();
  });

  it('writes the target using the slug-resolved event id when they match', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });
    mocks.findUniqueEvent.mockResolvedValue({ id: 'event_A' });

    const res = await setRevenueTargetAction(
      'event-a',
      'event_A',
      'sponsorship',
      250000
    );

    expect(res.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_A',
    });
    expect(mocks.setRevenueTarget).toHaveBeenCalledWith(
      'event_A',
      'sponsorship',
      250000,
      'admin_1'
    );
  });

  it('rejects a ticket-type stream that belongs to another event', async () => {
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });
    mocks.findUniqueEvent.mockResolvedValue({ id: 'event_A' });
    mocks.findFirstTicketType.mockResolvedValue(null); // not in event_A

    const res = await setRevenueTargetAction(
      'event-a',
      'event_A',
      'ticket-type:tt_from_event_B',
      100000
    );

    expect(res.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_A',
    });
    expect(mocks.setRevenueTarget).not.toHaveBeenCalled();
  });

  it('writes nothing when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    const res = await setRevenueTargetAction('event-a', 'event_A', 'sponsorship', 100000);

    expect(res).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_A',
    });
    expect(mocks.findUniqueEvent).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.setRevenueTarget).not.toHaveBeenCalled();
  });
});
