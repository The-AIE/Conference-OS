/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  queueFindUnique: vi.fn(),
  queueFindFirst: vi.fn(),
  queueAggregate: vi.fn(),
  queueCreate: vi.fn(),
  queueUpdate: vi.fn(),
  queueUpdateMany: vi.fn(),
  caseFindFirst: vi.fn(),
  caseUpdate: vi.fn(),
  caseUpdateMany: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@/lib/support/outbound', () => ({
  sendSupportCaseReply: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    supportQueue: {
      findUnique: mocks.queueFindUnique,
      findFirst: mocks.queueFindFirst,
      aggregate: mocks.queueAggregate,
      create: mocks.queueCreate,
      update: mocks.queueUpdate,
      updateMany: mocks.queueUpdateMany,
    },
    supportCase: {
      findFirst: mocks.caseFindFirst,
      update: mocks.caseUpdate,
      updateMany: mocks.caseUpdateMany,
    },
  },
}));

import {
  createSupportQueueAction,
  updateSupportQueueAction,
} from '../../src/app/(admin)/organizer/events/[slug]/support/actions/queues';
import { updateSupportCasePriorityAction } from '../../src/app/(admin)/organizer/events/[slug]/support/actions/cases';
import { getNewCasePriorityForQueue } from '@/lib/support/queues';

describe('support queue and case priority actions (#1602)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'example-conf',
      name: 'Example Conf',
    });
    mocks.queueFindUnique.mockResolvedValue(null);
    mocks.queueFindFirst.mockResolvedValue({ id: 'queue-1' });
    mocks.queueAggregate.mockResolvedValue({ _max: { sortOrder: 20 } });
    mocks.queueCreate.mockResolvedValue({ id: 'queue-new' });
    mocks.queueUpdate.mockResolvedValue({ id: 'queue-1' });
    mocks.caseFindFirst.mockResolvedValue({ id: 'case-1' });
    mocks.caseUpdate.mockResolvedValue({ id: 'case-1' });
  });

  it('persists organizer-selected NORMAL explicitly when creating a queue', async () => {
    const result = await createSupportQueueAction('example-conf', {
      name: 'VIP',
      defaultPriority: 'NORMAL',
    });

    expect(result).toEqual({ success: true, id: 'queue-new' });
    expect(mocks.queueCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-1',
        slug: 'vip',
        defaultPriority: 'NORMAL',
      }),
      select: { id: true },
    });
  });

  it('uses explicit NORMAL for an older create caller that omits the field', async () => {
    await createSupportQueueAction('example-conf', { name: 'General questions' });

    expect(mocks.queueCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ defaultPriority: 'NORMAL' }),
      }),
    );
  });

  it.each(['LOW', 'NORMAL', 'HIGH', 'URGENT'])(
    'accepts the canonical %s queue default',
    async (defaultPriority) => {
      const result = await updateSupportQueueAction('example-conf', 'queue-1', {
        defaultPriority,
      });

      expect(result).toEqual({ success: true, id: 'queue-1' });
      expect(mocks.queueUpdate).toHaveBeenCalledWith({
        where: { id: 'queue-1' },
        data: { defaultPriority },
      });
    },
  );

  it('rejects invalid create and update defaults before any queue mutation', async () => {
    const created = await createSupportQueueAction('example-conf', {
      name: 'Invalid',
      defaultPriority: 'BLOCKER',
    });
    const updated = await updateSupportQueueAction('example-conf', 'queue-1', {
      defaultPriority: null as never,
    });

    expect(created).toEqual({
      success: false,
      error: 'Invalid default priority',
    });
    expect(updated).toEqual({
      success: false,
      error: 'Invalid default priority',
    });
    expect(mocks.queueCreate).not.toHaveBeenCalled();
    expect(mocks.queueUpdate).not.toHaveBeenCalled();
    expect(mocks.queueUpdateMany).not.toHaveBeenCalled();
  });

  it('updates only the future-case default and leaves existing cases untouched', async () => {
    const result = await updateSupportQueueAction('example-conf', 'queue-1', {
      defaultPriority: 'NORMAL',
    });

    expect(result).toEqual({ success: true, id: 'queue-1' });
    expect(mocks.queueFindFirst).toHaveBeenCalledWith({
      where: { id: 'queue-1', eventId: 'event-1' },
      select: { id: true },
    });
    expect(mocks.queueUpdate).toHaveBeenCalledWith({
      where: { id: 'queue-1' },
      data: { defaultPriority: 'NORMAL' },
    });
    expect(mocks.caseUpdate).not.toHaveBeenCalled();
    expect(mocks.caseUpdateMany).not.toHaveBeenCalled();

    mocks.queueFindUnique.mockResolvedValue({ defaultPriority: 'NORMAL' });
    await expect(getNewCasePriorityForQueue('queue-1')).resolves.toBe('NORMAL');
  });

  it('rejects a cross-event queue id without updating it', async () => {
    mocks.queueFindFirst.mockResolvedValue(null);

    const result = await updateSupportQueueAction('example-conf', 'other-queue', {
      defaultPriority: 'HIGH',
    });

    expect(result).toEqual({ success: false, error: 'Queue not found' });
    expect(mocks.queueFindFirst).toHaveBeenCalledWith({
      where: { id: 'other-queue', eventId: 'event-1' },
      select: { id: true },
    });
    expect(mocks.queueUpdate).not.toHaveBeenCalled();
  });

  it('rejects invalid and cross-event case-priority updates', async () => {
    const invalid = await updateSupportCasePriorityAction(
      'example-conf',
      'case-1',
      'BLOCKER',
    );
    expect(invalid).toEqual({ success: false, error: 'Invalid priority' });
    expect(mocks.caseFindFirst).not.toHaveBeenCalled();

    mocks.caseFindFirst.mockResolvedValue(null);
    const crossEvent = await updateSupportCasePriorityAction(
      'example-conf',
      'other-case',
      'HIGH',
    );
    expect(crossEvent).toEqual({ success: false, error: 'Case not found' });
    expect(mocks.caseFindFirst).toHaveBeenCalledWith({
      where: { id: 'other-case', eventId: 'event-1' },
      select: { id: true },
    });
    expect(mocks.caseUpdate).not.toHaveBeenCalled();
  });
});
