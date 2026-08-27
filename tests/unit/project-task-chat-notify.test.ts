/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1028 (resolves the #972 round-3 HIGH scope cut): Production Hub task
 * assignment/blocked transitions fan out to Slack/Discord, gated per-trigger
 * on the `PRODUCTION_TASK` value and routed through the claimed-delivery
 * ledger — NOT on the integration's bare `enabled` flag.
 *
 * These tests drive the REAL `deliverSlackEvent`/`deliverDiscordEvent`
 * (mocking only prisma, the webhook decrypt, and the low-level HTTP send) so
 * the trigger gate is exercised for real. The load-bearing assertion is that
 * an integration scoped to a DIFFERENT trigger receives nothing — that case
 * would have posted under the pre-#1028 bare-`enabled` implementation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SlackModule from '@/lib/integrations/slack';
import type * as DiscordModule from '@/lib/integrations/discord';

const mocks = vi.hoisted(() => ({
  slackIntegrationFindUnique: vi.fn(),
  discordIntegrationFindUnique: vi.fn(),
  slackDeliveryCreate: vi.fn(),
  slackDeliveryUpdateMany: vi.fn(),
  slackDeliveryFindUnique: vi.fn(),
  discordDeliveryCreate: vi.fn(),
  discordDeliveryUpdateMany: vi.fn(),
  discordDeliveryFindUnique: vi.fn(),
  eventMemberFindFirst: vi.fn(),
  sendSlackMessage: vi.fn(),
  sendDiscordMessage: vi.fn(),
  openSecret: vi.fn(),
  isResendConfigured: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    slackIntegration: { findUnique: mocks.slackIntegrationFindUnique },
    discordIntegration: { findUnique: mocks.discordIntegrationFindUnique },
    slackDelivery: {
      create: mocks.slackDeliveryCreate,
      updateMany: mocks.slackDeliveryUpdateMany,
      findUnique: mocks.slackDeliveryFindUnique,
    },
    discordDelivery: {
      create: mocks.discordDeliveryCreate,
      updateMany: mocks.discordDeliveryUpdateMany,
      findUnique: mocks.discordDeliveryFindUnique,
    },
    eventMember: { findFirst: mocks.eventMemberFindFirst },
  },
}));

// Keep the real trigger constants / formatters / DTOs; only stub the HTTP send
// so `deliverSlackEvent`'s real gating + ledger logic run.
vi.mock('@/lib/integrations/slack', async (importActual) => ({
  ...(await importActual<typeof SlackModule>()),
  sendSlackMessage: mocks.sendSlackMessage,
}));

