/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #972 round 5 review, HIGH finding: milestone-actions.ts (a sibling of
 * projects/actions.ts) was still gated on site-global requireAdmin() for
 * all four of its exports, even though the board (project-board-manager.tsx
 * ~389-445) and timeline (project-timeline.tsx ~117-176) UIs already render
 * these milestone/reschedule controls for any event OWNER/ADMIN member via
 * the same `readOnly` flag requireEventScopedPageAccess wires up — the
 * exact "page shows edit controls, action still rejects" bug round 3's
 * review already found and fixed in actions.ts.
 *
 * This suite proves the fix through the REAL authorization chain, not a
 * unit mock of the decision itself: only the true external boundary (Clerk
 * identity resolution via `@clerk/nextjs/server`) and the database are
 * mocked. `requireEventMemberAction`, `getEventMemberAccess`,
 * `eventMemberAllows`, and `authorizeEventMember` all run as real,
 * unmocked code — exactly the pattern
 * project-task-actions-event-scoped-authz.test.ts already established for
 * actions.ts. A passing "OWNER can..." test here proves the actual
 * permission wiring grants access; the paired "REVIEWER cannot..." test
 * proves the gate still fails closed, so this is not an always-allow
 * regression.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  eventMemberUpdate: vi.fn(),
  projectFindFirst: vi.fn(),
  projectMilestoneAggregate: vi.fn(),
  projectMilestoneCreate: vi.fn(),
  projectMilestoneFindFirst: vi.fn(),
  projectMilestoneUpdate: vi.fn(),
  projectMilestoneDelete: vi.fn(),
  projectTaskFindFirst: vi.fn(),
  projectTaskUpdate: vi.fn(),
  revalidatePath: vi.fn(),
}));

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
    projectMilestone: {
      aggregate: mocks.projectMilestoneAggregate,
      create: mocks.projectMilestoneCreate,
      findFirst: mocks.projectMilestoneFindFirst,
      update: mocks.projectMilestoneUpdate,
      delete: mocks.projectMilestoneDelete,
    },
    projectTask: {
      findFirst: mocks.projectTaskFindFirst,
      update: mocks.projectTaskUpdate,
    },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  createMilestoneAction,
  updateMilestoneAction,
  deleteMilestoneAction,
  rescheduleTaskDatesAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/milestone-actions';

const EVENT = { id: 'event_1', slug: 'acme-2027' };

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
 *  event_1. This is the exact persona the round 5 finding says was broken. */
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
});

describe('Production Hub milestone actions — real event-scoped authorization (#972 round 5 HIGH finding)', () => {
  it('createMilestoneAction: an event OWNER without site-admin can create a milestone through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectFindFirst.mockResolvedValue({ id: 'project_1' });
    mocks.projectMilestoneAggregate.mockResolvedValue({ _max: { sortOrder: 10 } });
    mocks.projectMilestoneCreate.mockResolvedValue({ id: 'milestone_1' });

    const result = await createMilestoneAction('acme-2027', 'event_1', 'project_1', {
      name: 'Venue confirmed',
      dueAt: '',
      status: 'OPEN',
    });

    expect(result).toEqual({ success: true, data: { id: 'milestone_1' } });
    expect(mocks.projectMilestoneCreate).toHaveBeenCalledTimes(1);
  });

  it('createMilestoneAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await createMilestoneAction('acme-2027', 'event_1', 'project_1', {
      name: 'Venue confirmed',
      dueAt: '',
      status: 'OPEN',
    });

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectMilestoneCreate).not.toHaveBeenCalled();
  });

  it('updateMilestoneAction: an event OWNER without site-admin can update a milestone through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectFindFirst.mockResolvedValue({ id: 'project_1' });
    mocks.projectMilestoneFindFirst.mockResolvedValue({ id: 'milestone_1' });
    mocks.projectMilestoneUpdate.mockResolvedValue({});

    const result = await updateMilestoneAction(
      'acme-2027',
      'event_1',
      'project_1',
      'milestone_1',
      { name: 'Venue confirmed (updated)', dueAt: '', status: 'OPEN' }
    );

    expect(result).toEqual({ success: true });
    expect(mocks.projectMilestoneUpdate).toHaveBeenCalledTimes(1);
  });

  it('updateMilestoneAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await updateMilestoneAction(
      'acme-2027',
      'event_1',
      'project_1',
      'milestone_1',
      { name: 'Venue confirmed (updated)', dueAt: '', status: 'OPEN' }
    );

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectMilestoneUpdate).not.toHaveBeenCalled();
  });

  it('deleteMilestoneAction: an event OWNER without site-admin can delete a milestone through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectFindFirst.mockResolvedValue({ id: 'project_1' });
    mocks.projectMilestoneFindFirst.mockResolvedValue({ id: 'milestone_1' });
    mocks.projectMilestoneDelete.mockResolvedValue({});

    const result = await deleteMilestoneAction(
      'acme-2027',
      'event_1',
      'project_1',
      'milestone_1'
    );

    expect(result).toEqual({ success: true });
    expect(mocks.projectMilestoneDelete).toHaveBeenCalledWith({
      where: { id: 'milestone_1' },
    });
  });

  it('deleteMilestoneAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await deleteMilestoneAction(
      'acme-2027',
      'event_1',
      'project_1',
      'milestone_1'
    );

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectMilestoneDelete).not.toHaveBeenCalled();
  });

  it('rescheduleTaskDatesAction: an event OWNER without site-admin can reschedule a task through the real action', async () => {
    actAsEventOwnerNonAdmin();
    mocks.projectTaskFindFirst.mockResolvedValue({ id: 'task_1' });
    mocks.projectTaskUpdate.mockResolvedValue({});

    const result = await rescheduleTaskDatesAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      '2026-08-04',
      '2026-08-06'
    );

    expect(result).toEqual({ success: true });
    expect(mocks.projectTaskUpdate).toHaveBeenCalledTimes(1);
  });

  it('rescheduleTaskDatesAction: a REVIEWER without site-admin (tasks:view only) is rejected', async () => {
    actAsReviewerNonAdmin();

    const result = await rescheduleTaskDatesAction(
      'acme-2027',
      'event_1',
      'project_1',
      'task_1',
      '2026-08-04',
      '2026-08-06'
    );

    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectTaskUpdate).not.toHaveBeenCalled();
  });
  it.each(['CHECKIN', 'wrong-event', 'unassigned'])('denies %s through the real project authorization chain', async (role) => {
    actAsEventOwnerNonAdmin();
    mocks.eventMemberFindFirst.mockImplementation(async ({ where }: { where: { eventId: string } }) =>
      role === 'unassigned' || (role === 'wrong-event' && where.eventId !== 'event_other') ? null :
        { id: 'member', role: role === 'wrong-event' ? 'OWNER' : role, userId: 'user_owner', status: 'ACTIVE', email: 'owner@example.com' });
    const result = await createMilestoneAction('acme-2027', 'event_1', 'project_1', { name: 'Milestone', dueAt: '', status: 'OPEN' });
    expect(result).toEqual({ success: false, error: 'Not authorized for this event' });
    expect(mocks.projectMilestoneCreate).not.toHaveBeenCalled();
  });

});
