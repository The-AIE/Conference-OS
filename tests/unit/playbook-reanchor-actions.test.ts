/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #973 re-anchoring server actions: authz fails closed, apply recomputes
 * the proposal inside the SERIALIZABLE transaction and refuses a stale
 * preview hash, DONE work is never moved, and a drift-free project
 * applies as a no-op.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mocks, mockDb } = vi.hoisted(() => {
  const mocks = {
    requireEventMemberAction: vi.fn(),
    eventFindUnique: vi.fn(),
    projectFindFirst: vi.fn(),
    projectUpdate: vi.fn(),
    taskFindMany: vi.fn(),
    milestoneFindMany: vi.fn(),
    taskUpdate: vi.fn(),
    taskUpdateMany: vi.fn(),
    milestoneUpdate: vi.fn(),
    milestoneUpdateMany: vi.fn(),
    recordActivity: vi.fn(),
    revalidatePath: vi.fn(),
  };
  const mockDb = {
    event: { findUnique: mocks.eventFindUnique },
    project: { findFirst: mocks.projectFindFirst, update: mocks.projectUpdate },
    projectTask: {
      findMany: mocks.taskFindMany,
      update: mocks.taskUpdate,
      updateMany: mocks.taskUpdateMany,
    },
    projectMilestone: {
      findMany: mocks.milestoneFindMany,
      update: mocks.milestoneUpdate,
      updateMany: mocks.milestoneUpdateMany,
    },
  };
  return { mocks, mockDb };
});

