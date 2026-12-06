/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #972 round 3 review, HIGH finding: the Production Hub project/task pages
 * already grant edit controls to any event OWNER/ADMIN via
 * requireEventScopedPageAccess (readOnly: false), but every task/project
 * mutation action in projects/actions.ts still gated on site-global
 * requireAdmin() — an event OWNER who is NOT a site-global admin could see
 * the edit controls render, then have every one of those actions reject
 * them with "Unauthorized."
 *
 * This suite proves the fix through the REAL authorization chain, not a
 * unit mock of the decision itself: only the true external boundary (Clerk
 * identity resolution via `@clerk/nextjs/server`) and the database are
 * mocked. `requireEventMemberAction`, `getEventMemberAccess`,
 * `eventMemberAllows`, and `authorizeEventMember` all run as real,
 * unmocked code — exactly the same modules task-collab-actions.ts already
 * relies on. A passing "OWNER can..." test here proves the actual
 * permission wiring grants access; the paired "REVIEWER cannot..." test
 * proves the gate still fails closed for someone who genuinely lacks
 * `tasks:manage`, so this is not an always-allow regression.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  eventMemberUpdate: vi.fn(),
  projectFindFirst: vi.fn(),
  projectTaskAggregate: vi.fn(),
  projectTaskCreate: vi.fn(),
  projectTaskFindFirst: vi.fn(),
  projectTaskFindMany: vi.fn(),
  projectTaskUpdate: vi.fn(),
  projectTaskDelete: vi.fn(),
  recordActivity: vi.fn(),
  notifyTaskAssigned: vi.fn(),
  notifyTaskBlocked: vi.fn(),
  deleteUploadThingFiles: vi.fn(),
  revalidatePath: vi.fn(),
}));

const mockTx = {
  projectTask: {
    findFirst: mocks.projectTaskFindFirst,
    findMany: mocks.projectTaskFindMany,
    update: mocks.projectTaskUpdate,
    delete: mocks.projectTaskDelete,
  },
};