vi.mock('@/lib/integrations/discord', async (importActual) => ({
  ...(await importActual<typeof DiscordModule>()),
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
  mocks.slackIntegrationFindUnique.mockResolvedValue(null);
  mocks.discordIntegrationFindUnique.mockResolvedValue(null);
  mocks.slackDeliveryCreate.mockResolvedValue({ id: 'slack-delivery-1' });
  mocks.slackDeliveryUpdateMany.mockResolvedValue({ count: 1 });
  mocks.slackDeliveryFindUnique.mockResolvedValue(null);
  mocks.discordDeliveryCreate.mockResolvedValue({ id: 'discord-delivery-1' });
  mocks.discordDeliveryUpdateMany.mockResolvedValue({ count: 1 });
  mocks.discordDeliveryFindUnique.mockResolvedValue(null);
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

const CHAT_BASE = {
  eventId: 'event_1',
  eventName: 'Acme 2027',
  projectName: 'Launch',
  taskId: 'task_1',
  taskTitle: 'Book AV vendor',
  updatedAt: '2026-08-01T12:00:00.000Z',
} as const;

const NOTIFY_BASE = {
  eventId: 'event_1',
  eventSlug: 'acme-2027',
  eventName: 'Acme 2027',
  projectId: 'project_1',
  projectName: 'Launch',
  taskId: 'task_1',
  taskTitle: 'Book AV vendor',
  actorClerkId: 'user_actor',
  assigneeClerkId: 'user_assignee',
  updatedAt: '2026-08-01T12:00:00.000Z',
};

/** An enabled integration whose triggers include the given values. */
function enabledWith(triggers: string[]) {
  return {
    id: 'integration_1',
    webhookUrl: 'enc-webhook',
    enabled: true,
    triggers,
  };
}

describe('notifyProjectTaskChat per-trigger gating (#1028)', () => {
  it('does NOT post to an integration scoped to a different trigger', async () => {
    // Both integrations are enabled but opted into ANNOUNCEMENT only — the
    // exact case the round-3 review flagged. Under the pre-#1028 bare-`enabled`
    // gate this posted a task message; it must now be silent.
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['ANNOUNCEMENT'])
    );
    mocks.discordIntegrationFindUnique.mockResolvedValue(
      enabledWith(['ANNOUNCEMENT'])
    );

    await notifyProjectTaskChat({ ...CHAT_BASE, kind: 'assigned' });

    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
    // No ledger row is claimed for a trigger the integration did not opt into.
    expect(mocks.slackDeliveryCreate).not.toHaveBeenCalled();
    expect(mocks.discordDeliveryCreate).not.toHaveBeenCalled();
  });

  it('posts to an integration scoped to PRODUCTION_TASK, through the ledger', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['ANNOUNCEMENT', 'PRODUCTION_TASK'])
    );
    mocks.discordIntegrationFindUnique.mockResolvedValue(
      enabledWith(['PRODUCTION_TASK'])
    );

    await notifyProjectTaskChat({
      ...CHAT_BASE,
      kind: 'blocked',
      detail: 'Waiting on vendor quote',
    });

    expect(mocks.sendSlackMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendDiscordMessage).toHaveBeenCalledTimes(1);
    // Claimed on the PRODUCTION_TASK trigger with a transition-stable key.
    expect(mocks.slackDeliveryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          trigger: 'PRODUCTION_TASK',
          idempotencyKey: 'project-task-blocked:task_1:2026-08-01T12:00:00.000Z',
        }),
      })
    );
    // Ledger row is settled to SENT after a successful provider send.
    expect(mocks.slackDeliveryUpdateMany).toHaveBeenCalled();
  });

  it('keys the idempotency ledger per kind so assigned and blocked never collide', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['PRODUCTION_TASK'])
    );

    await notifyProjectTaskChat({ ...CHAT_BASE, kind: 'assigned' });
    await notifyProjectTaskChat({ ...CHAT_BASE, kind: 'blocked' });

    const keys = mocks.slackDeliveryCreate.mock.calls.map(
      (call) => call[0].data.idempotencyKey
    );
    expect(keys).toEqual([
      'project-task-assigned:task_1:2026-08-01T12:00:00.000Z',
      'project-task-blocked:task_1:2026-08-01T12:00:00.000Z',
    ]);
  });

  it('sends nothing when the integration is disabled', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue({
      ...enabledWith(['PRODUCTION_TASK']),
      enabled: false,
    });
    mocks.discordIntegrationFindUnique.mockResolvedValue({
      ...enabledWith(['PRODUCTION_TASK']),
      enabled: false,
    });

    await notifyProjectTaskChat({ ...CHAT_BASE, kind: 'assigned' });

    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
  });

  it('sends nothing when no integration is configured', async () => {
    await notifyProjectTaskChat({ ...CHAT_BASE, kind: 'assigned' });
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
    expect(mocks.sendDiscordMessage).not.toHaveBeenCalled();
  });

  it('never throws to the caller when a provider send fails', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['PRODUCTION_TASK'])
    );
    mocks.sendSlackMessage.mockRejectedValue(new Error('network down'));

    await expect(
      notifyProjectTaskChat({ ...CHAT_BASE, kind: 'assigned' })
    ).resolves.toBeUndefined();
  });
});

describe('assignment/blocked transitions fan out to chat (#1028)', () => {
  it('notifyTaskAssigned sends the email AND posts to a PRODUCTION_TASK Slack integration', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['PRODUCTION_TASK'])
    );

    await notifyTaskAssigned({ ...NOTIFY_BASE, dueAt: '2026-08-10' });

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendSlackMessage).toHaveBeenCalledTimes(1);
    expect(mocks.slackDeliveryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ trigger: 'PRODUCTION_TASK' }),
      })
    );
  });

  it('notifyTaskBlocked sends the email AND posts to a PRODUCTION_TASK Discord integration', async () => {
    mocks.discordIntegrationFindUnique.mockResolvedValue(
      enabledWith(['PRODUCTION_TASK'])
    );

    await notifyTaskBlocked({ ...NOTIFY_BASE, blockedReason: 'Vendor unresponsive' });

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendDiscordMessage).toHaveBeenCalledTimes(1);
    expect(mocks.discordDeliveryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ trigger: 'PRODUCTION_TASK' }),
      })
    );
  });

  it('notifyTaskAssigned still emails but does NOT post when the event scoped chat to another trigger', async () => {
    mocks.slackIntegrationFindUnique.mockResolvedValue(
      enabledWith(['ANNOUNCEMENT'])
    );

    await notifyTaskAssigned({ ...NOTIFY_BASE, dueAt: '2026-08-10' });

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendSlackMessage).not.toHaveBeenCalled();
  });
});
