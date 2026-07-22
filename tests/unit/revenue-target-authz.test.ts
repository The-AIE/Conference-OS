/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getCurrentUser: vi.fn(),
  findUniqueEvent: vi.fn(),
  findFirstTicketType: vi.fn(),
  setRevenueTarget: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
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
    expect(mocks.setRevenueTarget).not.toHaveBeenCalled();
  });
});
