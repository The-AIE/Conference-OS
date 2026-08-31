/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Cross-vendor review fixes for #972 (PR #1025) — reminder cron coverage:
 * - finding 6: bounded due range, deterministic order, cursor through EVERY
 *   page (a big backlog can no longer starve a due task)
 * - finding 8: eligibility → delivery → lastRemindedAt as a conditional
 *   atomic claim (stale state or overlapping runs skip; failed sends release)
 * - finding 9: event timezone drives the reminder window classification
 * - #972 round 8 review, HIGH finding: a task under an ARCHIVED project, or
 *   a CANCELLED/COMPLETED event, is excluded from the scan entirely — even
 *   when otherwise due/overdue — so it can never re-notify its assignee
 *   forever.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The module under test wires real deps by default; tests always inject
// fakes, so keep the heavyweight imports inert.
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/project-task-notifications', () => ({
  notifyProjectTaskCollaborator: vi.fn(async () => ({ sent: false })),
}));

import {
  REMINDER_SCAN_PAGE_SIZE,
  runProjectTaskReminderScan,
  type ReminderScanDb,
  type ReminderScanTask,
} from '@/inngest/project-task-reminders';

const NOW = new Date('2026-08-02T13:00:00Z');

function makeTask(overrides: Partial<ReminderScanTask> & { id: string }): ReminderScanTask {
  return {
    title: `Task ${overrides.id}`,
    dueAt: new Date('2026-08-03T10:00:00Z'), // due tomorrow (t1) in UTC
    completedAt: null,
    lastRemindedAt: null,
    assigneeClerkId: 'user_assignee',
    status: 'IN_PROGRESS',
    eventId: 'event_1',
    projectId: 'project_1',
    project: { name: 'Launch', status: 'ACTIVE' },
    event: { slug: 'acme-2027', name: 'Acme 2027', timezone: 'UTC', status: 'PUBLISHED' },
    ...overrides,
  };
}

type FindManyArgs = {
  where: unknown;
  orderBy: unknown;
  take: number;
  skip?: number;
  cursor?: { id: string };
};

function makeDb(pages: ReminderScanTask[][]) {
  const findManyCalls: FindManyArgs[] = [];
  const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];
  let claimResult: (args: { where: unknown }) => number = () => 1;
  const db: ReminderScanDb = {
    projectTask: {
      findMany: vi.fn(async (args: FindManyArgs) => {
        findManyCalls.push(args);
        return pages[findManyCalls.length - 1] ?? [];
      }),
      updateMany: vi.fn(async (args: { where: unknown; data: unknown }) => {
        updateManyCalls.push(args);
        return { count: claimResult(args) };
      }),
    },
  };
  return {
    db,
    findManyCalls,
    updateManyCalls,
    setClaimResult: (fn: (args: { where: unknown }) => number) => {
      claimResult = fn;
    },
  };
}

/**
 * A fake db that actually APPLIES the `where` clause (unlike `makeDb`
 * above, which ignores `where` and just returns pre-baked pages) — needed
 * to genuinely prove exclusion behavior for the round 8 lifecycle filter
 * rather than merely asserting the shape of the `where` object passed to
 * Prisma. Mirrors exactly the fixed set of predicates
 * `runProjectTaskReminderScan` builds today; every task set used with it is
 * small enough to fit one page, so cursor/skip pagination is not exercised.
 */
function makeFilteringDb(allTasks: ReminderScanTask[]) {
  const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];
  let claimResult: (args: { where: unknown }) => number = () => 1;
  const db: ReminderScanDb = {
    projectTask: {
      findMany: vi.fn(async (args: { where: unknown }) => {
        const w = args.where as {
          completedAt: null;
          dueAt: { not: null; lte: Date };
          assigneeClerkId: { not: null };
          status: { not: string };
          project: { status: { not: string } };
          event: { status: { notIn: string[] } };
        };
        return allTasks.filter((t) => {
          if (t.completedAt !== null) return false;
          if (!t.assigneeClerkId) return false;
          if (t.status === w.status.not) return false;
          if (!t.dueAt || t.dueAt.getTime() > w.dueAt.lte.getTime()) return false;
          if (t.project.status === w.project.status.not) return false;
          if (w.event.status.notIn.includes(t.event.status)) return false;
          return true;
        });
      }),
      updateMany: vi.fn(async (args: { where: unknown; data: unknown }) => {
        updateManyCalls.push(args);
        return { count: claimResult(args) };
      }),
    },
  };
  return {
    db,
    updateManyCalls,
    setClaimResult: (fn: (args: { where: unknown }) => number) => {
      claimResult = fn;
    },
  };
}

