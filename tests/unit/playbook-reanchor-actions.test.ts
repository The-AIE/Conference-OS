/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #973 re-anchoring server actions: authz fails closed, apply recomputes
 * the proposal INSIDE its serializable transaction (never trusting the
 * client or a pre-transaction read), refuses a write set that no longer
 * fingerprint-matches what the organizer reviewed, DONE work is never
 * moved, and a drift-free project applies as a no-op.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventMemberAction: vi.fn(),
  eventFindUnique: vi.fn(),
  projectFindFirst: vi.fn(),
  taskFindMany: vi.fn(),
  milestoneFindMany: vi.fn(),
  taskUpdate: vi.fn(),
  milestoneUpdate: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
}));

// Apply recomputes the proposal INSIDE the transaction, so the tx client
// carries the same read mocks as the root client.
const mockTx = {
  event: { findUnique: mocks.eventFindUnique },
  project: { findFirst: mocks.projectFindFirst },
  projectTask: { findMany: mocks.taskFindMany, update: mocks.taskUpdate },
  projectMilestone: {
    findMany: mocks.milestoneFindMany,
    update: mocks.milestoneUpdate,
  },
};

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    project: { findFirst: mocks.projectFindFirst },
    projectTask: { findMany: mocks.taskFindMany },
    projectMilestone: { findMany: mocks.milestoneFindMany },
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: (fn: (tx: unknown) => unknown) => fn(mockTx),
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
    },
    {
      id: 't-done',
      title: 'Final AV order',
      status: 'DONE',
      startAt: new Date('2027-03-02T00:00:00.000Z'),
      dueAt: new Date('2027-03-02T00:00:00.000Z'),
    },
  ]);
  mocks.milestoneFindMany.mockResolvedValue([
    {
      id: 'm-drifted',
      name: 'Program',
      status: 'OPEN',
      dueAt: new Date('2026-12-02T00:00:00.000Z'),
    },
  ]);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

async function reviewedFingerprint(): Promise<string> {
  const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
  if (!preview.success || !preview.data) {
    throw new Error('preview failed in test setup');
  }
  return preview.data.fingerprint;
}

describe('applyPlaybookReanchorAction', () => {
  it('fails closed without tasks:manage and writes nothing', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'v1-anything'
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
      template: null,
    });
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'v1-anything'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not generated from a Playbook/);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
  });

  it('refuses a fingerprint that no longer matches the recomputed write set, writing nothing', async () => {
    seedHappyPath();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'v1-0000000000000000'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/schedule changed since you reviewed/);
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('shifts only the drifted incomplete items, recomputed server-side', async () => {
    seedHappyPath();
    const fingerprint = await reviewedFingerprint();
    mocks.requireEventMemberAction.mockClear();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      fingerprint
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

    expect(mocks.milestoneUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.milestoneUpdate.mock.calls[0][0].where).toEqual({
      id: 'm-drifted',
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

  it('is a no-op success when nothing has drifted', async () => {
    seedHappyPath();
    mocks.taskFindMany.mockResolvedValue([
      {
        id: 't-ok',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-16T00:00:00.000Z'),
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
      },
    ]);
    mocks.milestoneFindMany.mockResolvedValue([
      {
        id: 'm-ok',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
      },
    ]);
    const fingerprint = await reviewedFingerprint();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      fingerprint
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

  it('returns the shift proposal with kept counts and never writes', async () => {
    seedHappyPath();
    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'evt1',
      'tasks:view'
    );
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      eventStartDate: '2027-04-15',
      keptDoneCount: 1,
      taskChanges: [
        {
          id: 't-drifted',
          title: 'Close CFP',
          currentDueDay: '2026-12-02',
          newDueDay: '2026-12-16',
        },
      ],
      milestoneChanges: [
        { id: 'm-drifted', name: 'Program', newDueDay: '2026-12-16' },
      ],
    });
    expect(mocks.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.milestoneUpdate).not.toHaveBeenCalled();
  });
});
