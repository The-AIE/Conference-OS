/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import type { DiscordTrigger } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  sendDiscordMessage,
  normalizeDiscordWebhookUrl,
  type DiscordMessageInput,
  type SendDiscordResult,
} from '@/lib/integrations/discord';
import { reachedTicketMilestones } from '@/lib/integrations/slack-notifications';
import { openSecret, SECRET_AAD } from '@/lib/secrets-encryption';
import { logError } from '@/lib/logger';

const CONFIRMED_REGISTRATION_STATUSES = [
  'GROUP_RESERVED',
  'CONFIRMED',
  'CHECKED_IN',
] as const;

interface DeliveryClaimStore {
  create(input: {
    eventId: string;
    integrationId: string;
    trigger: DiscordTrigger;
    idempotencyKey: string;
    claimedAt: Date;
  }): Promise<{ id: string }>;
  reclaimFailed(input: {
    eventId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }): Promise<number>;
  findId(input: {
    eventId: string;
    idempotencyKey: string;
  }): Promise<string | null>;
}

export type DiscordDeliveryClaim =
  | { claimed: true; deliveryId: string; retry: boolean }
  | { claimed: false; duplicate: true };

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'P2002'
  );
}

/**
 * Create is protected by @@unique([eventId, idempotencyKey]). A provider
 * rejection is stored as FAILED; a later producer retry may atomically reclaim
 * only that state. SENT and in-flight PENDING rows can never be reclaimed.
 */
