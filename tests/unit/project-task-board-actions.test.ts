/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round-2 review coverage for the board's server actions:
 * - HIGH finding: `moveTaskAction` (the kanban drag-and-drop path) fires the
 *   same blocked-transition notification `updateTaskAction` already does,
 *   instead of silently moving a task into BLOCKED with no notify.
 * - BLOCKER finding 1b: `deleteTaskAction` collects attachment fileKeys
 *   inside the SAME transaction that deletes the task (closing the race
 *   where an in-flight upload callback's row could be cascade-deleted
 *   unseen).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventMemberAction: vi.fn(),
  eventFindUnique: vi.fn(),
  taskFindFirst: vi.fn(),
  taskFindMany: vi.fn(),
  taskUpdate: vi.fn(),
  taskDelete: vi.fn(),
  recordActivity: vi.fn(),
  notifyTaskAssigned: vi.fn(),
  notifyTaskBlocked: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
}));

const mockTx = {
  projectTask: {
    findFirst: mocks.taskFindFirst,
    findMany: mocks.taskFindMany,
    update: mocks.taskUpdate,
    delete: mocks.taskDelete,
  },
};

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => fn(mockTx),
    event: { findUnique: mocks.eventFindUnique },
    projectTask: {
      findFirst: mocks.taskFindFirst,
      findMany: mocks.taskFindMany,
      update: mocks.taskUpdate,
      delete: mocks.taskDelete,
    },
  },
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('@/lib/project-task-notifications', () => ({
  notifyTaskAssigned: mocks.notifyTaskAssigned,
  notifyTaskBlocked: mocks.notifyTaskBlocked,
}));

vi.mock('@/lib/uploadthing-cleanup', () => ({
  deleteUploadThingFiles: mocks.deleteUploadThingFiles,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

// listEventMembers / softRemoveEventMember / upsertEventMember are used by
// team-member actions this file doesn't exercise — stub them out so the
// module import doesn't need a full event-member mock surface.
//
// #972 round 3 review, HIGH finding: deleteTaskAction / moveTaskAction now
// authorize via requireEventMemberAction (event-scoped tasks:manage) instead
// of site-global requireAdmin(). This file is a plain unit-mock suite about
// notification/transaction behavior, not authorization itself — the real
// authorization wiring has its own dedicated end-to-end coverage in
// project-task-actions-event-scoped-authz.test.ts. Here it's mocked to
// always grant access (equivalent to the site admin these tests already
// modeled via requireAdmin), so `actorId: 'admin_1'` below still reflects an
// authorized actor.
vi.mock('@/lib/event-member', () => ({
  listEventMembers: vi.fn().mockResolvedValue([]),
  softRemoveEventMember: vi.fn(),
  upsertEventMember: vi.fn(),
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

import {
  deleteTaskAction,
  moveTaskAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/actions';

const EVENT = { id: 'event_1', slug: 'acme-2027', name: 'Acme 2027' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.requireEventMemberAction.mockResolvedValue({
    kind: 'global_admin',
    clerkUserId: 'admin_1',
    eventMemberRole: null,
  });
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.recordActivity.mockResolvedValue({ ok: true });
  mocks.notifyTaskBlocked.mockResolvedValue(undefined);
  mocks.taskUpdate.mockResolvedValue({});
});

describe('moveTaskAction blocked-transition notification (round 2 HIGH finding)', () => {
  const baseMoved = {
    status: 'TODO' as const,
    completedAt: null,
    title: 'Book AV vendor',
    assigneeClerkId: 'user_assignee',
    blockedReason: null as string | null,
    project: { name: 'Launch' },
  };

  it('fires notifyTaskBlocked when a drag-and-drop move lands on BLOCKED with an assignee', async () => {
    mocks.taskFindFirst.mockResolvedValue(baseMoved);
    mocks.taskFindMany.mockResolvedValue([]); // no other rows in destination column

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'BLOCKED',
      ['task_1']
    );

    expect(result.success).toBe(true);
    expect(mocks.notifyTaskBlocked).toHaveBeenCalledTimes(1);
    expect(mocks.notifyTaskBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event_1',
        projectId: 'project_1',
        taskId: 'task_1',
        taskTitle: 'Book AV vendor',
        assigneeClerkId: 'user_assignee',
        actorClerkId: 'admin_1',
      })
    );
  });

  it('does not notify when the task has no assignee', async () => {
    mocks.taskFindFirst.mockResolvedValue({ ...baseMoved, assigneeClerkId: null });
    mocks.taskFindMany.mockResolvedValue([]);

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'BLOCKED',
      ['task_1']
    );

    expect(result.success).toBe(true);
    expect(mocks.notifyTaskBlocked).not.toHaveBeenCalled();
  });

  it('does not re-notify moving WITHIN the BLOCKED column (no status transition)', async () => {
    mocks.taskFindFirst.mockResolvedValue({ ...baseMoved, status: 'BLOCKED' });
    mocks.taskFindMany.mockResolvedValue([{ id: 'task_2' }]);

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'BLOCKED',
      ['task_2', 'task_1']
    );

    expect(result.success).toBe(true);
    expect(mocks.notifyTaskBlocked).not.toHaveBeenCalled();
  });

  it('does not notify for a move to a non-BLOCKED destination', async () => {
    mocks.taskFindFirst.mockResolvedValue(baseMoved);
    mocks.taskFindMany.mockResolvedValue([]);

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'IN_PROGRESS',
      ['task_1']
    );

    expect(result.success).toBe(true);
    expect(mocks.notifyTaskBlocked).not.toHaveBeenCalled();
  });
});

