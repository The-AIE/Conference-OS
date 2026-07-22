/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  DemoModeMutationError: class DemoModeMutationError extends Error {
    constructor() {
      super('Demo mode');
      this.name = 'DemoModeMutationError';
    }
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    cfpReviewer: {
      upsert: mocks.upsert,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  addCfpReviewer,
  removeCfpReviewer,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/reviewer-actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'cosmic-2027',
  });
  mocks.upsert.mockResolvedValue({ id: 'cr_1' });
  mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe('addCfpReviewer', () => {
  it('requires admin and upserts by eventId+email', async () => {
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_1',
      '  Rev@Example.com ',
      'Ada Reviewer'
    );

    expect(result).toEqual({ success: true, id: 'cr_1' });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId_email: {
            eventId: 'event_1',
            email: 'rev@example.com',
          },
        },
        create: expect.objectContaining({
          eventId: 'event_1',
          email: 'rev@example.com',
          name: 'Ada Reviewer',
          status: 'INVITED',
          invitedByClerkId: 'admin_1',
        }),
        update: expect.objectContaining({
          status: 'INVITED',
        }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/cosmic-2027/cfp'
    );
  });

  it('rejects non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_1',
      'rev@example.com'
    );
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects eventId that does not match slug', async () => {
    const result = await addCfpReviewer(
      'cosmic-2027',
      'event_other',
      'rev@example.com'
    );
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const result = await addCfpReviewer('cosmic-2027', 'event_1', 'not-an-email');
    expect(result.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe('removeCfpReviewer', () => {
  it('soft-removes with status=REMOVED (no hard delete)', async () => {
    const result = await removeCfpReviewer(
      'cosmic-2027',
      'event_1',
      'cr_1'
    );
    expect(result).toEqual({ success: true });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'cr_1', eventId: 'event_1' },
      data: { status: 'REMOVED' },
    });
  });

  it('rejects non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    const result = await removeCfpReviewer(
      'cosmic-2027',
      'event_1',
      'cr_1'
    );
    expect(result).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
