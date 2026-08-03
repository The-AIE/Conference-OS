/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Cross-vendor review fix for #972 (PR #1025), finding 5: assignment/blocked
 * transitions deliver to Slack/Discord, gated on each integration's saved
 * config (webhook + event-level enabled toggle), alongside the Resend email.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  slackFindUnique: vi.fn(),
  discordFindUnique: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  sendSlackMessage: vi.fn(),
  sendDiscordMessage: vi.fn(),
  openSecret: vi.fn(),
  isResendConfigured: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    slackIntegration: { findUnique: mocks.slackFindUnique },
    discordIntegration: { findUnique: mocks.discordFindUnique },
    eventMember: { findFirst: mocks.eventMemberFindFirst },
  },
}));

vi.mock('@/lib/integrations/slack', () => ({
  sendSlackMessage: mocks.sendSlackMessage,
}));

vi.mock('@/lib/integrations/discord', () => ({
  sendDiscordMessage: mocks.sendDiscordMessage,
}));

vi.mock('@/lib/secrets-encryption', () => ({
  openSecret: mocks.openSecret,
  SECRET_AAD: {
    SLACK_WEBHOOK_URL: 'SlackIntegration.webhookUrl',
    DISCORD_WEBHOOK_URL: 'DiscordIntegration.webhookUrl',
  },
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: mocks.isResendConfigured,
  sendEmail: mocks.sendEmail,
}));

import {
  notifyProjectTaskChat,
  notifyTaskAssigned,
  notifyTaskBlocked,
} from '@/lib/project-task-notifications';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.slackFindUnique.mockResolvedValue(null);
  mocks.discordFindUnique.mockResolvedValue(null);
  mocks.eventMemberFindFirst.mockResolvedValue({
    email: 'assignee@example.com',
    userId: 'user_assignee',
  });
  mocks.isResendConfigured.mockReturnValue(true);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.openSecret.mockReturnValue('https://hooks.slack.com/services/T/B/x');
  mocks.sendSlackMessage.mockResolvedValue({ success: true });
  mocks.sendDiscordMessage.mockResolvedValue({ success: true });
});

const BASE = {
  eventId: 'event_1',
  eventSlug: 'acme-2027',
  eventName: 'Acme 2027',
  projectId: 'project_1',
  projectName: 'Launch',
  taskId: 'task_1',
  taskTitle: 'Book AV vendor',
  actorClerkId: 'user_actor',
  assigneeClerkId: 'user_assignee',
  // #972 round 10 review, MEDIUM finding: notifyTaskAssigned/notifyTaskBlocked
  // now require the triggering DB write's `updatedAt` (stable idempotency-key
  // anchor) instead of building the key from `Date.now()` internally.
  updatedAt: '2026-08-01T12:00:00.000Z',
};

describe('notifyProjectTaskChat config gate (finding 5)', () => {
  it('sends nothing when no integration is configured', async () => {
    await notifyProjectTaskChat({
      eventId: 'event_1',
      eventName: 'Acme 2027',
      projectName: 'Launch',
      taskTitle: 'Book AV vendor',
      kind: 'assigned',
    });
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
  });

  it('sends nothing when integrations exist but are disabled', async () => {
    mocks.slackFindUnique.mockResolvedValue({ webhookUrl: 'enc', enabled: false });
    mocks.discordFindUnique.mockResolvedValue({ webhookUrl: 'enc', enabled: false });
    await notifyProjectTaskChat({
      eventId: 'event_1',
      eventName: 'Acme 2027',
      projectName: 'Launch',
      taskTitle: 'Book AV vendor',
      kind: 'blocked',
      detail: 'Waiting on vendor quote',
    });
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
  });

  it('delivers to each enabled integration with the decrypted webhook', async () => {
    mocks.slackFindUnique.mockResolvedValue({ webhookUrl: 'enc-slack', enabled: true });
    mocks.discordFindUnique.mockResolvedValue({ webhookUrl: 'enc-discord', enabled: true });
    await notifyProjectTaskChat({
      eventId: 'event_1',
      eventName: 'Acme 2027',
      projectName: 'Launch',
      taskTitle: 'Book AV vendor',
      kind: 'assigned',
    });
    expect(mocks.openSecret).toHaveBeenCalledWith(
      'enc-slack',
      'SlackIntegration.webhookUrl'
    );
    expect(mocks.openSecret).toHaveBeenCalledWith(
      'enc-discord',
      'DiscordIntegration.webhookUrl'
    );
    expect(mocks.sendSlackMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendDiscordMessage).toHaveBeenCalledTimes(1);
  });

  it('a webhook decrypt/send failure never throws to the caller', async () => {
    mocks.slackFindUnique.mockResolvedValue({ webhookUrl: 'enc', enabled: true });
    mocks.openSecret.mockImplementation(() => {
      throw new Error('bad key');
    });
    await expect(
      notifyProjectTaskChat({
        eventId: 'event_1',
        eventName: 'Acme 2027',
        projectName: 'Launch',
        taskTitle: 'Book AV vendor',
        kind: 'assigned',
      })
    ).resolves.toBeUndefined();
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
  });
});

describe('assignment/blocked transitions fan out to chat (finding 5)', () => {
  // #972 round 3 review, HIGH — SCOPE CUT. Proper per-trigger Slack/Discord
  // gating needs a new Slack/Discord trigger enum value + a claimed-
  // delivery ledger, both outside this round's authorized schema surface —
  // shipping the fan-out half-gated (bare `enabled` toggle, no ledger,
  // duplicate-post risk on retry) was flagged as unacceptable. The call
  // sites in notifyTaskAssigned/notifyTaskBlocked are disabled with a
  // TODO(#972-followup) pointing at the real fix; `notifyProjectTaskChat`
  // itself is untouched and still fully covered above. Resend email keeps
  // working exactly as before.
  //
  // #972 round 5 review, NIT: the two test names below previously said
  // "delivers ... AND config-gated Slack/Discord" while actually asserting
  // NO delivery happens (the call sites are disabled) — a stale/misleading
  // name left over from before the round-3 scope cut. Renamed to describe
  // what they actually assert. Test-integrity: intentional #972-followup
  // (round 5 rename of the same pre-existing tests round 3 already marked
  // intentional; bodies are unchanged, only the names now match reality).
  it('notifyTaskAssigned delivers email but does not deliver to Slack (disabled pending #1028)', async () => {
    mocks.slackFindUnique.mockResolvedValue({ webhookUrl: 'enc', enabled: true });
    await notifyTaskAssigned({ ...BASE, dueAt: '2026-08-10' });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    // Chat fan-out is disabled this round (see describe-level note) — the
    // email path must be completely unaffected by that.
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
  });

  it('notifyTaskBlocked delivers email but does not deliver to Discord (disabled pending #1028)', async () => {
    mocks.discordFindUnique.mockResolvedValue({ webhookUrl: 'enc', enabled: true });
    await notifyTaskBlocked({ ...BASE, blockedReason: 'Vendor unresponsive' });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    // Chat fan-out is disabled this round (see describe-level note) — the
    // email path must be completely unaffected by that.
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
  });
});