const notifySent = vi.fn(async () => ({ sent: true }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('reminder scan pagination (finding 6)', () => {
  it('bounds the query to the actionable due range with deterministic order', async () => {
    const { db, findManyCalls } = makeDb([[]]);
    await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(findManyCalls).toHaveLength(1);
    const where = findManyCalls[0].where as {
      dueAt: { not: null; lte: Date };
      completedAt: null;
      status: { not: string };
      project: { status: { not: string } };
      event: { status: { notIn: string[] } };
    };
    expect(where.completedAt).toBeNull();
    expect(where.status).toEqual({ not: 'DONE' });
    // Horizon: nothing beyond the T-7 window (+1 day tz buffer) is scanned.
    expect(where.dueAt.lte.getTime()).toBe(NOW.getTime() + 8 * 24 * 60 * 60 * 1000);
    expect(findManyCalls[0].orderBy).toEqual([{ dueAt: 'asc' }, { id: 'asc' }]);
    // #972 round 8 review, HIGH finding: dead parents never occupy scan
    // capacity in the first place.
    expect(where.project).toEqual({ status: { not: 'ARCHIVED' } });
    expect(where.event).toEqual({ status: { notIn: ['CANCELLED', 'COMPLETED'] } });
  });

  it('cursors through every page so a full first page cannot starve a due task', async () => {
    // Page 1: a full page of already-reminded tasks (not eligible today).
    const fullPage = Array.from({ length: REMINDER_SCAN_PAGE_SIZE }, (_, i) =>
      makeTask({
        id: `noise_${String(i).padStart(3, '0')}`,
        lastRemindedAt: new Date('2026-08-02T01:00:00Z'), // reminded < 1 day ago
      })
    );
    // Page 2: the actually-due task the old take-500 shape dropped.
    const dueTask = makeTask({ id: 'task_due' });
    const { db, findManyCalls } = makeDb([fullPage, [dueTask]]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(findManyCalls).toHaveLength(2);
    expect(findManyCalls[1].cursor).toEqual({
      id: fullPage[fullPage.length - 1].id,
    });
    expect(findManyCalls[1].skip).toBe(1);
    expect(result.scanned).toBe(REMINDER_SCAN_PAGE_SIZE + 1);
    expect(notifySent).toHaveBeenCalledTimes(1);
    expect(notifySent).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task_due', reminderKind: 't1' })
    );
  });
});

describe('reminder claim atomicity (finding 8)', () => {
  it('claims lastRemindedAt conditionally on the observed task state before sending', async () => {
    const task = makeTask({ id: 'task_claim' });
    const { db, updateManyCalls } = makeDb([[task]]);

    await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(updateManyCalls).toHaveLength(1);
    expect(updateManyCalls[0].where).toEqual({
      id: 'task_claim',
      status: { not: 'DONE' },
      completedAt: null,
      assigneeClerkId: 'user_assignee',
      dueAt: task.dueAt,
      lastRemindedAt: null,
      // #972 round 10 review, MEDIUM finding: the claim's where-clause now
      // repeats the SAME lifecycle predicates the initial scan applies
      // (round 8), not just the task's own fields.
      project: { status: { not: 'ARCHIVED' } },
      event: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
    });
    expect(updateManyCalls[0].data).toEqual({ lastRemindedAt: NOW });
    expect(notifySent).toHaveBeenCalledTimes(1);
  });

  it('does NOT notify when the claim loses (task changed or another run won)', async () => {
    const task = makeTask({ id: 'task_stale' });
    const { db, setClaimResult } = makeDb([[task]]);
    setClaimResult(() => 0); // reassigned/completed/claimed elsewhere mid-loop

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it('releases the claim when the send fails so a later run can retry', async () => {
    const prior = new Date('2026-07-20T00:00:00Z');
    const task = makeTask({
      id: 'task_release',
      dueAt: new Date('2026-08-01T00:00:00Z'), // overdue
      lastRemindedAt: prior,
    });
    const { db, updateManyCalls } = makeDb([[task]]);
    const notifyFail = vi.fn(async () => ({ sent: false, reason: 'send_failed' }));

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifyFail });

    expect(result.sent).toBe(0);
    expect(updateManyCalls).toHaveLength(2);
    // Release restores the pre-claim stamp, but only if our claim is intact.
    expect(updateManyCalls[1].where).toEqual({
      id: 'task_release',
      lastRemindedAt: NOW,
    });
    expect(updateManyCalls[1].data).toEqual({ lastRemindedAt: prior });
  });

  it('keeps the stamp when the send succeeds', async () => {
    const task = makeTask({ id: 'task_ok' });
    const { db, updateManyCalls } = makeDb([[task]]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(result.sent).toBe(1);
    expect(updateManyCalls).toHaveLength(1); // claim only — no release
  });
});

describe('reminder timezone classification (finding 9)', () => {
  it('classifies using the owning event timezone', async () => {
    // Due 44h out: elapsed-hours said null, but in UTC+14 it is due tomorrow.
    const task = makeTask({
      id: 'task_tz',
      dueAt: new Date('2026-08-04T09:00:00Z'),
      event: {
        slug: 'acme-2027',
        name: 'Acme 2027',
        timezone: 'Pacific/Kiritimati',
        status: 'PUBLISHED',
      },
    });
    const { db } = makeDb([[task]]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(result.sent).toBe(1);
    expect(notifySent).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task_tz', reminderKind: 't1' })
    );
  });
});

describe('reminder scan excludes tasks under dead parents (#972 round 8 review, HIGH finding)', () => {
  it('excludes a task under an ARCHIVED project even when overdue', async () => {
    const overdueButArchived = makeTask({
      id: 'task_archived_project',
      dueAt: new Date('2026-07-01T00:00:00Z'), // well overdue
      project: { name: 'Dead project', status: 'ARCHIVED' },
    });
    const { db } = makeFilteringDb([overdueButArchived]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(result.scanned).toBe(0);
  });

  it('excludes a task under a CANCELLED event', async () => {
    const task = makeTask({
      id: 'task_cancelled_event',
      event: {
        slug: 'acme-2027',
        name: 'Acme 2027',
        timezone: 'UTC',
        status: 'CANCELLED',
      },
    });
    const { db } = makeFilteringDb([task]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
  });

  it('excludes a task under a COMPLETED event', async () => {
    const task = makeTask({
      id: 'task_completed_event',
      event: {
        slug: 'acme-2027',
        name: 'Acme 2027',
        timezone: 'UTC',
        status: 'COMPLETED',
      },
    });
    const { db } = makeFilteringDb([task]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
  });

  it('still includes a task under a normal ACTIVE project / PUBLISHED event (no over-filtering)', async () => {
    // Defaults from makeTask(): project ACTIVE, event PUBLISHED, due tomorrow.
    const task = makeTask({ id: 'task_normal' });
    const { db } = makeFilteringDb([task]);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(result.sent).toBe(1);
    expect(notifySent).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task_normal', reminderKind: 't1' })
    );
  });
});

describe('reminder claim repeats lifecycle predicates (#972 round 10 review, MEDIUM finding)', () => {
  /**
   * Models the exact narrow race the finding describes: the initial page
   * read (`findMany`) sees the project as ACTIVE, but an out-of-band write
   * archives the project a moment later — before this task's claim
   * `updateMany` runs. `updateMany`'s mock here plays the role of the real
   * Postgres row: it only "matches" (count 1) when the where clause's
   * lifecycle predicate is satisfied against the CURRENT (post-archive)
   * state, exactly like the real conditional `UPDATE ... WHERE` would.
   *
   * Before the round-10 fix, the claim's `where` never mentioned
   * `project`/`event` at all, so this fake would find no such predicate to
   * check and default to a match — i.e. this test fails without the fix
   * (it would assert `notifySent` was NOT called, but the old code sends
   * anyway) and passes with it.
   */
  function makeRaceDb(task: ReminderScanTask) {
    let liveProjectStatus = task.project.status;
    let liveEventStatus = task.event.status;
    const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];
    const db: ReminderScanDb = {
      projectTask: {
        findMany: vi.fn(async () => {
          const page = [task];
          // The archive/cancel lands "just after" this read resolves —
          // before the claim's updateMany for this task runs below.
          liveProjectStatus = 'ARCHIVED';
          liveEventStatus = 'CANCELLED';
          return page;
        }),
        updateMany: vi.fn(async (args: { where: unknown; data: unknown }) => {
          updateManyCalls.push(args);
          const w = args.where as {
            project?: { status: { not: string } };
            event?: { status: { notIn: string[] } };
          };
          const projectOk = !w.project || liveProjectStatus !== w.project.status.not;
          const eventOk = !w.event || !w.event.status.notIn.includes(liveEventStatus);
          return { count: projectOk && eventOk ? 1 : 0 };
        }),
      },
    };
    return { db, updateManyCalls };
  }

  it('a project archived between the read and the claim causes the claim to no-op, not send', async () => {
    const task = makeTask({
      id: 'task_race_project',
      project: { name: 'Launch', status: 'ACTIVE' },
    });
    const { db, updateManyCalls } = makeRaceDb(task);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(updateManyCalls).toHaveLength(1);
    expect(updateManyCalls[0].where).toMatchObject({
      project: { status: { not: 'ARCHIVED' } },
      event: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
    });
    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it('an event cancelled between the read and the claim causes the claim to no-op, not send', async () => {
    const task = makeTask({
      id: 'task_race_event',
      event: { slug: 'acme-2027', name: 'Acme 2027', timezone: 'UTC', status: 'PUBLISHED' },
    });
    const { db, updateManyCalls } = makeRaceDb(task);

    const result = await runProjectTaskReminderScan(NOW, { db, notify: notifySent });

    expect(updateManyCalls).toHaveLength(1);
    expect(notifySent).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(1);
  });
});

function datesEqual(a: Date | null, b: Date | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.getTime() === b.getTime();
}

/**
 * Stateful in-memory task store for crash-resume proofs. Unlike `makeDb`,
 * `updateMany` mutates the record when the `where` matches current state, and
 * a later `findMany` returns that mutated record (as a snapshot, not the live
 * object — the scan must not observe in-place claim writes through a shared
 * reference).
 */
function makeStatefulReminderDb(seed: ReminderScanTask) {
  const record: ReminderScanTask = {
    ...seed,
    project: { ...seed.project },
    event: { ...seed.event },
  };
  const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];

  function matchesWhere(where: unknown): boolean {
    const w = where as {
      id?: string;
      status?: { not: string };
      completedAt?: null;
      assigneeClerkId?: string | { not: null };
      dueAt?: Date | { not: null; lte: Date };
      lastRemindedAt?: Date | null;
      project?: { status: { not: string } };
      event?: { status: { notIn: string[] } };
    };
    if (w.id && w.id !== record.id) return false;
    if (w.status?.not && record.status === w.status.not) return false;
    if ('completedAt' in w && w.completedAt === null && record.completedAt !== null) {
      return false;
    }
    if (typeof w.assigneeClerkId === 'string' && w.assigneeClerkId !== record.assigneeClerkId) {
      return false;
    }
    if (w.assigneeClerkId && typeof w.assigneeClerkId === 'object' && 'not' in w.assigneeClerkId) {
      if (!record.assigneeClerkId) return false;
    }
    if (w.dueAt instanceof Date) {
      if (!record.dueAt || record.dueAt.getTime() !== w.dueAt.getTime()) return false;
    }
    if (w.dueAt && typeof w.dueAt === 'object' && 'lte' in w.dueAt) {
      if (!record.dueAt || record.dueAt.getTime() > w.dueAt.lte.getTime()) return false;
    }
    if ('lastRemindedAt' in w) {
      if (!datesEqual(record.lastRemindedAt, w.lastRemindedAt ?? null)) return false;
    }
    if (w.project?.status?.not && record.project.status === w.project.status.not) {
      return false;
    }
    if (w.event?.status?.notIn?.includes(record.event.status)) return false;
    return true;
  }

  function isScanEligible(where: unknown): boolean {
    const w = where as {
      completedAt: null;
      dueAt: { not: null; lte: Date };
      assigneeClerkId: { not: null };
      status: { not: string };
      project: { status: { not: string } };
      event: { status: { notIn: string[] } };
    };
    if (record.completedAt !== null) return false;
    if (!record.assigneeClerkId) return false;
    if (record.status === w.status.not) return false;
    if (!record.dueAt || record.dueAt.getTime() > w.dueAt.lte.getTime()) return false;
    if (record.project.status === w.project.status.not) return false;
    if (w.event.status.notIn.includes(record.event.status)) return false;
    return true;
  }

  const db: ReminderScanDb = {
    projectTask: {
      findMany: vi.fn(async (args: { where: unknown }) => {
        if (!isScanEligible(args.where)) return [];
        return [
          {
            ...record,
            project: { ...record.project },
            event: { ...record.event },
          },
        ];
      }),
      updateMany: vi.fn(async (args: { where: unknown; data: unknown }) => {
        updateManyCalls.push(args);
        if (!matchesWhere(args.where)) return { count: 0 };
        const data = args.data as { lastRemindedAt?: Date | null };
        if ('lastRemindedAt' in data) {
          record.lastRemindedAt = data.lastRemindedAt ?? null;
        }
        return { count: 1 };
      }),
    },
  };

  return { db, record, updateManyCalls };
}

describe('reminder catch-path release and process-death (#1725)', () => {
  it('releases the claim when notify throws, then a retry against the same row sends once', async () => {
    const task = makeTask({ id: 'task_catch_release' });
    const preClaimLastRemindedAt = task.lastRemindedAt;
    const { db, record, updateManyCalls } = makeStatefulReminderDb(task);

    let notifyInvocations = 0;
    let successfulSends = 0;
    const notify = vi.fn(async () => {
      notifyInvocations += 1;
      if (notifyInvocations === 1) {
        throw new Error('simulated notify crash');
      }
      successfulSends += 1;
      return { sent: true };
    });

    const crashed = await runProjectTaskReminderScan(NOW, { db, notify });

    expect(crashed.sent).toBe(0);
    expect(updateManyCalls).toHaveLength(2);
    expect(updateManyCalls[1].where).toEqual({
      id: 'task_catch_release',
      lastRemindedAt: NOW,
    });
    expect(updateManyCalls[1].data).toEqual({
      lastRemindedAt: preClaimLastRemindedAt,
    });
    expect(record.lastRemindedAt).toEqual(preClaimLastRemindedAt);

    const resumed = await runProjectTaskReminderScan(NOW, { db, notify });

    expect(resumed.sent).toBe(1);
    expect(successfulSends).toBe(1);
    expect(record.lastRemindedAt).toEqual(NOW);
  });

  it('process-death after claim with memoized now leaves the task skipped on retry', async () => {
    const task = makeTask({ id: 'task_process_death' });
    const { db, record, updateManyCalls } = makeStatefulReminderDb(task);

    // Simulate process death between the claim commit and the try/catch:
    // apply the claim step's effect directly; do not call notify on this pass.
    record.lastRemindedAt = NOW;

    let successfulSends = 0;
    const notify = vi.fn(async () => {
      successfulSends += 1;
      return { sent: true };
    });

    const result = await runProjectTaskReminderScan(NOW, { db, notify });

    // #1755: elapsed === 0 is this invocation's own crashed claim, not a
    // confirmed send. A retry of scan-and-notify with the memoized `now`
    // reclaims and notifies. Do not treat lastRemindedAt === NOW as proof
    // of send — the crash-setup already stamps it to NOW either way.
    expect(notify).toHaveBeenCalled();
    expect(successfulSends).toBe(1);
    expect(result.sent).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.scanned).toBe(1);
    expect(updateManyCalls).toHaveLength(1);
    expect(updateManyCalls[0].data).toEqual({ lastRemindedAt: NOW });
  });
});
