/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1779 reminder-claim watchdog: a read-only discovery scan that retries
 * notify() for lastRemindedAt stamps stuck inside REMINDER_RECLAIM_TTL_MS
 * after Inngest retries are exhausted. Does not claim, release, or restamp.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/project-task-notifications', () => ({
  notifyProjectTaskCollaborator: vi.fn(async () => ({ sent: false })),
}));

import { REMINDER_RECLAIM_TTL_MS } from '@/lib/project-collab-core';
import {
  projectTaskReminderWatchdogCron,
  runProjectTaskReminderWatchdogScan,
  type ReminderScanDb,
  type ReminderScanTask,
} from '@/inngest/project-task-reminders';

function makeTask(overrides: Partial<ReminderScanTask> & { id: string }): ReminderScanTask {
  return {
    title: `Task ${overrides.id}`,
    dueAt: new Date('2026-08-03T10:00:00Z'), // t1 when classified at 2026-08-02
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

/**
 * Fake whose findMany actually applies the watchdog `where`, including the
 * lastRemindedAt stamp window. A missing/broken lastRemindedAt bound yields
 * no rows — so AC1 cannot pass by coincidence the way a pre-baked page would.
 */
function makeWatchdogFilteringDb(allTasks: ReminderScanTask[]) {
  const findManyCalls: FindManyArgs[] = [];
  const updateManyCalls: Array<{ where: unknown; data: unknown }> = [];
  const db: ReminderScanDb = {
    projectTask: {
      findMany: vi.fn(async (args: FindManyArgs) => {
        findManyCalls.push(args);
        const w = args.where as {
          completedAt: null;
          lastRemindedAt?: { gte?: Date; lt?: Date };
          assigneeClerkId: { not: null };
          status: { not: string };
          project: { status: { not: string } };
          event: { status: { notIn: string[] } };
        };
        return allTasks.filter((t) => {
          if (t.completedAt !== null) return false;
          if (!t.assigneeClerkId) return false;
          if (t.status === w.status.not) return false;
          if (t.project.status === w.project.status.not) return false;
          if (w.event.status.notIn.includes(t.event.status)) return false;
          if (!t.lastRemindedAt) return false;
          if (!w.lastRemindedAt?.gte || !w.lastRemindedAt?.lt) return false;
          const ts = t.lastRemindedAt.getTime();
          if (ts < w.lastRemindedAt.gte.getTime()) return false;
          if (ts >= w.lastRemindedAt.lt.getTime()) return false;
          return true;
        });
      }),
      updateMany: vi.fn(async (args: { where: unknown; data: unknown }) => {
        updateManyCalls.push(args);
        return { count: 1 };
      }),
    },
  };
  return { db, findManyCalls, updateManyCalls };
}

const notifySent = vi.fn(async () => ({ sent: true }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('project-task reminder watchdog (#1779)', () => {
  it('recovers a stuck claim inside the TTL window with the original idempotencyKey (AC1)', async () => {
    // Stamp T is late on Aug 2; watchdog now crosses midnight. Classifying
    // with the watchdog's own `now` would yield null (same-day due), so this
    // only sends if kind/key are reconstructed from lastRemindedAt.
    const claimedAt = new Date('2026-08-02T23:50:00.000Z');
    const watchdogNow = new Date(claimedAt.getTime() + REMINDER_RECLAIM_TTL_MS - 1);
    const taskId = 'task_stuck_t1';
    const stuck = makeTask({
      id: taskId,
      lastRemindedAt: claimedAt,
    });
    const { db } = makeWatchdogFilteringDb([stuck]);

    const result = await runProjectTaskReminderWatchdogScan(watchdogNow, {
      db,
      notify: notifySent,
    });

    expect(notifySent).toHaveBeenCalledTimes(1);
    expect(notifySent).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `project-task-reminder-t1-${taskId}-2026-08-02`,
      })
    );
    expect(result.sent).toBe(1);
    expect(result.scanned).toBe(1);
  });

  it('leaves stamps outside the window untouched, including ones the daily gate would reclaim (AC2)', async () => {
    const watchdogNow = new Date('2026-08-02T13:00:00.000Z');
    const justOutside = new Date(watchdogNow.getTime() - REMINDER_RECLAIM_TTL_MS - 1);
    const twentyFiveHoursAgo = new Date(watchdogNow.getTime() - 25 * 60 * 60 * 1000);
    const { db, findManyCalls } = makeWatchdogFilteringDb([
      makeTask({ id: 'task_just_outside', lastRemindedAt: justOutside }),
      makeTask({ id: 'task_25h', lastRemindedAt: twentyFiveHoursAgo }),
    ]);

    const result = await runProjectTaskReminderWatchdogScan(watchdogNow, {
      db,
      notify: notifySent,
    });

    expect(findManyCalls).toHaveLength(1);
    const firstFind = findManyCalls[0];
    if (!firstFind) throw new Error('expected findMany to be invoked');
    const bound = (firstFind.where as { lastRemindedAt: { gte: Date; lt: Date } })
      .lastRemindedAt;
    expect(bound.gte.getTime()).toBe(watchdogNow.getTime() - REMINDER_RECLAIM_TTL_MS);
    expect(bound.lt.getTime()).toBe(watchdogNow.getTime());
    expect(justOutside.getTime()).toBeLessThan(bound.gte.getTime());
    expect(twentyFiveHoursAgo.getTime()).toBeLessThan(bound.gte.getTime());
    expect(justOutside.getTime()).toBeLessThan(bound.lt.getTime());
    expect(twentyFiveHoursAgo.getTime()).toBeLessThan(bound.lt.getTime());
    expect(notifySent).not.toHaveBeenCalled();
    expect(result.scanned).toBe(0);
    expect(result.sent).toBe(0);
  });

  it('does not treat a never-reminded task as a watchdog candidate (AC3)', async () => {
    const claimedAt = new Date('2026-08-02T23:50:00.000Z');
    const watchdogNow = new Date(claimedAt.getTime() + REMINDER_RECLAIM_TTL_MS - 1);
    const neverReminded = makeTask({ id: 'task_never_reminded', lastRemindedAt: null });
    const stuck = makeTask({ id: 'task_stuck_only', lastRemindedAt: claimedAt });
    const { db } = makeWatchdogFilteringDb([neverReminded, stuck]);

    const result = await runProjectTaskReminderWatchdogScan(watchdogNow, {
      db,
      notify: notifySent,
    });

    expect(notifySent).toHaveBeenCalledTimes(1);
    expect(notifySent).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task_stuck_only' })
    );
    expect(notifySent).not.toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task_never_reminded' })
    );
    expect(result.scanned).toBe(1);
    expect(result.sent).toBe(1);
  });

  it('never mutates lastRemindedAt — updateMany is not invoked (AC4)', async () => {
    const claimedAt = new Date('2026-08-02T23:50:00.000Z');
    const watchdogNow = new Date(claimedAt.getTime() + REMINDER_RECLAIM_TTL_MS - 1);
    const stuck = makeTask({ id: 'task_no_stamp', lastRemindedAt: claimedAt });
    const { db, updateManyCalls } = makeWatchdogFilteringDb([stuck]);

    const result = await runProjectTaskReminderWatchdogScan(watchdogNow, {
      db,
      notify: notifySent,
    });

    expect(result.sent).toBe(1);
    expect(updateManyCalls).toHaveLength(0);
    expect(db.projectTask.updateMany).not.toHaveBeenCalled();
  });

  it('registers the watchdog cron at */15 and in the functions array (AC5)', () => {
    expect(projectTaskReminderWatchdogCron.opts.id).toBe('project-task-reminder-watchdog');
    const triggers = projectTaskReminderWatchdogCron.opts.triggers;
    const cron = Array.isArray(triggers)
      ? (triggers[0] as { cron?: string } | undefined)?.cron
      : (triggers as { cron?: string } | undefined)?.cron;
    expect(cron).toBe('*/15 * * * *');

    const source = readFileSync(join(process.cwd(), 'src/inngest/functions.ts'), 'utf8');
    expect(source).toMatch(
      /import\s*\{[\s\S]*projectTaskReminderWatchdogCron[\s\S]*\}\s*from\s*["']\.\/project-task-reminders["']/
    );
    expect(source).toMatch(
      /export const functions = \[[\s\S]*projectTaskReminderWatchdogCron[\s\S]*\]/
    );
  });
});