// The one true external boundary: Clerk identity resolution. Everything
// downstream of this (getEventMemberAccess, eventMemberAllows,
// authorizeEventMember, requireEventMemberAction) is REAL code.
vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({ users: { getUserList: vi.fn() } }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    // withSerializableRetry's transaction semantics are covered elsewhere
    // (prisma-retry.test.ts); this suite is about authorization, not
    // isolation, so the transaction callback just runs against the tx mock.
    $transaction: (fn: (tx: unknown) => unknown) => fn(mockTx),
    event: { findUnique: mocks.eventFindUnique },
    eventMember: {
      findFirst: mocks.eventMemberFindFirst,
      findMany: async (args: unknown) => {
        const row = await mocks.eventMemberFindFirst(args);
        return row ? [row] : [];
      },
      update: mocks.eventMemberUpdate,
    },
    project: { findFirst: mocks.projectFindFirst },
    projectTask: {
      aggregate: mocks.projectTaskAggregate,
      create: mocks.projectTaskCreate,
      findFirst: mocks.projectTaskFindFirst,
      findMany: mocks.projectTaskFindMany,
      update: mocks.projectTaskUpdate,
      delete: mocks.projectTaskDelete,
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

import {
  createTaskAction,
  updateTaskAction,
  moveTaskAction,
  deleteTaskAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/actions';

const EVENT = { id: 'event_1', slug: 'acme-2027', name: 'Acme 2027' };

function verifiedUser(id: string, email: string, role?: string) {
  return {
    id,
    publicMetadata: role ? { role } : {},
    primaryEmailAddressId: 'em_1',
    emailAddresses: [
      { id: 'em_1', emailAddress: email, verification: { status: 'verified' } },
    ],
  };
}

/** A real event OWNER who is NOT a site-global admin: Clerk carries no
 *  "admin" publicMetadata role, but the EventMember row grants OWNER on
 *  event_1. This is the exact persona the round 3 finding says was broken. */
function actAsEventOwnerNonAdmin() {
  mocks.auth.mockResolvedValue({ userId: 'user_owner' });
  mocks.currentUser.mockResolvedValue(verifiedUser('user_owner', 'owner@example.com'));
  mocks.eventMemberFindFirst.mockResolvedValue({
    id: 'em_owner',
    role: 'OWNER',
    userId: 'user_owner',
    status: 'ACTIVE',
  });
}

/** A pure REVIEWER — tasks:view only, never tasks:manage — and not a site
 *  admin. Every mutation action below must still reject this persona. */
function actAsReviewerNonAdmin() {
  mocks.auth.mockResolvedValue({ userId: 'user_rev' });
  mocks.currentUser.mockResolvedValue(verifiedUser('user_rev', 'rev@example.com'));
  mocks.eventMemberFindFirst.mockResolvedValue({
    id: 'em_rev',
    role: 'REVIEWER',
    userId: 'user_rev',
    status: 'ACTIVE',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CLERK_SECRET_KEY = 'sk_test_live_configured_key';
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_live_configured_key';
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.eventMemberUpdate.mockResolvedValue({});
  mocks.recordActivity.mockResolvedValue({ ok: true });
  mocks.deleteUploadThingFiles.mockResolvedValue({
    attempted: 0,
    deleted: true,
    orphanedKeys: [],
  });
});

describe('Production Hub task actions — real event-scoped authorization (#972 round 3 HIGH finding)', () => {
  it('createTaskAction: an event OWNER without site-admin can create a task through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectFindFirst.mockResolvedValue({ id: 'project_1', name: 'Launch' });
    mocks.projectTaskAggregate.mockResolvedValue({ _max: { sortOrder: 10 } });
    mocks.projectTaskCreate.mockResolvedValue({ id: 'task_1' });

    const result = await createTaskAction('acme-2027', 'event_1', 'project_1', {
      title: 'Book AV vendor',
    });

    expect(result).toEqual({ success: true, data: { id: 'task_1' } });
    expect(mocks.projectTaskCreate).toHaveBeenCalledTimes(1);
    expect(mocks.projectTaskCreate.mock.calls[0][0].data.createdByClerkId).toBe(
      'user_owner'
    );
  });

  it('createTaskAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await createTaskAction('acme-2027', 'event_1', 'project_1', {
      title: 'Book AV vendor',
    });

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskCreate).not.toHaveBeenCalled();
  });

  it('updateTaskAction: an event OWNER without site-admin can update a task through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectTaskFindFirst.mockResolvedValue({
      id: 'task_1',
      projectId: 'project_1',
      status: 'TODO',
      completedAt: null,
      assigneeClerkId: null,
      project: { name: 'Launch' },
    });
    mocks.projectTaskUpdate.mockResolvedValue({});

    const result = await updateTaskAction('acme-2027', 'event_1', 'task_1', {
      title: 'Book AV vendor (updated)',
      status: 'TODO',
    });

    expect(result).toEqual({ success: true });
    expect(mocks.projectTaskUpdate).toHaveBeenCalledTimes(1);
  });

  it('updateTaskAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await updateTaskAction('acme-2027', 'event_1', 'task_1', {
      title: 'Book AV vendor (updated)',
    });

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskUpdate).not.toHaveBeenCalled();
  });

  it('moveTaskAction: an event OWNER without site-admin can move a task through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectTaskFindFirst.mockResolvedValue({
      status: 'TODO',
      completedAt: null,
      title: 'Book AV vendor',
      assigneeClerkId: null,
      blockedReason: null,
      project: { name: 'Launch' },
    });
    mocks.projectTaskFindMany.mockResolvedValue([]);
    mocks.projectTaskUpdate.mockResolvedValue({});

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'TODO',
      ['task_1']
    );

    expect(result).toEqual({ success: true });
  });

  it('moveTaskAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await moveTaskAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      'TODO',
      ['task_1']
    );

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskUpdate).not.toHaveBeenCalled();
  });

  it('deleteTaskAction: an event OWNER without site-admin can delete a task through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectTaskFindFirst.mockResolvedValue({
      id: 'task_1',
      projectId: 'project_1',
      attachments: [],
    });
    mocks.projectTaskDelete.mockResolvedValue({});

    const result = await deleteTaskAction('acme-2027', 'event_1', 'task_1');

    expect(result).toEqual({ success: true });
    expect(mocks.projectTaskDelete).toHaveBeenCalledWith({ where: { id: 'task_1' } });
  });

  it('deleteTaskAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await deleteTaskAction('acme-2027', 'event_1', 'task_1');

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskDelete).not.toHaveBeenCalled();
  });
  it.each(['CHECKIN', 'wrong-event', 'unassigned'])('denies %s through the real project authorization chain', async (role) => {
    actAsEventOwnerNonAdmin();
    mocks.eventMemberFindFirst.mockImplementation(async ({ where }: { where: { eventId: string } }) =>
      role === 'unassigned' || (role === 'wrong-event' && where.eventId !== 'event_other') ? null :
        { id: 'member', role: role === 'wrong-event' ? 'OWNER' : role, userId: 'user_owner', status: 'ACTIVE', email: 'owner@example.com' });
    const result = await createTaskAction('acme-2027', 'event_1', 'project_1', { title: 'Task' });
    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskCreate).not.toHaveBeenCalled();
  });

});
