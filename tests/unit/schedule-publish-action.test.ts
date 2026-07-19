/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique, update: mocks.eventUpdate },
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { setScheduleVisibility } from '../../src/app/(admin)/organizer/events/[slug]/schedule/actions';

describe('setScheduleVisibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-1', slug: 'test-event' });
    mocks.eventUpdate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({
        scheduleStatus: data.scheduleStatus,
        schedulePublishedAt: data.schedulePublishedAt,
      })
    );
  });

  it('publishes the schedule with a timestamp and revalidates public surfaces', async () => {
    const result = await setScheduleVisibility('event-1', 'PUBLISHED');

    expect(result.ok).toBe(true);
    expect(mocks.eventUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          scheduleStatus: 'PUBLISHED',
          schedulePublishedAt: expect.any(Date),
        },
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/test-event/schedule');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/test-event/sessions');
  });

  it('returns the schedule to draft and clears its current publication timestamp', async () => {
    const result = await setScheduleVisibility('event-1', 'DRAFT');

    expect(result).toEqual({ ok: true, status: 'DRAFT', publishedAt: null });
    expect(mocks.eventUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { scheduleStatus: 'DRAFT', schedulePublishedAt: null },
      })
    );
  });

  it('rejects invalid status values before updating the event', async () => {
    await expect(setScheduleVisibility('event-1', 'LOCKED')).resolves.toEqual({
      ok: false,
      error: 'Choose a valid schedule status.',
    });
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });
});
