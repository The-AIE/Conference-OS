/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

/**
 * Send Production Hub collaboration notifications only to active event members, never external
 * contacts.
 */

import { prisma } from '@/lib/db';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { publicAppUrl } from '@/lib/public-app-url';
import { escapeHtml } from '@/lib/safe-html';
import {
  projectTaskMentionIdempotencyKey,
  type ProjectReminderKind,
} from '@/lib/project-collab-core';
import { deliverSlackEvent } from '@/lib/integrations/slack-notifications';
import { deliverDiscordEvent } from '@/lib/integrations/discord-notifications';
import { logError } from '@/lib/logger';

export type ProjectTaskNotifyKind = 'assigned' | 'mention' | 'due_reminder' | 'blocked';

export type ProjectTaskNotifyInput = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  /** Clerk user who performed the action — never notified. */
  actorClerkId: string | null;
  recipientClerkId: string;
  kind: ProjectTaskNotifyKind;
  excerpt?: string | null;
  dueAt?: string | null;
  reminderKind?: ProjectReminderKind;
  idempotencyKey?: string;
};

export async function notifyProjectTaskCollaborator(
  input: ProjectTaskNotifyInput
): Promise<{ sent: boolean; reason?: string }> {
  if (input.actorClerkId && input.actorClerkId === input.recipientClerkId) {
    return { sent: false, reason: 'skip_actor' };
  }

  const member = await prisma.eventMember.findFirst({
    where: {
      eventId: input.eventId,
      status: 'ACTIVE',
      userId: input.recipientClerkId,
    },
    select: { email: true, userId: true },
  });
  if (!member?.email) return { sent: false, reason: 'no_member_email' };

  if (!isResendConfigured()) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const taskUrl = publicAppUrl(
    `/organizer/events/${input.eventSlug}/projects/${input.projectId}?taskId=${input.taskId}`
  );

  const lead =
    input.kind === 'assigned'
      ? 'You were assigned a production task.'
      : input.kind === 'mention'
        ? 'You were mentioned on a production task note.'
        : input.kind === 'blocked'
          ? 'A production task assigned to you was marked blocked.'
          : input.reminderKind === 'overdue'
            ? 'A production task assigned to you is overdue.'
            : input.reminderKind === 't1'
              ? 'A production task assigned to you is due tomorrow.'
              : 'A production task assigned to you is due in about a week.';

  const subjectPrefix =
    input.kind === 'assigned'
      ? '[Assigned]'
      : input.kind === 'mention'
        ? '[Mention]'
        : input.kind === 'blocked'
          ? '[Blocked]'
          : input.reminderKind === 'overdue'
            ? '[Overdue]'
            : '[Due soon]';

  const subject = `${subjectPrefix} ${input.taskTitle} · ${input.eventName}`;

  const text = [
    lead,
    '',
    `Event: ${input.eventName}`,
    `Project: ${input.projectName}`,
    `Task: ${input.taskTitle}`,
    input.dueAt ? `Due: ${input.dueAt}` : '',
    input.excerpt ? `Note: ${input.excerpt.slice(0, 280)}` : '',
    '',
    `Open task: ${taskUrl}`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `<p>${escapeHtml(lead)}</p>
<ul>
<li><strong>Event:</strong> ${escapeHtml(input.eventName)}</li>
<li><strong>Project:</strong> ${escapeHtml(input.projectName)}</li>
<li><strong>Task:</strong> ${escapeHtml(input.taskTitle)}</li>
${input.dueAt ? `<li><strong>Due:</strong> ${escapeHtml(input.dueAt)}</li>` : ''}
</ul>
${
  input.excerpt
    ? `<p><strong>Note:</strong> ${escapeHtml(input.excerpt.slice(0, 280))}</p>`
    : ''
}
<p><a href="${escapeHtml(taskUrl)}">Open task in organizer</a></p>`;

  try {
    const result = await sendEmail({
      to: member.email.trim().toLowerCase(),
      subject,
      html,
      text,
      idempotencyKey:
        input.idempotencyKey ??
        `project-task-${input.kind}-${input.taskId}-${input.recipientClerkId}`,
    });
    if (!result.success) {
      return {
        sent: false,
        reason: 'skipped' in result && result.skipped ? 'skipped' : 'send_failed',
      };
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: 'send_error' };
  }
}

/**
 * Send task-assignment and blocked-task notifications only when Slack or Discord is enabled and its
 * triggers explicitly include PRODUCTION_TASK; enabling unrelated integration events must not opt
 * into task traffic. Use the shared claimed-delivery ledger to deduplicate and retry failed sends,
 * anchor keys on the persisted task updatedAt, and keep delivery failure from failing an
 * already-committed task mutation.
 */
export async function notifyProjectTaskChat(input: {
  eventId: string;
  eventName: string;
  projectName: string;
  taskTitle: string;
  taskId: string;
  kind: 'assigned' | 'blocked';
  detail?: string | null;
  /**
   * The task row's `updatedAt` from the DB write that triggered this
   * notification (an ISO string) — the transition-stable idempotency anchor,
   * NOT `Date.now()`. See {@link notifyTaskAssigned} for the full rationale.
   */
  updatedAt: string;
}): Promise<void> {
  const title =
    input.kind === 'assigned' ? 'Production task assigned' : 'Production task blocked';
  const details: Array<{ label: string; value: string }> = [
    { label: 'Project', value: input.projectName },
  ];
  if (input.detail) {
    details.push({
      label: input.kind === 'blocked' ? 'Reason' : 'Due',
      value: input.detail.slice(0, 280),
    });
  }
  const message = {
    eventName: input.eventName,
    title,
    body: input.taskTitle,
    details,
  };
  const idempotencyKey = `project-task-${input.kind}:${input.taskId}:${input.updatedAt}`;

  const outcomes = await Promise.allSettled([
    deliverSlackEvent({
      eventId: input.eventId,
      trigger: 'PRODUCTION_TASK',
      idempotencyKey,
      message,
    }),
    deliverDiscordEvent({
      eventId: input.eventId,
      trigger: 'PRODUCTION_TASK',
      idempotencyKey,
      message,
    }),
  ]);

  // The deliver* helpers never throw, so a rejected settle would be an
  // unexpected defect in them — surface it. A resolved `{ success: false }`
  // that is NOT `skipped` (a real provider/decrypt failure, already recorded
  // FAILED in the ledger) stays observable too; `skipped`/`duplicate` outcomes
  // (disabled, trigger off, or deduped) are the normal quiet path, not errors.
  outcomes.forEach((outcome, index) => {
    const channel = index === 0 ? 'slack' : 'discord';
    if (outcome.status === 'rejected') {
      logError('Production task chat notification errored', outcome.reason, {
        scope: 'project-task-notifications',
        eventId: input.eventId,
        code: `${channel}_notify_error`,
      });
      return;
    }
    const result = outcome.value;
    if (!result.success && !result.skipped) {
      logError(
        'Production task chat notification failed',
        new Error(result.error ?? 'unknown'),
        {
          scope: 'project-task-notifications',
          eventId: input.eventId,
          code: `${channel}_send_failed`,
        }
      );
    }
  });
}

/** Best-effort assignment email when assignee is set or changes. */
export async function notifyTaskAssigned(input: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  actorClerkId: string | null;
  assigneeClerkId: string | null;
  dueAt?: string | null;
  /**
   * Use the task row's persisted updatedAt as the notification idempotency anchor. Date.now() would
   * produce a different key for every retry of the same transition.
   */
  updatedAt: string;
}): Promise<void> {
  if (!input.assigneeClerkId) return;
  await notifyProjectTaskCollaborator({
    ...input,
    recipientClerkId: input.assigneeClerkId,
    kind: 'assigned',
    idempotencyKey: `project-task-assigned-${input.taskId}-${input.assigneeClerkId}-${input.updatedAt}`,
  }).catch(() => undefined);
  // Deliver Slack and Discord notifications through the claimed-delivery ledger when the event
  // enables the production-task trigger. Delivery remains best-effort and independent of assignee
  // email.
  await notifyProjectTaskChat({
    eventId: input.eventId,
    eventName: input.eventName,
    projectName: input.projectName,
    taskId: input.taskId,
    taskTitle: input.taskTitle,
    kind: 'assigned',
    detail: input.dueAt ?? null,
    updatedAt: input.updatedAt,
  }).catch(() => undefined);
}

