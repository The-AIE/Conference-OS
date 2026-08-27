/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Production Hub task collaboration notifications (#972).
 * Recipients are ALWAYS ACTIVE EventMembers. Never external contacts.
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
 * Per-trigger-gated Slack/Discord delivery for task assignment / blocked
 * transitions (#1028; resolves the #972 round-3 HIGH scope cut).
 *
 * Routes through the codebase's claimed-delivery ledger
 * (`deliverSlackEvent`/`deliverDiscordEvent` in
 * `src/lib/integrations/{slack,discord}-notifications.ts`), exactly like
 * every other integration send. Those helpers own three things this function
 * must NOT reimplement:
 *
 * 1. **Per-trigger gating.** Delivery happens only when the integration is
 *    `enabled` AND its `triggers` array includes `PRODUCTION_TASK`. An event
 *    that enabled Slack/Discord for, say, registrations does NOT receive task
 *    events — it must opt into the Production tasks trigger explicitly. This
 *    is the exact defect the round-3 review blocked: the earlier draft gated
 *    on the bare `enabled` flag and would have spammed unrelated integrations.
 * 2. **Idempotent ledger.** A `SlackDelivery`/`DiscordDelivery` row keyed on
 *    `@@unique([eventId, idempotencyKey])` dedups duplicate/replayed sends and
 *    reclaims a prior FAILED attempt on genuine retry.
 * 3. **Fail-soft.** The helpers catch internally and never throw, so the
 *    already-committed task mutation can never be turned into a failure.
 *
 * The idempotency key is anchored on the task's post-update `updatedAt` (the
 * same transition-stable anchor the Resend email path uses), NOT wall-clock
 * time: stable across a retried call for the identical transition, distinct on
 * the next write. `PRODUCTION_TASK` `triggers` default to `[]`, so no existing
 * integration begins receiving task events until an operator opts in — and the
 * call sites were disabled entirely before this landed, so trigger-gating from
 * that baseline is purely additive, never a regression.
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
   * The task row's `updatedAt` from the actual DB write that triggered this
   * notification (an ISO string) — NOT the current wall-clock time (#972
   * round 10 review, MEDIUM finding). `Date.now()` here previously made the
   * idempotency key different on every call, even for two calls describing
   * the identical transition (same task, same new assignee), defeating the
   * whole point of an idempotency key: a retried or replayed call for that
   * SAME transition could send a duplicate email. `updatedAt` is stable for
   * a given write and changes on every subsequent write, which is exactly
   * the anchor an idempotency key needs.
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
  // #1028: Slack/Discord chat fan-out, now per-trigger-gated through the
  // claimed-delivery ledger (see the doc comment on notifyProjectTaskChat).
  // Fires independently of whether the assignee email above actually sent
  // (actor==recipient skip, no member email, Resend unconfigured): the channel
  // post is gated only on the event opting into the PRODUCTION_TASK trigger.
  // Best-effort — never blocks the committed mutation.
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
   * Same anchor as {@link notifyTaskAssigned}'s `updatedAt` (#972 round 10
   * review, MEDIUM finding): the task row's `updatedAt` from the DB write
   * that made this transition, not `Date.now()` — stable across duplicate/
   * replayed calls for the identical transition, unlike wall-clock time.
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
  // #1028: per-trigger-gated Slack/Discord fan-out on the BLOCKED transition —
  // see the matching call in notifyTaskAssigned above. Reaches both the task
  // drawer update path and the board drag-and-drop (moveTaskAction) path,
  // since both call this helper. Best-effort.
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
  /** Persisted note id — the idempotency anchor (review finding 11). */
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
