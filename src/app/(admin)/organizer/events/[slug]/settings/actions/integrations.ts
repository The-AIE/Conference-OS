'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { actionFailure } from "@/lib/errors";
import { integrationMessages } from "@/lib/settings-contract";
import { createLogger } from "@/lib/logger";
import { AI_PLACEHOLDER_ERROR, SETTINGS_UNCERTAIN, settingsWriteFailure, settingsErrorContext, type SettingsActionResult } from "../action-result";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { isNextControlFlowError } from "@/lib/next-control-flow";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import type { DiscordTrigger, EspProvider, SlackTrigger } from "@prisma/client";
import { normalizeSlackWebhookUrl, sendSlackMessage, SLACK_TRIGGERS, toSlackSettingsDto, type SlackSettingsDto } from "@/lib/integrations/slack";
import { normalizeDiscordWebhookUrl, sendDiscordMessage, DISCORD_TRIGGERS, toDiscordSettingsDto, type DiscordSettingsDto } from "@/lib/integrations/discord";
import { reachedTicketMilestones } from "@/lib/integrations/slack-notifications";
import { HttpUrlValidationError, normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { isPlaceholderEmail } from "@/lib/placeholder-contact";
import { isEncryptedSecret, isSecretsEncryptionConfigured, openSecret, sealSecret, SECRET_AAD } from "@/lib/secrets-encryption";

export async function updateEspIntegration(
  _eventId: string,
  _data: {
    espProvider: EspProvider | null;
    espListId: string | null;
    espEnabled: boolean;
  },
): Promise<never> {
  await requireEventPermission("event:manage", { eventId: _eventId });
  throw new Error(
    "ESP provider and list ID are managed under Site Admin → ESP. Event settings no longer accept ESP edits.",
  );
}

export async function updateSlackIntegration(
  eventId: string,
  data: {
    webhookUrl?: string;
    enabled: boolean;
    triggers: string[];
  }
): Promise<
  | { success: true; settings: SlackSettingsDto }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { eventId });

  if (!eventId || !Array.isArray(data.triggers)) {
    return { success: false, error: integrationMessages('Slack').invalid };
  }
  const triggers = [...new Set(data.triggers)].filter(
    (trigger): trigger is SlackTrigger =>
      SLACK_TRIGGERS.includes(trigger as (typeof SLACK_TRIGGERS)[number])
  );
  if (triggers.length !== data.triggers.length) {
    return { success: false, error: integrationMessages('Slack').triggers };
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      totalCapacity: true,
      ticketTypes: { select: { quantity: true } },
    },
  });
  if (!event) return { success: false, error: integrationMessages('Slack').missing };

  const existing = await prisma.slackIntegration.findUnique({
    where: { eventId },
    select: { webhookUrl: true },
  });
  const suppliedUrl = data.webhookUrl?.trim() ?? '';

  // Seal webhook URLs with AES-256-GCM when SECRETS_ENCRYPTION_KEY is configured. Preserve existing
  // ciphertext when no replacement is supplied and opportunistically seal legacy plaintext.
  let webhookUrlAtRest: string | null = null;
  if (suppliedUrl) {
    const normalized = normalizeSlackWebhookUrl(suppliedUrl);
    if (!normalized) {
      return {
        success: false,
        error:
          integrationMessages('Slack').url,
      };
    }
    webhookUrlAtRest = sealSecret(normalized, SECRET_AAD.SLACK_WEBHOOK_URL);
  } else if (existing?.webhookUrl) {
    webhookUrlAtRest =
      !isEncryptedSecret(existing.webhookUrl) && isSecretsEncryptionConfigured()
        ? sealSecret(existing.webhookUrl, SECRET_AAD.SLACK_WEBHOOK_URL)
        : existing.webhookUrl;
  }

  if (!webhookUrlAtRest) {
    return {
      success: false,
      error:
        integrationMessages('Slack').url,
    };
  }

  const saved = await prisma.$transaction(async (tx) => {
    const integration = await tx.slackIntegration.upsert({
      where: { eventId },
      create: {
        eventId,
        webhookUrl: webhookUrlAtRest,
        enabled: data.enabled,
        triggers,
      },
      update: {
        // Always write webhookUrl so opportunistic re-seal of legacy plaintext
        // lands even when the organizer did not paste a new URL.
        webhookUrl: webhookUrlAtRest,
        enabled: data.enabled,
        triggers,
      },
      select: { id: true, enabled: true, triggers: true },
    });

    if (data.enabled && triggers.includes('TICKET_MILESTONE')) {
      const confirmedCount = await tx.registration.count({
        where: {
          eventId,
          status: { in: ['GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN'] },
        },
      });
      const capacity =
        event.totalCapacity && event.totalCapacity > 0
          ? event.totalCapacity
          : event.ticketTypes.reduce(
              (total, ticketType) => total + Math.max(0, ticketType.quantity),
              0
            );
      const historicalMilestones = reachedTicketMilestones({
        confirmedCount,
        capacity,
      });
      if (historicalMilestones.length > 0) {
        const now = new Date();
        await tx.slackDelivery.createMany({
          data: historicalMilestones.map((percentage) => ({
            eventId,
            integrationId: integration.id,
            trigger: 'TICKET_MILESTONE' as const,
            idempotencyKey: `ticket-milestone:${percentage}`,
            status: 'SKIPPED' as const,
            claimedAt: now,
          })),
          skipDuplicates: true,
        });
      }
    }

    return integration;
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  return { success: true, settings: toSlackSettingsDto(saved) };
}

export async function testSlackIntegration(
  eventId: string
): Promise<{ success: boolean; skipped?: boolean; error?: string; code?: 'provider_rejected' }> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      name: true,
      slackIntegration: { select: { webhookUrl: true } },
    },
  });
  if (!event) return { success: false, error: integrationMessages('Slack').missing };

  let webhookUrl: string | null = null;
  try {
    webhookUrl = openSecret(
      event.slackIntegration?.webhookUrl,
      SECRET_AAD.SLACK_WEBHOOK_URL
    );
  } catch {
    return {
      success: false,
      error: integrationMessages('Slack').decryption,
    };
  }

  const result = await sendSlackMessage({
    webhookUrl,
    message: {
      eventName: event.name,
      title: 'ConferenceOS test message',
      body: 'Slack is connected. Event notifications can be delivered here.',
    },
  });
  return {
    success: result.success,
    skipped: result.skipped,
    error: result.error,
    ...(result.code ? { code: result.code } : {}),
  };
}