/** Best-effort email when a task is marked BLOCKED (notifies current assignee). */
export async function notifyTaskBlocked(input: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  actorClerkId: string | null;
  assigneeClerkId: string | null;
  blockedReason?: string | null;
  /**
   * Use the persisted updatedAt transition time as the stable idempotency anchor for blocked-task
   * notifications.
   */
  updatedAt: string;
}): Promise<void> {
  if (!input.assigneeClerkId) return;
  await notifyProjectTaskCollaborator({
    eventId: input.eventId,
    eventSlug: input.eventSlug,
    eventName: input.eventName,
    projectId: input.projectId,
    projectName: input.projectName,
    taskId: input.taskId,
    taskTitle: input.taskTitle,
    actorClerkId: input.actorClerkId,
    recipientClerkId: input.assigneeClerkId,
    kind: 'blocked',
    excerpt: input.blockedReason ?? null,
    idempotencyKey: `project-task-blocked-${input.taskId}-${input.updatedAt}`,
  }).catch(() => undefined);
  // Send trigger-gated Slack and Discord notifications when a task becomes blocked. Delivery is
  // best-effort from both drawer updates and board moves.
  await notifyProjectTaskChat({
    eventId: input.eventId,
    eventName: input.eventName,
    projectName: input.projectName,
    taskId: input.taskId,
    taskTitle: input.taskTitle,
    kind: 'blocked',
    detail: input.blockedReason ?? null,
    updatedAt: input.updatedAt,
  }).catch(() => undefined);
}

/** Fan-out @mention emails (skips actor). */
export async function notifyTaskMentions(input: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  actorClerkId: string;
  mentionedClerkIds: string[];
  excerpt: string;
  /** Use the persisted note ID as the idempotency anchor. */
  noteId: string;
}): Promise<void> {
  await Promise.all(
    input.mentionedClerkIds.map((recipientClerkId) =>
      notifyProjectTaskCollaborator({
        eventId: input.eventId,
        eventSlug: input.eventSlug,
        eventName: input.eventName,
        projectId: input.projectId,
        projectName: input.projectName,
        taskId: input.taskId,
        taskTitle: input.taskTitle,
        actorClerkId: input.actorClerkId,
        recipientClerkId,
        kind: 'mention',
        excerpt: input.excerpt,
        idempotencyKey: projectTaskMentionIdempotencyKey(
          input.taskId,
          recipientClerkId,
          input.noteId
        ),
      }).catch(() => undefined)
    )
  );
}