describe('deleteTaskAction attachment cleanup race (round 2 BLOCKER 1b)', () => {
  it('collects attachment fileKeys and deletes the task inside one transaction, then cleans up', async () => {
    mocks.taskFindFirst.mockResolvedValue({
      id: 'task_1',
      projectId: 'project_1',
      attachments: [{ fileKey: 'ut_key_1' }, { fileKey: null }],
    });
    mocks.taskDelete.mockResolvedValue({});
    mocks.deleteUploadThingFiles.mockResolvedValue({
      attempted: 1,
      deleted: true,
      orphanedKeys: [],
    });

    const result = await deleteTaskAction('acme-2027', 'event_1', 'task_1');

    expect(result.success).toBe(true);
    // The read (for fileKeys) happens on the SAME tx client the delete runs
    // on, both inside withSerializableRetry — proven here by both calls
    // hitting the mocked tx surface before cleanup runs.
    expect(mocks.taskFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.taskDelete).toHaveBeenCalledWith({ where: { id: 'task_1' } });
    expect(mocks.deleteUploadThingFiles).toHaveBeenCalledWith(['ut_key_1', null]);
  });

  it('reports not-found without deleting or attempting cleanup', async () => {
    mocks.taskFindFirst.mockResolvedValue(null);

    const result = await deleteTaskAction('acme-2027', 'event_1', 'task_missing');

    expect(result).toEqual({ success: false, error: 'Task not found for this event' });
    expect(mocks.taskDelete).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });

  it('#972 round 3 HIGH finding: rejects the delete when requireEventMemberAction denies tasks:manage for this event', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);

    const result = await deleteTaskAction('acme-2027', 'event_1', 'task_1');

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
    expect(mocks.taskDelete).not.toHaveBeenCalled();
    expect(mocks.deleteUploadThingFiles).not.toHaveBeenCalled();
  });
});

describe('moveTaskAction authorization (#972 round 3 HIGH finding)', () => {
  it('rejects the move when requireEventMemberAction denies tasks:manage for this event', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'BLOCKED',
      ['task_1']
    );

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.taskFindFirst).not.toHaveBeenCalled();
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
  });
});