export async function claimDiscordDelivery(
  store: DeliveryClaimStore,
  input: {
    eventId: string;
    integrationId: string;
    trigger: DiscordTrigger;
    idempotencyKey: string;
    claimedAt?: Date;
  }
): Promise<DiscordDeliveryClaim> {
  const claimedAt = input.claimedAt ?? new Date();
  try {
    const delivery = await store.create({ ...input, claimedAt });
    return { claimed: true, deliveryId: delivery.id, retry: false };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const reclaimed = await store.reclaimFailed({
    eventId: input.eventId,
    idempotencyKey: input.idempotencyKey,
    claimedAt,
  });
  if (reclaimed !== 1) return { claimed: false, duplicate: true };

  const deliveryId = await store.findId({
    eventId: input.eventId,
    idempotencyKey: input.idempotencyKey,
  });
  if (!deliveryId) throw new Error('Reclaimed Discord delivery was not found');
  return { claimed: true, deliveryId, retry: true };
}

const prismaClaimStore: DeliveryClaimStore = {
  async create(input) {
    return prisma.discordDelivery.create({
      data: {
        eventId: input.eventId,
        integrationId: input.integrationId,
        trigger: input.trigger,
        idempotencyKey: input.idempotencyKey,
        claimedAt: input.claimedAt,
      },
      select: { id: true },
    });
  },
  async reclaimFailed(input) {
    const result = await prisma.discordDelivery.updateMany({
      where: {
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        attempts: { increment: 1 },
        claimedAt: input.claimedAt,
        sentAt: null,
        lastError: null,
      },
    });
    return result.count;
  },
  async findId(input) {
    const delivery = await prisma.discordDelivery.findUnique({
      where: {
        eventId_idempotencyKey: {
          eventId: input.eventId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    return delivery?.id ?? null;
  },
};

interface DeliverDiscordEventInput {
  eventId: string;
  trigger: DiscordTrigger;
  idempotencyKey: string;
  message: DiscordMessageInput;
}

export async function deliverDiscordEvent(
  input: DeliverDiscordEventInput
): Promise<SendDiscordResult & { duplicate?: boolean }> {
  try {
    const integration = await prisma.discordIntegration.findUnique({
      where: { eventId: input.eventId },
      select: {
        id: true,
        webhookUrl: true,
        enabled: true,
        triggers: true,
      },
    });

    if (
      !integration ||
      !integration.enabled ||
      !integration.triggers.includes(input.trigger)
    ) {
      return {
        success: false,
        skipped: true,
        error: 'Discord trigger is not configured',
      };
    }

    const claim = await claimDiscordDelivery(prismaClaimStore, {
      eventId: input.eventId,
      integrationId: integration.id,
      trigger: input.trigger,
      idempotencyKey: input.idempotencyKey,
    });
    if (!claim.claimed) {
      return { success: false, skipped: true, duplicate: true };
    }

    let webhookUrl: string | null;
    try {
      webhookUrl = openSecret(
        integration.webhookUrl,
        SECRET_AAD.DISCORD_WEBHOOK_URL
      );
    } catch {
      const error = 'Stored Discord webhook could not be decrypted';
      await prisma.discordDelivery.updateMany({
        where: { id: claim.deliveryId, status: 'PENDING' },
        data: { status: 'FAILED', sentAt: null, lastError: error },
      });
      return { success: false, error };
    }

    const canSend = Boolean(webhookUrl && normalizeDiscordWebhookUrl(webhookUrl));
    const result = await sendDiscordMessage({
      webhookUrl,
      message: input.message,
    });
    // A request without a response may already have reached the provider.
    // Keep its claim PENDING so producer replay cannot send it again.
    if (canSend && !result.success && result.status === undefined) return result;
    const status = result.success ? 'SENT' : 'FAILED';
    const error = result.success
      ? null
      : (result.error ?? 'Discord delivery failed').slice(0, 200);
    await prisma.discordDelivery.updateMany({
      where: { id: claim.deliveryId, status: 'PENDING' },
      data: {
        status,
        sentAt: result.success ? new Date() : null,
        lastError: error,
      },
    });
    return result;
  } catch {
    // The domain mutation has already committed before this helper is called.
    // Integration bookkeeping must never turn that success into a failure.
    return { success: false, error: 'Discord delivery bookkeeping failed' };
  }
}

export async function notifyDiscordAnnouncement(input: {
  eventId: string;
  eventName: string;
  broadcastId: string;
  subject: string;
  body: string;
  audienceLabel: string;
}): Promise<SendDiscordResult> {
  return deliverDiscordEvent({
    eventId: input.eventId,
    trigger: 'ANNOUNCEMENT',
    idempotencyKey: `announcement:${input.broadcastId}`,
    message: {
      eventName: input.eventName,
      title: input.subject || 'Organizer announcement',
      body: input.body,
      details: [{ label: 'Audience', value: input.audienceLabel }],
    },
  });
}

export async function notifyDiscordCfpSubmission(input: {
  eventId: string;
  eventName: string;
  submissionId: string;
  talkTitle: string;
  talkFormat: string;
}): Promise<SendDiscordResult> {
  return deliverDiscordEvent({
    eventId: input.eventId,
    trigger: 'CFP_SUBMISSION',
    idempotencyKey: `cfp-submission:${input.submissionId}`,
    message: {
      eventName: input.eventName,
      title: 'New CFP submission',
      body: input.talkTitle,
      details: [{ label: 'Format', value: input.talkFormat }],
    },
  });
}

export async function notifyDiscordRegistrationConfirmed(input: {
  eventId: string;
  sourceKey: string;
  registrationCount?: number;
}): Promise<void> {
  const registrationCount = Math.max(
    1,
    Math.floor(input.registrationCount ?? 1)
  );
  try {
    const [event, confirmedCount] = await Promise.all([
      prisma.event.findUnique({
        where: { id: input.eventId },
        select: {
          name: true,
          totalCapacity: true,
          ticketTypes: { select: { quantity: true } },
        },
      }),
      prisma.registration.count({
        where: {
          eventId: input.eventId,
          status: { in: [...CONFIRMED_REGISTRATION_STATUSES] },
        },
      }),
    ]);
    if (!event) return;

    const capacity =
      event.totalCapacity && event.totalCapacity > 0
        ? event.totalCapacity
        : event.ticketTypes.reduce(
            (total, ticketType) => total + Math.max(0, ticketType.quantity),
            0
          );
    const details = [
      { label: 'Confirmed seats', value: String(confirmedCount) },
      ...(capacity > 0
        ? [{ label: 'Capacity', value: String(capacity) }]
        : []),
    ];

    await deliverDiscordEvent({
      eventId: input.eventId,
      trigger: 'NEW_REGISTRATION',
      idempotencyKey: `new-registration:${input.sourceKey}`,
      message: {
        eventName: event.name,
        title: 'New registration',
        body:
          registrationCount === 1
            ? '1 attendee registration was confirmed.'
            : `${registrationCount} attendee registrations were confirmed.`,
        details,
      },
    });

    // Attempt every reached threshold. The event-scoped unique delivery key
    // makes concurrent confirmations race safely: exactly one caller claims
    // each Discord post. Settings seeds already-reached thresholds as SKIPPED,
    // so enabling Discord never backfills historical milestones.
    const milestones = reachedTicketMilestones({
      confirmedCount,
      capacity,
    });
    for (const percentage of milestones) {
      await deliverDiscordEvent({
        eventId: input.eventId,
        trigger: 'TICKET_MILESTONE',
        idempotencyKey: `ticket-milestone:${percentage}`,
        message: {
          eventName: event.name,
          title: 'Ticket milestone reached',
          body: `${percentage}% of ticket capacity is now confirmed.`,
          details,
        },
      });
    }
  } catch (error) {
    // Best-effort side effect after the registration transaction commits.
    // Never rethrows, but the failure must stay observable in telemetry.
    logError('Discord registration/milestone notification failed', error, {
      scope: 'discord-notifications',
      eventId: input.eventId,
    });
  }
}

interface FailedRegistrationRetryDependencies {
  findStatus(input: {
    eventId: string;
    idempotencyKey: string;
  }): Promise<'FAILED' | 'PENDING' | 'SENT' | 'SKIPPED' | null>;
  notify(input: {
    eventId: string;
    sourceKey: string;
    registrationCount?: number;
  }): Promise<void>;
}

/**
 * An exact producer replay may retry a delivery that ConferenceOS already
 * attempted and recorded as FAILED. An absent row means the original domain
 * event happened while Discord was disabled, so replaying it later must not
 * manufacture a historical notification.
 */
export async function retryFailedDiscordRegistrationConfirmation(
  input: {
    eventId: string;
    sourceKey: string;
    registrationCount?: number;
  },
  dependencies?: FailedRegistrationRetryDependencies
): Promise<boolean> {
  try {
    const idempotencyKey = `new-registration:${input.sourceKey}`;
    const status = dependencies
      ? await dependencies.findStatus({
          eventId: input.eventId,
          idempotencyKey,
        })
      : (
          await prisma.discordDelivery.findUnique({
            where: {
              eventId_idempotencyKey: {
                eventId: input.eventId,
                idempotencyKey,
              },
            },
            select: { status: true },
          })
        )?.status ?? null;
    if (status !== 'FAILED') return false;

    if (dependencies) {
      await dependencies.notify(input);
    } else {
      await notifyDiscordRegistrationConfirmed(input);
    }
    return true;
  } catch (error) {
    // Best-effort side effect after the payment transaction committed.
    // Never rethrows, but the failure must stay observable in telemetry.
    logError('Discord registration-confirmation retry failed', error, {
      scope: 'discord-notifications',
      eventId: input.eventId,
      sourceKey: input.sourceKey,
    });
    return false;
  }
}