vi.mock('@/lib/db', () => ({
  prisma: mockDb,
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: (fn: (tx: unknown) => unknown) => fn(mockDb),
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  applyPlaybookReanchorAction,
  previewPlaybookReanchorAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/playbook-actions';
import { STALE_REANCHOR_PLAN_ERROR } from '../../src/lib/project-reanchor-core';

const EVENT = {
  id: 'evt1',
  slug: 'ata-2027',
  // Close CFP T-120 under this start = 2026-12-16.
  startDate: new Date('2027-04-15T00:00:00.000Z'),
};

const TEMPLATE_PROJECT = {
  id: 'proj1',
  name: 'Conference production',
  templateId: 'tpl1',
  playbookAppliedAnchorAt: new Date('2027-04-01T00:00:00.000Z'),
  template: {
    itemsJson: [
      { title: 'Close CFP', dueOffsetDays: -120, milestone: 'Program' },
      { title: 'Final AV order', dueOffsetDays: -30 },
    ],
  },
};

function seedHappyPath() {
  mocks.requireEventMemberAction.mockResolvedValue({ clerkUserId: 'user1' });
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.projectFindFirst.mockResolvedValue(TEMPLATE_PROJECT);
  mocks.taskFindMany.mockResolvedValue([
    {
      id: 't-drifted',
      title: 'Close CFP',
      status: 'TODO',
      startAt: new Date('2026-12-02T00:00:00.000Z'),
      dueAt: new Date('2026-12-02T00:00:00.000Z'),
      playbookGenerated: true,
    },
    {
      id: 't-done',
      title: 'Final AV order',
      status: 'DONE',
      startAt: new Date('2027-03-02T00:00:00.000Z'),
      dueAt: new Date('2027-03-02T00:00:00.000Z'),
      playbookGenerated: true,
    },
  ]);
  mocks.milestoneFindMany.mockResolvedValue([
    {
      id: 'm-drifted',
      name: 'Program',
      status: 'OPEN',
      dueAt: new Date('2026-12-02T00:00:00.000Z'),
      playbookGenerated: true,
    },
  ]);
}

async function previewHash(): Promise<string> {
  const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
  expect(preview.success).toBe(true);
  expect(preview.data?.proposalHash).toBeTruthy();
  return preview.data!.proposalHash;
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe('applyPlaybookReanchorAction', () => {
  it('fails closed without tasks:manage and writes nothing', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'deadbeef'
    );
    expect(result.success).toBe(false);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
  });

  it('rejects a project not generated from a Playbook template', async () => {
    seedHappyPath();
    mocks.projectFindFirst.mockResolvedValue({
      id: 'proj1',
      name: 'Hand-built project',
      templateId: null,
      playbookAppliedAnchorAt: null,
      template: null,
    });
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'deadbeef'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not generated from a Playbook/);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
  });

  it('refuses apply without a preview hash (no silent recompute)', async () => {
    seedHappyPath();
    const result = await applyPlaybookReanchorAction('ata-2027', 'evt1', 'proj1', '');
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
  });

  it('shifts only the drifted incomplete items, recomputed inside the transaction', async () => {
    seedHappyPath();
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 1, shiftedMilestones: 1 },
    });

    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'evt1',
      'tasks:manage'
    );
    expect(mocks.taskUpdate).toHaveBeenCalledTimes(1);
    const taskCall = mocks.taskUpdate.mock.calls[0][0];
    expect(taskCall.where).toEqual({ id: 't-drifted' });
    expect(taskCall.data.dueAt.toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(taskCall.data.startAt.toISOString()).toBe('2026-12-16T00:00:00.000Z');

    expect(mocks.milestoneUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.milestoneUpdate.mock.calls[0][0].where).toEqual({
      id: 'm-drifted',
    });

    expect(mocks.projectUpdate).toHaveBeenCalledWith({
      where: { id: 'proj1' },
      data: { playbookAppliedAnchorAt: EVENT.startDate },
    });

    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity.mock.calls[0][0]).toMatchObject({
      eventId: 'evt1',
      name: 'project.reanchored',
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/ata-2027/projects/proj1'
    );
  });

  it('still reports success when the post-commit activity write fails', async () => {
    seedHappyPath();
    mocks.recordActivity.mockRejectedValue(new Error('feed down'));
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    // The date writes committed inside the transaction; a failed feed
    // write must not tell the organizer the re-anchor failed (they would
    // retry an operation that already happened).
    expect(result.success).toBe(true);
    expect(mocks.taskUpdate).toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/ata-2027/projects/proj1'
    );
  });

  it('preserves time-of-day on the timestamps apply writes', async () => {
    seedHappyPath();
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-drifted',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T09:15:00.000Z'),
        dueAt: new Date('2026-12-02T17:30:00.000Z'),
        playbookGenerated: true,
      },
    ]);
    mocks.milestoneFindMany.mockResolvedValue([]);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(true);
    const taskCall = mocks.taskUpdate.mock.calls[0][0];
    expect(taskCall.data.startAt.toISOString()).toBe('2026-12-16T09:15:00.000Z');
    expect(taskCall.data.dueAt.toISOString()).toBe('2026-12-16T17:30:00.000Z');
  });

  it('refuses apply when a current date changed since preview even though the target is unchanged', async () => {
    seedHappyPath();
    const hash = await previewHash();
    // Same Close CFP → Dec16 target; current moved Dec2 → Dec3 (same time-of-day).
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-drifted',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-03T00:00:00.000Z'),
        dueAt: new Date('2026-12-03T00:00:00.000Z'),
        playbookGenerated: true,
      },
      {
        id: 't-done',
        title: 'Final AV order',
        status: 'DONE',
        startAt: new Date('2027-03-02T00:00:00.000Z'),
        dueAt: new Date('2027-03-02T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ]);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('refuses apply when the event anchor changed since preview', async () => {
    seedHappyPath();
    const hash = await previewHash();
    mocks.eventFindUnique.mockResolvedValue({
      ...EVENT,
      startDate: new Date('2027-05-01T00:00:00.000Z'),
    });
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('does not shift an untagged same-titled manual row when provenance exists', async () => {
    seedHappyPath();
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-generated',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T00:00:00.000Z'),
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: true,
      },
      {
        id: 't-manual',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-01T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ]);
    mocks.milestoneFindMany.mockResolvedValue([]);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ shiftedTasks: 1, shiftedMilestones: 0 });
    expect(mocks.taskUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.taskUpdate.mock.calls[0][0].where).toEqual({ id: 't-generated' });
  });

  it('backfills a legacy project baseline without treating it as drift or shifting dates', async () => {
    seedHappyPath();
    mocks.projectFindFirst.mockResolvedValue({
      ...TEMPLATE_PROJECT,
      playbookAppliedAnchorAt: null,
    });
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-legacy',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T00:00:00.000Z'),
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: false,
      },
      {
        id: 't-manual',
        title: 'Close CFP (my copy)',
        status: 'TODO',
        startAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-01T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ]);
    mocks.milestoneFindMany.mockResolvedValue([
      {
        id: 'm-legacy',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ]);
    const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(preview.success).toBe(true);
    expect(preview.data?.taskChanges).toEqual([]);
    expect(preview.data?.milestoneChanges).toEqual([]);
    expect(preview.data?.appliedAnchorDay).toBeNull();
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.taskUpdateMany).not.toHaveBeenCalled();

    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      preview.data!.proposalHash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 0, shiftedMilestones: 0 },
    });
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.taskUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['t-legacy'] }, projectId: 'proj1' },
      data: { playbookGenerated: true },
    });
    expect(mocks.milestoneUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['m-legacy'] }, projectId: 'proj1' },
      data: { playbookGenerated: true },
    });
    expect(mocks.projectUpdate).toHaveBeenCalledWith({
      where: { id: 'proj1' },
      data: { playbookAppliedAnchorAt: EVENT.startDate },
    });
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('is a no-op success when nothing has drifted', async () => {
    seedHappyPath();
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-ok',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-16T00:00:00.000Z'),
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ]);
    mocks.milestoneFindMany.mockResolvedValue([
      {
        id: 'm-ok',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ]);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 0, shiftedMilestones: 0 },
    });
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });
});

describe('previewPlaybookReanchorAction', () => {
  it('fails closed without tasks:view', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(result.success).toBe(false);
  });

  it('returns the shift proposal with both start and due before/after and never writes', async () => {
    seedHappyPath();
    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'evt1',
      'tasks:view'
    );
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      eventStartDate: '2027-04-15',
      appliedAnchorDay: '2027-04-01',
      keptDoneCount: 1,
      taskChanges: [
        {
          id: 't-drifted',
          title: 'Close CFP',
          currentStartDay: '2026-12-02',
          newStartDay: '2026-12-16',
          currentDueDay: '2026-12-02',
          newDueDay: '2026-12-16',
        },
      ],
      milestoneChanges: [
        { id: 'm-drifted', name: 'Program', newDueDay: '2026-12-16' },
      ],
    });
    expect(result.data?.proposalHash).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
  });
});