export async function updateDiscordIntegration(
  eventId: string,
  data: {
    webhookUrl?: string;
    enabled: boolean;
    triggers: string[];
  }
): Promise<
  | { success: true; settings: DiscordSettingsDto }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { eventId });

  if (!eventId || !Array.isArray(data.triggers)) {
    return { success: false, error: integrationMessages('Discord').invalid };
  }
  const triggers = [...new Set(data.triggers)].filter(
    (trigger): trigger is DiscordTrigger =>
      DISCORD_TRIGGERS.includes(trigger as (typeof DISCORD_TRIGGERS)[number])
  );
  if (triggers.length !== data.triggers.length) {
    return {
      success: false,
      error: integrationMessages('Discord').triggers,
    };
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      totalCapacity: true,
      ticketTypes: { select: { quantity: true } },
    },
  });
  if (!event) return { success: false, error: integrationMessages('Discord').missing };

  const existing = await prisma.discordIntegration.findUnique({
    where: { eventId },
    select: { webhookUrl: true },
  });
  const suppliedUrl = data.webhookUrl?.trim() ?? '';

  // Seal webhook URLs with AES-256-GCM when SECRETS_ENCRYPTION_KEY is configured. Preserve existing
  // ciphertext when no replacement is supplied and opportunistically seal legacy plaintext.
  let webhookUrlAtRest: string | null = null;
  if (suppliedUrl) {
    const normalized = normalizeDiscordWebhookUrl(suppliedUrl);
    if (!normalized) {
      return {
        success: false,
        error:
          integrationMessages('Discord').url,
      };
    }
    webhookUrlAtRest = sealSecret(normalized, SECRET_AAD.DISCORD_WEBHOOK_URL);
  } else if (existing?.webhookUrl) {
    webhookUrlAtRest =
      !isEncryptedSecret(existing.webhookUrl) && isSecretsEncryptionConfigured()
        ? sealSecret(existing.webhookUrl, SECRET_AAD.DISCORD_WEBHOOK_URL)
        : existing.webhookUrl;
  }

  if (!webhookUrlAtRest) {
    return {
      success: false,
      error:
        integrationMessages('Discord').url,
    };
  }

  const saved = await prisma.$transaction(async (tx) => {
    const integration = await tx.discordIntegration.upsert({
      where: { eventId },
      create: {
        eventId,
        webhookUrl: webhookUrlAtRest,
        enabled: data.enabled,
        triggers,
      },
      update: {
        // Always write webhookUrl so opportunistic re-seal of legacy plaintext
        // lands even when the organizer did not paste a new URL.
        webhookUrl: webhookUrlAtRest,
        enabled: data.enabled,
        triggers,
      },
      select: { id: true, enabled: true, triggers: true },
    });

    if (data.enabled && triggers.includes('TICKET_MILESTONE')) {
      const confirmedCount = await tx.registration.count({
        where: {
          eventId,
          status: { in: ['GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN'] },
        },
      });
      const capacity =
        event.totalCapacity && event.totalCapacity > 0
          ? event.totalCapacity
          : event.ticketTypes.reduce(
              (total, ticketType) => total + Math.max(0, ticketType.quantity),
              0
            );
      const historicalMilestones = reachedTicketMilestones({
        confirmedCount,
        capacity,
      });
      if (historicalMilestones.length > 0) {
        const now = new Date();
        await tx.discordDelivery.createMany({
          data: historicalMilestones.map((percentage) => ({
            eventId,
            integrationId: integration.id,
            trigger: 'TICKET_MILESTONE' as const,
            idempotencyKey: `ticket-milestone:${percentage}`,
            status: 'SKIPPED' as const,
            claimedAt: now,
          })),
          skipDuplicates: true,
        });
      }
    }

    return integration;
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  return { success: true, settings: toDiscordSettingsDto(saved) };
}

export async function testDiscordIntegration(
  eventId: string
): Promise<{ success: boolean; skipped?: boolean; error?: string; code?: 'provider_rejected' }> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      name: true,
      discordIntegration: { select: { webhookUrl: true } },
    },
  });
  if (!event) return { success: false, error: integrationMessages('Discord').missing };

  let webhookUrl: string | null = null;
  try {
    webhookUrl = openSecret(
      event.discordIntegration?.webhookUrl,
      SECRET_AAD.DISCORD_WEBHOOK_URL
    );
  } catch {
    return {
      success: false,
      error: integrationMessages('Discord').decryption,
    };
  }

  const result = await sendDiscordMessage({
    webhookUrl,
    message: {
      eventName: event.name,
      title: 'ConferenceOS test message',
      body: 'Discord is connected. Event notifications can be delivered here.',
    },
  });
  return {
    success: result.success,
    skipped: result.skipped,
    error: result.error,
    ...(result.code ? { code: result.code } : {}),
  };
}

