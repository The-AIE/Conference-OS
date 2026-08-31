/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub due-date reminders (#972).
 * T-7 / T-1 / overdue nudge for incomplete tasks with an assignee.
 *
 * Cross-vendor review hardening:
 * - Finding 6: the scan is bounded to the actionable due range, ordered
 *   deterministically, and cursors through EVERY page — a backlog of distant
 *   or already-reminded tasks can no longer starve a due task out of a
 *   truncated batch.
 * - Finding 8: eligibility → delivery → lastRemindedAt is a conditional
 *   claim: `updateMany` stamps lastRemindedAt only while status/assignee/
 *   dueAt/prior-reminder state still match what eligibility saw, so
 *   overlapping runs or mid-loop task edits cannot double-send or notify a
 *   stale assignee. A failed send releases the claim (only if untouched).
 * - Finding 9: T-7/T-1 are calendar days in the owning Event's timezone.
 * - #972 round 8 review, HIGH finding: the scan excludes tasks whose parent
 *   Project is ARCHIVED (`ProjectStatus`) or whose parent Event is CANCELLED
 *   or COMPLETED (`EventStatus`). Without this, a task under a dead project
 *   or a finished/cancelled event stayed in the actionable window forever
 *   and could re-email its assignee every ~2 days (the overdue re-notify
 *   cadence) indefinitely, with no way for anyone to make it stop short of
 *   deleting the task itself.
 */

import { createLogger } from "@/lib/logger";
import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import {
  classifyProjectTaskReminder,
  maySendProjectReminder,
  REMINDER_RECLAIM_TTL_MS,
} from '@/lib/project-collab-core';
import { notifyProjectTaskCollaborator } from '@/lib/project-task-notifications';

const log = createLogger("inngest-project-task-reminders");

const PROJECT_TASK_REMINDER_CRON_ID = 'project-task-due-reminders';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Page size for the cursor scan. */
export const REMINDER_SCAN_PAGE_SIZE = 200;
/**
 * Upper bound of the actionable due range: the farthest window is T-7
 * calendar days; one extra day absorbs timezone offsets (UTC+14 max).
 */
const REMINDER_SCAN_HORIZON_MS = 8 * DAY_MS;

export type ReminderScanTask = {
  id: string;
  title: string;
  dueAt: Date | null;
  completedAt: Date | null;
  lastRemindedAt: Date | null;
  assigneeClerkId: string | null;
  status: string;
  eventId: string;
  projectId: string;
  project: { name: string; status: string };
  event: { slug: string; name: string; timezone: string | null; status: string };
};

/** Minimal Prisma surface so unit tests can inject fakes. */
export type ReminderScanDb = {
  projectTask: {
    findMany(args: {
      where: unknown;
      select: unknown;
      orderBy: unknown;
      take: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<ReminderScanTask[]>;
    updateMany(args: {
      where: unknown;
      data: unknown;
    }): Promise<{ count: number }>;
  };
};

export type ReminderNotifier = (input: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  actorClerkId: null;
  recipientClerkId: string;
  kind: 'due_reminder';
  reminderKind: 't7' | 't1' | 'overdue';
  dueAt: string | null;
  idempotencyKey: string;
}) => Promise<{ sent: boolean; reason?: string }>;

const TASK_SELECT = {
  id: true,
  title: true,
  dueAt: true,
  completedAt: true,
  lastRemindedAt: true,
  assigneeClerkId: true,
  status: true,
  eventId: true,
  projectId: true,
  project: { select: { name: true, status: true } },
  event: { select: { slug: true, name: true, timezone: true, status: true } },
} as const;

/**
 * Scan every actionable task page-by-page and dispatch due reminders with an
 * atomic per-task claim. Exported (with injectable deps) for unit tests.
 */
export async function runProjectTaskReminderScan(
  now: Date,
  deps: { db: ReminderScanDb; notify: ReminderNotifier } = {
    db: prisma as unknown as ReminderScanDb,
    notify: notifyProjectTaskCollaborator as ReminderNotifier,
  }
): Promise<{ scanned: number; sent: number; skipped: number }> {
  const horizon = new Date(now.getTime() + REMINDER_SCAN_HORIZON_MS);
  const where = {
    completedAt: null,
    // Actionable due range only (finding 6): anything due beyond the T-7
    // horizon can never classify, so it must not occupy scan capacity.
    dueAt: { not: null, lte: horizon },
    assigneeClerkId: { not: null },
    status: { not: 'DONE' },
    // #972 round 8 review, HIGH finding: a task under a dead parent must
    // never occupy scan capacity or re-notify its assignee, regardless of
    // its own due/overdue state. `ProjectStatus.ARCHIVED` and
    // `EventStatus.CANCELLED` / `EventStatus.COMPLETED` are the actual
    // Prisma enum members (prisma/schema.prisma) — an event that hasn't
    // happened yet (DRAFT/COMING_SOON/PUBLISHED) still gets reminders.
    project: { status: { not: 'ARCHIVED' } },
    event: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
  };

  let scanned = 0;
  let sent = 0;
  let skipped = 0;
  let cursor: string | null = null;

  for (;;) {
    const page: ReminderScanTask[] = await deps.db.projectTask.findMany({
      where,
      select: TASK_SELECT,
      // Deterministic order (finding 6): earliest due first, id tiebreak.
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      take: REMINDER_SCAN_PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    scanned += page.length;

    for (const task of page) {
      const kind = classifyProjectTaskReminder(
        task.dueAt,
        task.completedAt,
        now,
        task.event.timezone ?? undefined
      );
      if (!kind) {
        skipped += 1;
        continue;
      }
      if (!maySendProjectReminder(kind, task.lastRemindedAt, now)) {
        skipped += 1;
        continue;
      }
      if (!task.assigneeClerkId) {
        skipped += 1;
        continue;
      }

      // Atomic claim (finding 8): stamp lastRemindedAt only while the task
      // still matches the state eligibility was computed from. A concurrent
      // run, completion, reassignment, or due-date change makes count 0.
      //
      // #972 round 10 review, MEDIUM finding: the round-8 fix excluded
      // ARCHIVED projects / CANCELLED|COMPLETED events from the initial scan
      // `where` above, but this claim step repeated only the task's OWN
      // fields (status/completedAt/assigneeClerkId/dueAt/lastRemindedAt) —
      // not the parent project/event lifecycle. A narrow race (project
      // archived, or event cancelled/completed, in the gap between this
      // page's read and this claim) could still stamp `lastRemindedAt` and
      // send for the rest of that page. Repeating the SAME
      // project/event lifecycle predicates the scan already applies closes
      // that window: a lifecycle change here makes `count` 0, same as any
      // other conflicting concurrent edit.
      const claim = await deps.db.projectTask.updateMany({
        where: {
          id: task.id,
          status: { not: 'DONE' },
          completedAt: null,
          assigneeClerkId: task.assigneeClerkId,
          dueAt: task.dueAt,
          lastRemindedAt: task.lastRemindedAt,
          project: { status: { not: 'ARCHIVED' } },
          event: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
        },
        data: { lastRemindedAt: now },
      });
      if (claim.count !== 1) {
        skipped += 1;
        continue;
      }

      // The notifier call sits OUTSIDE its own try/catch for anything before
      // the send attempt (member lookup, URL construction) — a thrown error
      // there must still release the just-written claim (round 2 review,
      // MEDIUM finding), or an Inngest retry sees the stamped
      // `lastRemindedAt` and silently skips the task forever. A per-task
      // catch also keeps one broken task from aborting the rest of the page
      // (and every later page) since there is no other try/catch around
      // this loop.
      let notify: { sent: boolean; reason?: string };
      try {
        notify = await deps.notify({
          eventId: task.eventId,
          eventSlug: task.event.slug,
          eventName: task.event.name,
          projectId: task.projectId,
          projectName: task.project.name,
          taskId: task.id,
          taskTitle: task.title,
          actorClerkId: null,
          recipientClerkId: task.assigneeClerkId,
          kind: 'due_reminder',
          reminderKind: kind,
          dueAt: task.dueAt ? task.dueAt.toISOString().slice(0, 10) : null,
          idempotencyKey: `project-task-reminder-${kind}-${task.id}-${now.toISOString().slice(0, 10)}`,
        });
      } catch (error) {
        log.error('Project task reminder notifier threw; releasing claim', task.id, { arg0: error instanceof Error ? error.message : 'unknown error' });
        notify = { sent: false, reason: 'notify_threw' };
      }

      if (notify.sent) {
        sent += 1;
      } else {
        // Release the claim so a later run can retry — but only if nothing
        // else has touched the stamp since we wrote it.
        await deps.db.projectTask.updateMany({
          where: { id: task.id, lastRemindedAt: now },
          data: { lastRemindedAt: task.lastRemindedAt },
        });
        skipped += 1;
      }
    }

    if (page.length < REMINDER_SCAN_PAGE_SIZE) break;
  }

  return { scanned, sent, skipped };
}

/**
 * Read-only discovery scan for reminder claims left stamped after a process
 * death whose Inngest retry budget is already gone (#1779).
 *
 * Finds rows whose `lastRemindedAt` sits inside `REMINDER_RECLAIM_TTL_MS`,
 * reconstructs the original invocation's `kind` / `idempotencyKey` by treating
 * the stamp itself as that invocation's `now`, and retries `notify()`. Never
 * writes `lastRemindedAt`: the claim is already in place, and restamping would
 * keep the row inside the window forever.
 */
export async function runProjectTaskReminderWatchdogScan(
  now: Date,
  deps: { db: ReminderScanDb; notify: ReminderNotifier } = {
    db: prisma as unknown as ReminderScanDb,
    notify: notifyProjectTaskCollaborator as ReminderNotifier,
  }
): Promise<{ scanned: number; sent: number; skipped: number }> {
  const where = {
    completedAt: null,
    lastRemindedAt: {
      gte: new Date(now.getTime() - REMINDER_RECLAIM_TTL_MS),
      lt: now,
    },
    assigneeClerkId: { not: null },
    status: { not: 'DONE' },
    project: { status: { not: 'ARCHIVED' } },
    event: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
  };

  let scanned = 0;
  let sent = 0;
  let skipped = 0;
  let cursor: string | null = null;

  for (;;) {
    const page: ReminderScanTask[] = await deps.db.projectTask.findMany({
      where,
      select: TASK_SELECT,
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      take: REMINDER_SCAN_PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1].id;
    scanned += page.length;

    for (const task of page) {
      const claimedAt = task.lastRemindedAt;
      if (!claimedAt || !task.assigneeClerkId) {
        skipped += 1;
        continue;
      }

      // Reconstruct the original claiming invocation's `now` from the stamp
      // it wrote. Using the watchdog's own `now` would reclassify the task
      // against a later clock and mint a different idempotencyKey.
      const kind = classifyProjectTaskReminder(
        task.dueAt,
        task.completedAt,
        claimedAt,
        task.event.timezone ?? undefined
      );
      if (!kind) {
        skipped += 1;
        continue;
      }

      let result: { sent: boolean; reason?: string };
      try {
        result = await deps.notify({
          eventId: task.eventId,
          eventSlug: task.event.slug,
          eventName: task.event.name,
          projectId: task.projectId,
          projectName: task.project.name,
          taskId: task.id,
          taskTitle: task.title,
          actorClerkId: null,
          recipientClerkId: task.assigneeClerkId,
          kind: 'due_reminder',
          reminderKind: kind,
          dueAt: task.dueAt ? task.dueAt.toISOString().slice(0, 10) : null,
          idempotencyKey: `project-task-reminder-${kind}-${task.id}-${claimedAt.toISOString().slice(0, 10)}`,
        });
      } catch (error) {
        log.error('Watchdog reminder retry threw', task.id, { arg0: error instanceof Error ? error.message : 'unknown error' });
        result = { sent: false, reason: 'notify_threw' };
      }
      if (result.sent) sent += 1;
      else skipped += 1;
    }

    if (page.length < REMINDER_SCAN_PAGE_SIZE) break;
  }

  return { scanned, sent, skipped };
}

export const projectTaskDueReminderCron = inngest.createFunction(
  {
    id: PROJECT_TASK_REMINDER_CRON_ID,
    triggers: { cron: '0 13 * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const now = new Date(nowIso);

    const result = await step.run('scan-and-notify', async () =>
      runProjectTaskReminderScan(now)
    );

    return { at: nowIso, ...result };
  }
);

export const projectTaskReminderWatchdogCron = inngest.createFunction(
  {
    id: 'project-task-reminder-watchdog',
    triggers: { cron: '*/15 * * * *' },
    retries: 1,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () => new Date().toISOString());
    const now = new Date(nowIso);
    const result = await step.run('watchdog-scan', async () =>
      runProjectTaskReminderWatchdogScan(now)
    );
    return { at: nowIso, ...result };
  }
);
