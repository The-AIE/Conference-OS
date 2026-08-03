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
import { sendSlackMessage } from '@/lib/integrations/slack';
import { sendDiscordMessage } from '@/lib/integrations/discord';
import { openSecret, SECRET_AAD } from '@/lib/secrets-encryption';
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
 * Config-gated Slack/Discord delivery for task assignment / blocked
 * transitions (#972 AC; cross-vendor review finding 5, reconfirmed as a
 * round-2 HIGH finding).
 *
 * **Judgment call, reconfirmed from round 1:** the fully-correct fix is the
 * codebase's existing claimed-delivery ledger pattern
 * (`deliverSlackEvent/deliverDiscordEvent` in
 * `src/lib/integrations/{slack,discord}-notifications.ts` — event-scoped
 * idempotency key + `SlackDelivery`/`DiscordDelivery` row + per-trigger
 * `triggers` array check), exactly as the review asks for. That pattern is
 * keyed on the `SlackTrigger`/`DiscordTrigger` Prisma ENUMS, which have no
 * Production Hub task value (`ANNOUNCEMENT`, `NEW_REGISTRATION`,
 * `CFP_SUBMISSION`, `TICKET_MILESTONE` only) — adding one is a Production
 * schema change, and this fix's authorized schema surface (see the schema
 * rationale in PR #1026's review comments) is limited to the `fileKey` unique index and new
 * `@@index` lines. Just as importantly, `triggers` defaults to `[]`: adding
 * a new enum value and gating on it would silently STOP every currently-
 * enabled Slack/Discord integration from receiving task notifications (a
 * real regression) until an operator opts every event back in through a
 * settings-UI checkbox that does not exist yet — a second scope item this
 * fix does not own either. Gating therefore stays at the integration level
 * (saved webhook + event-level `enabled` toggle, unchanged from round 1).
 * What round 2 DOES fix without touching schema: failures are no longer
 * swallowed silently — every send outcome (decrypt failure, HTTP failure,
 * disabled/unconfigured) is now observable via {@link logError}, and
 * `moveTaskAction`'s board drag-and-drop path fires this same helper on a
 * BLOCKED transition (below). Follow-up: add a `PRODUCTION_TASK` trigger
 * value + settings-UI opt-in, then swap this for `deliverSlackEvent`/
 * `deliverDiscordEvent` with a transition-stable idempotency key (e.g. the
 * task's post-update `updatedAt`).
 */
export async function notifyProjectTaskChat(input: {
  eventId: string;
  eventName: string;
  projectName: string;
  taskTitle: string;
  kind: 'assigned' | 'blocked';
  detail?: string | null;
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

  try {
    const slack = await prisma.slackIntegration.findUnique({
      where: { eventId: input.eventId },
      select: { webhookUrl: true, enabled: true },
    });
    if (slack?.enabled) {
      const webhookUrl = openSecret(slack.webhookUrl, SECRET_AAD.SLACK_WEBHOOK_URL);
      const result = await sendSlackMessage({ webhookUrl, message });
      if (!result.success) {
        logError('Production task Slack notification failed', new Error(result.error ?? 'unknown'), {
          scope: 'project-task-notifications',
          eventId: input.eventId,
          code: 'slack_send_failed',
        });
      }
    }
  } catch (error) {
    // Best-effort — the domain mutation already committed — but the failure
    // must stay observable (round 2 review: previously swallowed silently).
    logError('Production task Slack notification errored', error, {
      scope: 'project-task-notifications',
      eventId: input.eventId,
      code: 'slack_notify_error',
    });
  }

  try {
    const discord = await prisma.discordIntegration.findUnique({
      where: { eventId: input.eventId },
      select: { webhookUrl: true, enabled: true },
    });
    if (discord?.enabled) {
      const webhookUrl = openSecret(
        discord.webhookUrl,
        SECRET_AAD.DISCORD_WEBHOOK_URL
      );
      const result = await sendDiscordMessage({ webhookUrl, message });
      if (!result.success) {
        logError('Production task Discord notification failed', new Error(result.error ?? 'unknown'), {
          scope: 'project-task-notifications',
          eventId: input.eventId,
          code: 'discord_send_failed',
        });
      }
    }
  } catch (error) {
    logError('Production task Discord notification errored', error, {
      scope: 'project-task-notifications',
      eventId: input.eventId,
      code: 'discord_notify_error',
    });
  }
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
  // TODO(#972-followup): Slack/Discord chat fan-out intentionally NOT wired
  // here (#972 round 3 review, HIGH — scope cut; round 5 review, NIT —
  // dead call-site comment removed, rationale kept). `notifyProjectTaskChat`
  // itself stays exported and fully tested for #1028 to re-wire once a
  // `PRODUCTION_TASK` Slack/Discord trigger enum value + claimed-delivery
  // ledger exist (see the doc comment on `notifyProjectTaskChat` above for
  // the full reasoning) — shipping it on the bare `enabled` toggle alone
  // risks duplicate posts on retry/replay. The Resend email path above is
  // unaffected.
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
  // TODO(#972-followup): Slack/Discord chat fan-out intentionally NOT wired
  // here — see the matching TODO in notifyTaskAssigned above for the full
  // rationale. The Resend email path above is unaffected.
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