export async function updateAiAgent(
  eventId: string,
  data: {
    agentEnabled: boolean;
    agentName: string;
    agentContext: string | null;
    agentGreeting: string | null;
    agentAvatarUrl: string | null;
    supportEmail: string | null;
  }
): Promise<SettingsActionResult<null>> {
  await requireEventPermission("event:manage", { eventId });
  let updated;
  let writing = false;
  try {
    const event = data.supportEmail?.trim().toLowerCase().endsWith('.example.invalid')
      ? await prisma.event.findUnique({ where: { id: eventId }, select: { slug: true, seedBatch: true, demoMode: true } })
      : undefined;
    if (data.supportEmail && isPlaceholderEmail(data.supportEmail, event)) {
      return { ok: false, error: AI_PLACEHOLDER_ERROR };
    }

    const agentAvatarUrl = normalizeOptionalHttpUrl(data.agentAvatarUrl, { label: 'Agent avatar URL', kind: 'image' });
    writing = true;
    updated = await prisma.event.update({
      where: { id: eventId },
      data: {
        agentEnabled: data.agentEnabled, agentName: data.agentName,
        agentContext: data.agentContext, agentGreeting: data.agentGreeting,
        agentAvatarUrl, supportEmail: data.supportEmail,
      },
    });

  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    if (!writing && error instanceof HttpUrlValidationError) return actionFailure('ERR_API_011');
    if (error instanceof Prisma.PrismaClientValidationError) return actionFailure('ERR_API_001');
    const definite = error !== null && typeof error === 'object' && 'code' in error && ['P2002', 'P2025'].includes(String(error.code));
    if (definite) {
      createLogger('event-settings-actions').warn('AI settings save refused', { code: error.code === 'P2025' ? 'ERR_API_002' : 'ERR_API_006', ...settingsErrorContext(error) });
      return settingsWriteFailure(error);
    }
    createLogger('event-settings-actions').error('AI settings save failed', undefined, { stage: writing ? 'write' : 'prepare', code: writing ? 'ERR_DB_001' : 'ERR_API_004', ...settingsErrorContext(error) });
    return !writing ? actionFailure('ERR_API_007') : { ok: false, error: SETTINGS_UNCERTAIN };
  }
  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return { ok: true, data: null };
}
