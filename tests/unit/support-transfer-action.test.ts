/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  caseFindFirst: vi.fn(),
  destFindUnique: vi.fn(),
  transfer: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    supportCase: { findFirst: mocks.caseFindFirst },
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock('@/lib/support/transfer-event', () => ({
  transferSupportCaseToEvent: mocks.transfer,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn() }),
}));

import { transferSupportCaseEventAction } from '@/app/(admin)/organizer/events/[slug]/support/actions/cases';

describe('transferSupportCaseEventAction (#1745)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique
      .mockResolvedValueOnce({ id: 'evt-src', slug: 'example-conf-2025', name: '2025' })
      .mockResolvedValueOnce({ id: 'evt-dst', slug: 'example-conf-2026' });
    mocks.caseFindFirst.mockResolvedValue({
      id: 'case-1',
      eventId: 'evt-src',
      queueId: 'q-src',
      number: 12,
    });
    mocks.transfer.mockResolvedValue({
      ok: true,
      caseId: 'case-1',
      sourceEventSlug: 'example-conf-2025',
      destinationEventSlug: 'example-conf-2026',
      destinationNumber: 8,
    });
  });

  it('rejects when requireAdmin fails (actor is not admin)', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await transferSupportCaseEventAction(
      'example-conf-2025',
      'case-1',
      'evt-dst',
    );
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'example-conf-2025',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.caseFindFirst).not.toHaveBeenCalled();
    expect(mocks.transfer).not.toHaveBeenCalled();
  });

  it('rejects when the destination event is missing', async () => {
    mocks.eventFindUnique.mockReset();
    mocks.eventFindUnique
      .mockResolvedValueOnce({ id: 'evt-src', slug: 'example-conf-2025', name: '2025' })
      .mockResolvedValueOnce(null);
    const result = await transferSupportCaseEventAction(
      'example-conf-2025',
      'case-1',
      'missing',
    );
    expect(result).toEqual({
      success: false,
      error: 'Destination event not found',
    });
    expect(mocks.transfer).not.toHaveBeenCalled();
  });

  it('refreshes both source and destination inbox surfaces', async () => {
    const result = await transferSupportCaseEventAction(
      'example-conf-2025',
      'case-1',
      'evt-dst',
      'Wrong year',
    );
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'example-conf-2025',
    });
    expect(mocks.transfer).toHaveBeenCalledWith({
      caseId: 'case-1',
      destinationEventId: 'evt-dst',
      actorId: 'admin-1',
      reason: 'Wrong year',
      expectedEventId: 'evt-src',
      expectedQueueId: 'q-src',
      expectedNumber: 12,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/example-conf-2025/support',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/example-conf-2026/support',
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/support/sponsors',
    );
  });
});
