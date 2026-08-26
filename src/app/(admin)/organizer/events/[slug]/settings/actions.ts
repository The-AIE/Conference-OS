'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { createLogger } from '@/lib/logger';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
import { revalidatePath } from 'next/cache';
import type {
  DiscordTrigger,
  EspProvider,
  Prisma,
  EventFormat,
  EventStatus,
  EventType,
  EventVisibility,
  SlackTrigger,
} from '@prisma/client';
import { hashEventAccessPassword } from '@/lib/event-access';
import {
  normalizeSlackWebhookUrl,
  sendSlackMessage,
  SLACK_TRIGGERS,
  toSlackSettingsDto,
  type SlackSettingsDto,
} from '@/lib/integrations/slack';
import {
  normalizeDiscordWebhookUrl,
  sendDiscordMessage,
  DISCORD_TRIGGERS,
  toDiscordSettingsDto,
  type DiscordSettingsDto,
} from '@/lib/integrations/discord';
import { reachedTicketMilestones } from '@/lib/integrations/slack-notifications';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { normalizeExternalTicketUrl } from '@/lib/external-ticket';
import { isEventType } from '@/lib/event-type';
import { normalizeAnalyticsId } from '@/lib/analytics-ids';
import { isPlaceholderEmail } from '@/lib/placeholder-contact';
import {
  DEFAULT_VISUAL_TEMPLATE,
  isVisualTemplateId,
  mergeVisualTemplateIntoFeatures,
} from '@/lib/visual-templates';
import {
  resolveTicketRoleFields,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import {
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openSecret,
  sealSecret,
  SECRET_AAD,
} from '@/lib/secrets-encryption';
import {
  customDomainChallengeHostname,
  customDomainTxtRecordValue,
  normalizeCustomDomain,
  verifyCustomDomainDns,
} from '@/lib/custom-domain';
import {
  generateEmbedToken,
  normalizeCidrList,
  normalizeDomainList,
  toEmbedConfigDto,
  type EmbedConfigDto,
} from '@/lib/embed-config';
import {
  assertEventMayPublish,
  findSeededRowsForEvent,
  isSeededPublishBlockedMessage,
  type SeededEventRow,
  type SeedProvenanceDb,
} from '@/lib/seed-provenance';

/**
 * #1193: when event start/end dates change and sessions already exist, the
 * organizer must explicitly choose whether to keep or clear the schedule.
 * Never auto-purge — silent delete is worse than stranded sessions.
 */
export type ScheduleOnDateChange = 'keep' | 'clear';

export type UpdateEventDetailsResult =
  | {
      status: 'updated';
      event: {
        id: string;
        slug: string;
        name: string;
        startDate: Date;
        endDate: Date;
      };
    }
  | {
      status: 'needs_schedule_confirmation';
      sessionCount: number;
    }
  | {
      /**
       * #1425: a blocked-publish decision must be a return value, not a
       * thrown error — Next.js redacts thrown Server Action error messages
       * to a generic string in production, so a client-side check of the
       * message text (`isSeededPublishBlockedMessage`) would never match
       * there. A genuine check failure (the seeded-row query itself
       * throwing) is NOT this case; it stays a thrown error, same as any
       * other unexpected failure, and still blocks the write.
       */
      status: 'needs_seeded_confirmation';
      seededRows: SeededEventRow[];
    };

/** Calendar-day key in UTC — matches the date-only form inputs. */
function calendarDayUtc(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export async function updateEventDetails(
  eventId: string,
  data: {
    name: string;
    slug: string;
    description: string | null;
    startDate: Date;
    endDate: Date;
    status: EventStatus;
    eventFormat: EventFormat;
    eventType: EventType;
    timezone: string;
    bannerUrl: string | null;
    websiteUrl: string | null;
    xHandle: string | null;
    linkedinUrl: string | null;
    hashtag: string | null;
    /** #726: event-wide default for attendee session seat reservations. */
    sessionSignupsEnabled?: boolean;
  },
  options?: {
    /**
     * Required when dates are changing and the event has Session rows.
     * `keep` updates dates only; `clear` deletes all sessions in the same
     * transaction as the date write. Omitted → no write, client must confirm.
     */
    scheduleOnDateChange?: ScheduleOnDateChange;
    /**
     * Required when transitioning to PUBLISHED and the event (or any of
     * its Session / SessionSpeaker / TicketType / Sponsor / FaqItem rows)
     * has a non-null seedBatch. Omitted or any value other than `true`
     * → no write. Never inferred from another flag.
     */
    publishWithSeededRows?: boolean;
  }
): Promise<UpdateEventDetailsResult> {
  const actorId = await requireAdmin();

  const timezone = data.timezone?.trim();
  if (!timezone) {
    throw new Error('Timezone is required');
  }

  if (!isEventType(data.eventType)) {
    throw new Error('Invalid event type');
  }

  if (
    options?.scheduleOnDateChange !== undefined &&
    options.scheduleOnDateChange !== 'keep' &&
    options.scheduleOnDateChange !== 'clear'
  ) {
    throw new Error('Invalid schedule action for date change');
  }

  const validatedData = {
    name: data.name,
    slug: data.slug,
    description: data.description,
    startDate: data.startDate,
    endDate: data.endDate,
    status: data.status,
    eventFormat: data.eventFormat,
    eventType: data.eventType,
    timezone,
    bannerUrl: normalizeOptionalHttpUrl(data.bannerUrl, {
      label: 'Banner URL',
      kind: 'image',
    }),
    websiteUrl: normalizeOptionalHttpUrl(data.websiteUrl, {
      label: 'Event website URL',
    }),
    linkedinUrl: normalizeOptionalHttpUrl(data.linkedinUrl, {
      label: 'LinkedIn URL',
    }),
    xHandle: data.xHandle,
    hashtag: data.hashtag,
    ...(data.sessionSignupsEnabled !== undefined
      ? { sessionSignupsEnabled: data.sessionSignupsEnabled === true }
      : {}),
  };

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
      _count: { select: { sessions: true } },
    },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

  const datesChanging =
    calendarDayUtc(existing.startDate) !== calendarDayUtc(data.startDate) ||
    calendarDayUtc(existing.endDate) !== calendarDayUtc(data.endDate);
  const sessionCount = existing._count.sessions;
  // Only prompt when there is session data at risk — zero sessions stays a
  // silent one-step save (issue #1193 guardrail).
  const needsScheduleConfirmation = datesChanging && sessionCount > 0;

  if (needsScheduleConfirmation && !options?.scheduleOnDateChange) {
    return { status: 'needs_schedule_confirmation', sessionCount };
  }

  // Never honor clear/keep unless confirmation was actually required —
  // prevents a stale client from purging on a no-date-change save.
  const shouldClearSchedule =
    needsScheduleConfirmation && options?.scheduleOnDateChange === 'clear';

  const result = await withSerializableRetry(async (tx) => {
    // #1425: check inside a SERIALIZABLE transaction, against a status read
    // from `tx`, not before it and not under the default Read Committed
    // isolation — checking on the pre-transaction `existing` snapshot (or a
    // Read Committed transaction) leaves a window where a concurrent
    // request can insert a seeded row or race the same PUBLISHED
    // transition past the check. Serializable + this driver's
    // retry-on-conflict (P2034) makes the check and the write atomic
    // instead of merely narrowing the window. Query failure refuses the
    // write (fail closed) — "cannot evaluate" is never treated as "is
    // correct".
    if (data.status === 'PUBLISHED') {
      const current = await tx.event.findUnique({
        where: { id: eventId },
        select: { status: true },
      });
      if (current && current.status !== 'PUBLISHED') {
        try {
          await assertEventMayPublish(tx as unknown as SeedProvenanceDb, eventId, {
            publishWithSeededRows: options?.publishWithSeededRows,
          });
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          // A genuine check failure (the seeded-row query itself throwing)
          // is not this case: it stays a thrown error below, same as any
          // other unexpected failure, and still blocks the write.
          if (!isSeededPublishBlockedMessage(message)) throw cause;
          // Expected outcome, not a failure: return it as a value. Next.js
          // redacts thrown Server Action error messages to a generic
          // string in production, so a client-side check of the message
          // text could never recover the seeded rows there.
          const seededRows = await findSeededRowsForEvent(
            tx as unknown as SeedProvenanceDb,
            eventId
          );
          return { status: 'needs_seeded_confirmation' as const, seededRows };
        }
      }
    }

    if (shouldClearSchedule) {
      // CfpSubmission.session has no onDelete (defaults to Restrict) — null
      // the FK first or session deleteMany fails when any talk is linked.
      // Cascades cover SessionSpeaker, VirtualSession (+ attendees),
      // SessionReview, SessionSignup, WorkshopMaterial, SessionPullQuote,
      // SessionAttendanceEvidence. AttendanceException.sessionId is a plain
      // string (no FK) so orphans are harmless and left alone.
      await tx.cfpSubmission.updateMany({
        where: { eventId, sessionId: { not: null } },
        data: { sessionId: null },
      });
      const deleted = await tx.session.deleteMany({ where: { eventId } });
      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId,
          action: 'event.schedule_purged_on_date_change',
          entityType: 'Event',
          entityId: eventId,
          diff: {
            deletedSessionCount: deleted.count,
            previousStartDate: existing.startDate.toISOString(),
            previousEndDate: existing.endDate.toISOString(),
            newStartDate: data.startDate.toISOString(),
            newEndDate: data.endDate.toISOString(),
          },
        },
      });
    }

    return tx.event.update({
      where: { id: eventId },
      data: validatedData,
    });
  });

  if (result.status === 'needs_seeded_confirmation') {
    return result;
  }
  const updated = result;

  revalidatePath(`/organizer/events/${data.slug}/settings`);
  if (existing.slug !== data.slug) {
    revalidatePath(`/organizer/events/${existing.slug}/settings`);
  }
  if (shouldClearSchedule) {
    revalidatePath(`/organizer/events/${updated.slug}/schedule`);
    revalidatePath(`/events/${updated.slug}`);
  }

  return { status: 'updated', event: updated };
}

export async function updateEventVenue(eventId: string, venueId: string | null) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { venueId },
    include: {
      venue: {
        include: {
          rooms: { where: { isActive: true }, orderBy: { name: 'asc' } },
        },
      },
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createTicketType(
  eventId: string,
  data: {
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    isVendor?: boolean;
    roleKind?: TicketRoleKind;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }
) {
  await requireAdmin();

  const roleFields = resolveTicketRoleFields({
    roleKind: data.roleKind,
    isVendor: data.isVendor,
  });

  const ticketType = await prisma.ticketType.create({
    data: {
      eventId,
      name: data.name,
      description: data.description,
      price: data.price,
      quantity: data.quantity,
      isScholarship: data.isScholarship,
      isComped: data.isComped,
      isVirtual: data.isVirtual,
      isVendor: roleFields.isVendor,
      roleKind: roleFields.roleKind,
      saleStartsAt: data.saleStartsAt,
      saleEndsAt: data.saleEndsAt,
      espTagId: data.espTagId,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return ticketType;
}

export async function updateTicketType(
  ticketTypeId: string,
  data: Partial<{
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    isVendor: boolean;
    roleKind: TicketRoleKind;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }>
) {
  await requireAdmin();

  const roleFields =
    data.roleKind !== undefined || data.isVendor !== undefined
      ? resolveTicketRoleFields({
          roleKind: data.roleKind,
          isVendor: data.isVendor,
        })
      : null;

  const { roleKind: _rk, isVendor: _iv, ...rest } = data;
  const ticketType = await prisma.ticketType.update({
    where: { id: ticketTypeId },
    data: {
      ...rest,
      ...(roleFields
        ? { roleKind: roleFields.roleKind, isVendor: roleFields.isVendor }
        : {}),
    },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  return ticketType;
}

export async function deleteTicketType(ticketTypeId: string) {
  await requireAdmin();

  const ticketType = await prisma.ticketType.delete({
    where: { id: ticketTypeId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  return ticketType;
}

export async function updateEventTicketConfig(
  eventId: string,
  data: {
    totalCapacity: number | null;
    ticketSaleOpen: boolean;
    externalTicketUrl: string | null;
    ticketTransfersEnabled: boolean;
    /**
     * #1399: accepted so a crafted POST cannot 400 on the old field, but
     * never written. Enforcement uses refundTransferDeadlineInstant.
     */
    ticketTransferCutoffAt?: Date | null;
  }
) {
  await requireAdmin();

  let externalTicketUrl: string | null;
  try {
    externalTicketUrl = normalizeExternalTicketUrl(data.externalTicketUrl);
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : 'Invalid external ticket URL'
    );
  }

  // #1399: ticketTransferCutoffAt is inert. Do not persist it even when
  // present on the payload — the form is not a security boundary.
  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      totalCapacity: data.totalCapacity,
      ticketSaleOpen: data.ticketSaleOpen,
      externalTicketUrl,
      ticketTransfersEnabled: data.ticketTransfersEnabled,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath(`/events/${updated.slug}/register`);
  return updated;
}

export async function updateCfpConfig(
  eventId: string,
  data: {
    cfpOpen: boolean;
    cfpCloseDate: Date | null;
    scholarshipOpen: boolean;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      cfpOpen: data.cfpOpen,
      cfpCloseDate: data.cfpCloseDate,
      scholarshipOpen: data.scholarshipOpen,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createTrack(
  eventId: string,
  data: {
    name: string;
    description: string | null;
    color: string | null;
    roomId: string | null;
  }
) {
  await requireAdmin();

  const track = await prisma.track.create({
    data: {
      eventId,
      ...data,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return track;
}

export async function updateTrack(
  trackId: string,
  data: Partial<{
    name: string;
    description: string | null;
    color: string | null;
    roomId: string | null;
  }>
) {
  await requireAdmin();

  const track = await prisma.track.update({
    where: { id: trackId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${track.event.slug}/settings`);
  return track;
}

export async function deleteTrack(trackId: string) {
  await requireAdmin();

  const track = await prisma.track.delete({
    where: { id: trackId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${track.event.slug}/settings`);
  return track;
}

export async function updatePolicies(
  eventId: string,
  data: {
    termsOfService: string | null;
    codeOfConduct: string | null;
    refundPolicy: string | null;
    privacyPolicy: string | null;
    photoPolicy: string | null;
    accessibilityPolicy: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      termsOfService: data.termsOfService,
      codeOfConduct: data.codeOfConduct,
      refundPolicy: data.refundPolicy,
      privacyPolicy: data.privacyPolicy,
      photoPolicy: data.photoPolicy,
      accessibilityPolicy: data.accessibilityPolicy,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createCustomPolicy(
  eventId: string,
  data: {
    title: string;
    body: string;
    isPublished: boolean;
    displayOrder: number;
  }
) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.create({
    data: {
      eventId,
      ...data,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return policy;
}

export async function updateCustomPolicy(
  policyId: string,
  data: Partial<{
    title: string;
    body: string;
    isPublished: boolean;
    displayOrder: number;
  }>
) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.update({
    where: { id: policyId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return policy;
}

export async function deleteCustomPolicy(policyId: string) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.delete({
    where: { id: policyId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return policy;
}

/**
 * @deprecated (#658) ESP binding is deployment-wide on SiteIntegrationSettings.
 * Rejects writes so stale clients cannot mutate deprecated Event columns.
 */
export async function updateEspIntegration(
  _eventId: string,
  _data: {
    espProvider: EspProvider | null;
    espListId: string | null;
    espEnabled: boolean;
  },
): Promise<never> {
  await requireAdmin();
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
  await requireAdmin();

  if (!eventId || !Array.isArray(data.triggers)) {
    return { success: false, error: 'Invalid Slack configuration' };
  }
  const triggers = [...new Set(data.triggers)].filter(
    (trigger): trigger is SlackTrigger =>
      SLACK_TRIGGERS.includes(trigger as (typeof SLACK_TRIGGERS)[number])
  );
  if (triggers.length !== data.triggers.length) {
    return { success: false, error: 'Choose valid Slack notification triggers' };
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
  if (!event) return { success: false, error: 'Event not found' };

  const existing = await prisma.slackIntegration.findUnique({
    where: { eventId },
    select: { webhookUrl: true },
  });
  const suppliedUrl = data.webhookUrl?.trim() ?? '';

  // Persist AES-256-GCM ciphertext when SECRETS_ENCRYPTION_KEY is set (#502).
  // Re-saving without a new URL keeps the existing sealed value; opportunistic
  // upgrade seals legacy plaintext rows when the key is configured.
  let webhookUrlAtRest: string | null = null;
  if (suppliedUrl) {
    const normalized = normalizeSlackWebhookUrl(suppliedUrl);
    if (!normalized) {
      return {
        success: false,
        error:
          'Enter a valid Slack Incoming Webhook URL before saving this integration',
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
        'Enter a valid Slack Incoming Webhook URL before saving this integration',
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
): Promise<{ success: boolean; skipped?: boolean; error?: string }> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      name: true,
      slackIntegration: { select: { webhookUrl: true } },
    },
  });
  if (!event) return { success: false, error: 'Event not found' };

  let webhookUrl: string | null = null;
  try {
    webhookUrl = openSecret(
      event.slackIntegration?.webhookUrl,
      SECRET_AAD.SLACK_WEBHOOK_URL
    );
  } catch {
    return {
      success: false,
      error: 'Stored Slack webhook could not be decrypted',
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
  await requireAdmin();

  if (!eventId || !Array.isArray(data.triggers)) {
    return { success: false, error: 'Invalid Discord configuration' };
  }
  const triggers = [...new Set(data.triggers)].filter(
    (trigger): trigger is DiscordTrigger =>
      DISCORD_TRIGGERS.includes(trigger as (typeof DISCORD_TRIGGERS)[number])
  );
  if (triggers.length !== data.triggers.length) {
    return {
      success: false,
      error: 'Choose valid Discord notification triggers',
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
  if (!event) return { success: false, error: 'Event not found' };

  const existing = await prisma.discordIntegration.findUnique({
    where: { eventId },
    select: { webhookUrl: true },
  });
  const suppliedUrl = data.webhookUrl?.trim() ?? '';

  // Persist AES-256-GCM ciphertext when SECRETS_ENCRYPTION_KEY is set (#502).
  // Re-saving without a new URL keeps the existing sealed value; opportunistic
  // upgrade seals legacy plaintext rows when the key is configured.
  let webhookUrlAtRest: string | null = null;
  if (suppliedUrl) {
    const normalized = normalizeDiscordWebhookUrl(suppliedUrl);
    if (!normalized) {
      return {
        success: false,
        error:
          'Enter a valid Discord Incoming Webhook URL before saving this integration',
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
        'Enter a valid Discord Incoming Webhook URL before saving this integration',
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
): Promise<{ success: boolean; skipped?: boolean; error?: string }> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      name: true,
      discordIntegration: { select: { webhookUrl: true } },
    },
  });
  if (!event) return { success: false, error: 'Event not found' };

  let webhookUrl: string | null = null;
  try {
    webhookUrl = openSecret(
      event.discordIntegration?.webhookUrl,
      SECRET_AAD.DISCORD_WEBHOOK_URL
    );
  } catch {
    return {
      success: false,
      error: 'Stored Discord webhook could not be decrypted',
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
) {
  await requireAdmin();

  if (data.supportEmail && isPlaceholderEmail(data.supportEmail)) {
    throw new Error(
      'Support email looks like a placeholder (example.com / .example / demo@…). Use a real address or leave blank.'
    );
  }

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      agentEnabled: data.agentEnabled,
      agentName: data.agentName,
      agentContext: data.agentContext,
      agentGreeting: data.agentGreeting,
      agentAvatarUrl: normalizeOptionalHttpUrl(data.agentAvatarUrl, {
        label: 'Agent avatar URL',
        kind: 'image',
      }),
      supportEmail: data.supportEmail,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function deleteEvent(eventId: string) {
  await requireAdmin();

  // Collect every attachment's fileKey across every task under every
  // project under this event BEFORE the cascade removes those rows, so the
  // provider-side files can be cleaned up too (#972 round 3 review,
  // BLOCKER — this was the exact orphan risk `deleteTaskAction` already
  // fixed in round 2, just unhandled here). ProjectTaskAttachment ->
  // ProjectTask carries `eventId` directly (see prisma/schema.prisma), so a
  // single join covers every project/task under the event without walking
  // Project rows individually.
  //
  // Read-then-delete inside ONE SERIALIZABLE transaction, same pattern as
  // `deleteTaskAction`: a plain pre-read followed by a separate delete
  // would leave a window where an in-flight UploadThing callback (also
  // SERIALIZABLE — src/app/api/uploadthing/core.ts) could insert a new
  // attachment row after the read but before the event delete's cascade
  // removed it, orphaning that file's provider copy forever with no record
  // of its key. Postgres SSI detects the read-write conflict and aborts one
  // side for retry, so the key list this transaction commits with is
  // always the true, final set.
  //
  // #972 round 10 review, HIGH finding: this transaction has no explicit
  // `timeout`, so it inherited Prisma's 5000ms interactive-transaction
  // default. `tx.event.delete` here fires the FULL cascade delete for the
  // event — every Project, ProjectTask, ProjectTaskNote,
  // ProjectTaskAttachment row, plus every other `onDelete: Cascade` child
  // table reachable from Event (prisma/schema.prisma) — all inside this one
  // transaction. A sufficiently populated event (many projects/tasks/
  // attachments/notes) can take longer than 5s to cascade, and once it does,
  // the transaction ALWAYS times out and rolls back: the event becomes
  // permanently undeletable with no path to success short of manually
  // deleting rows out from under it first. `timeout: 30_000` (30s) is a
  // deliberately generous but bounded ceiling — six times Prisma's default,
  // enough headroom for a "large but not absurd" event's full cascade
  // (hundreds to low thousands of rows across a handful of child tables),
  // while still failing loudly (rather than hanging indefinitely) if
  // something is genuinely stuck (e.g. lock contention). `maxWait` is left
  // at Prisma's default (2000ms) — this transaction's actual expense is
  // cascade-delete row count, not waiting for a pool connection, so widening
  // that knob would not help and would only delay surfacing a real pool-
  // exhaustion problem.
  const fileKeys = await withSerializableRetry(
    async (tx) => {
      const attachments = await tx.projectTaskAttachment.findMany({
        where: { task: { eventId } },
        select: { fileKey: true },
      });
      await tx.event.delete({ where: { id: eventId } });
      return attachments.map((a) => a.fileKey);
    },
    { timeout: 30_000 }
  );

  // Attachment rows were cascade-deleted with the event; delete the
  // provider copies too. Best-effort with logged failure (never blocks the
  // event delete, which has already committed) — see uploadthing-cleanup.ts.
  await deleteUploadThingFiles(fileKeys).catch(() => undefined);

  revalidatePath('/organizer/events');
}

export async function updateBranding(
  eventId: string,
  data: {
    logoUrl: string | null;
    themePrimaryColor: string | null;
    themeAccentColor: string | null;
    themeDarkBg: string | null;
    themeFont: string | null;
    themeButtonStyle: string | null;
    /** #661: Orbit | Broadside — stored on Event.features.visual_template. */
    visualTemplate?: 'orbit' | 'broadside';
  }
) {
  await requireAdmin();

  // Logo may be a site-relative path (seeded /events/.../logo.svg) or HTTPS CDN.
  // Favicon is derived from logoUrl at request time (#746) — no separate field.
  const logoParsed = (() => {
    const raw = data.logoUrl?.trim() ?? '';
    if (!raw) return null;
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    return normalizeOptionalHttpUrl(raw, {
      label: 'Event logo URL',
      kind: 'image',
    });
  })();

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: { features: true },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

  const template = isVisualTemplateId(data.visualTemplate)
    ? data.visualTemplate
    : DEFAULT_VISUAL_TEMPLATE;
  const features = mergeVisualTemplateIntoFeatures(
    existing.features,
    template
  ) as Prisma.InputJsonValue;

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      themePrimaryColor: data.themePrimaryColor,
      themeAccentColor: data.themeAccentColor,
      themeDarkBg: data.themeDarkBg,
      themeFont: data.themeFont,
      themeButtonStyle: data.themeButtonStyle,
      logoUrl: logoParsed,
      features,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath(`/${updated.slug}`);
  revalidatePath(`/api/public/brand`);
  return updated;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * #1213 / #1267: optimistic-concurrency failure when another tab/request
 * advanced EventPageConfig.updatedAt between the client's read and this write.
 * Same family of updateMany-with-guard as booth device bind / project-task
 * reminder claims — surface the conflict rather than silently overwriting.
 * Not exported: "use server" modules may only export async functions.
 */
const EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE =
  'Public page sections were updated elsewhere. Reload and try again.';

export type EventPageConfigUpdateInput = {
  sections: Array<{ key: string; visible: boolean }>;
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  accentColor: string | null;
  /**
   * #917: per-event sizzle reel. Stored on Event (not EventPageConfig) so the
   * public page can omit the section when empty. Optional on the wire so older
   * callers that only touch page-config fields leave existing sizzle values
   * alone; when present (including null), Event is updated.
   */
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
  /**
   * ISO timestamp of `EventPageConfig.updatedAt` the client last observed, or
   * `null` when no config row exists yet. Required for concurrency control.
   */
  expectedUpdatedAt: string | null;
};

export type EventPageSectionDto = {
  sectionKey: string;
  position: number;
  isVisible: boolean;
};

export type EventPageSectionsWriteResult = {
  sections: EventPageSectionDto[];
  /** ISO of EventPageConfig.updatedAt after this write — next OCC token. */
  configUpdatedAt: string;
};

function parseExpectedUpdatedAt(value: string | null): Date | null {
  if (value == null) return null;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('expectedUpdatedAt must be an ISO timestamp or null.');
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('expectedUpdatedAt must be an ISO timestamp or null.');
  }
  return parsed;
}

function sameInstant(a: Date | null | undefined, b: Date | null): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.getTime() === b.getTime();
}

type OrderedSectionEntry = { key: string; visible: boolean };

type EventPageConfigFieldData = {
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  accentColor: string | null;
};

type EventSizzleFieldData = {
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
};

/**
 * Atomically dual-write canonical EventPageSection rows + legacy
 * EventPageConfig.sections JSON under an updatedAt optimistic-concurrency
 * guard. One transaction covers both stores so they cannot diverge; a stale
 * expectedUpdatedAt fails with EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE rather
 * than clobbering a newer reorder/visibility mutation.
 */
async function writeEventPageSectionsAtomically(args: {
  eventId: string;
  orderedSections: OrderedSectionEntry[];
  expectedUpdatedAt: Date | null;
  configFields?: EventPageConfigFieldData;
  /** Event-owned fields that must commit or roll back with the page config. */
  eventFields?: EventSizzleFieldData;
}): Promise<{
  config: {
    id: string;
    eventId: string;
    sections: unknown;
    heroHeadline: string | null;
    heroSubhead: string | null;
    heroCtaLabel: string | null;
    heroCtaHref: string | null;
    aboutBody: string | null;
    logoUrl: string | null;
    heroImageUrl: string | null;
    accentColor: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  sections: EventPageSectionDto[];
  configUpdatedAt: string;
}> {
  const sectionRows = args.orderedSections.map((entry, index) => ({
    eventId: args.eventId,
    sectionKey: entry.key,
    position: index,
    isVisible: entry.visible !== false,
  }));
  const sectionDtos: EventPageSectionDto[] = args.orderedSections.map(
    (entry, index) => ({
      sectionKey: entry.key,
      position: index,
      isVisible: entry.visible !== false,
    })
  );

  return prisma.$transaction(async (tx) => {
    const existing = await tx.eventPageConfig.findUnique({
      where: { eventId: args.eventId },
      select: { updatedAt: true },
    });

    if (!sameInstant(existing?.updatedAt ?? null, args.expectedUpdatedAt)) {
      throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    }

    // Canonical rows + legacy JSON in the same transaction.
    await tx.eventPageSection.deleteMany({ where: { eventId: args.eventId } });
    await tx.eventPageSection.createMany({ data: sectionRows });

    let config: {
      id: string;
      eventId: string;
      sections: unknown;
      heroHeadline: string | null;
      heroSubhead: string | null;
      heroCtaLabel: string | null;
      heroCtaHref: string | null;
      aboutBody: string | null;
      logoUrl: string | null;
      heroImageUrl: string | null;
      accentColor: string | null;
      createdAt: Date;
      updatedAt: Date;
    };

    if (existing) {
      // Conditional updateMany: fails if another writer advanced updatedAt
      // after our findUnique above (second line of defence inside the tx).
      const updated = await tx.eventPageConfig.updateMany({
        where: {
          eventId: args.eventId,
          updatedAt: existing.updatedAt,
        },
        data: {
          sections: args.orderedSections,
          ...(args.configFields ?? {}),
        },
      });
      if (updated.count !== 1) {
        throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
      }
      config = await tx.eventPageConfig.findUniqueOrThrow({
        where: { eventId: args.eventId },
      });
    } else {
      try {
        config = await tx.eventPageConfig.create({
          data: {
            eventId: args.eventId,
            sections: args.orderedSections,
            ...(args.configFields ?? {}),
          },
        });
      } catch (error) {
        // Concurrent first-create: unique on eventId — treat as conflict.
        const code =
          error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code === 'P2002') {
          throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
        }
        throw error;
      }
    }

    if (args.eventFields && Object.keys(args.eventFields).length > 0) {
      await tx.event.update({
        where: { id: args.eventId },
        data: args.eventFields,
      });
    }

    return {
      config,
      sections: sectionDtos,
      configUpdatedAt: config.updatedAt.toISOString(),
    };
  });
}

/**
 * Normalize an optional public media URL: empty → null; site-relative path
 * (`/events/…/sizzle.mp4`) kept as-is (seeded assets); absolute HTTPS
 * normalized via the shared SSRF-safe helper. Matches Organization sizzle
 * field rules so `/events/ai-space-jam/sizzle.mp4` is saveable.
 */
function normalizeOptionalUrlOrSitePath(
  value: string | null | undefined,
  label: string,
  kind: 'link' | 'image' = 'link'
): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a web address or site path.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (trimmed.length > 2048) {
      throw new Error(
        `${label} must be 2,048 characters or fewer.`
      );
    }
    if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
      throw new Error(
        `${label} cannot contain whitespace or control characters.`
      );
    }
    // WHATWG URLs treat backslashes as path separators. A value such as
    // `/\\evil.example/video.mp4` resolves to an external host in browsers,
    // so it is not a safe site-relative asset path.
    if (trimmed.includes('\\')) {
      throw new Error(`${label} cannot contain backslashes.`);
    }
    return trimmed;
  }
  return normalizeOptionalHttpUrl(trimmed, { label, kind });
}

/**
 * Upsert the per-event public landing page configuration (#318 / #1213).
 * One EventPageConfig row per event; section order/visibility also written as
 * EventPageSection rows (canonical) in the same transaction. Requires admin.
 * Rejects stale writes via expectedUpdatedAt (#1267).
 *
 * #917: when sizzleVideoUrl / sizzlePosterUrl are present on the input, also
 * updates Event (fields live on Event, not EventPageConfig). Omitted keys
 * leave existing Event sizzle values unchanged.
 */
export async function updateEventPageConfig(
  eventId: string,
  data: EventPageConfigUpdateInput
) {
  await requireAdmin();

  const expectedUpdatedAt = parseExpectedUpdatedAt(data.expectedUpdatedAt);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, eventType: true },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const { parseSectionConfig } = await import('@/lib/event-page-config');
  // Normalize through the pure parser: unknown keys drop; missing defaults append.
  const orderedSections = parseSectionConfig(
    Array.isArray(data.sections) ? data.sections : null,
    event.eventType
  );

  const accentColor = data.accentColor?.trim() || null;
  if (accentColor && !HEX_COLOR_RE.test(accentColor)) {
    throw new Error('Accent color must be a hex value like #ef8b39');
  }

  const emptyToNull = (value: string | null | undefined) => {
    if (value == null) return null;
    const t = value.trim();
    return t.length > 0 ? t : null;
  };

  // Relative paths (e.g. /events/slug/register) are valid CTA targets.
  let heroCtaHref = emptyToNull(data.heroCtaHref);
  if (heroCtaHref && !heroCtaHref.startsWith('/')) {
    heroCtaHref = normalizeOptionalHttpUrl(heroCtaHref, {
      label: 'Hero CTA URL',
    });
  }

  const logoUrl = normalizeOptionalHttpUrl(emptyToNull(data.logoUrl), {
    label: 'Public page logo URL',
    kind: 'image',
  });
  const heroImageUrl = normalizeOptionalHttpUrl(emptyToNull(data.heroImageUrl), {
    label: 'Hero image URL',
    kind: 'image',
  });

  // #917: only touch Event sizzle columns the client actually sent.
  const sizzleUpdate: {
    sizzleVideoUrl?: string | null;
    sizzlePosterUrl?: string | null;
  } = {};
  if (data.sizzleVideoUrl !== undefined) {
    sizzleUpdate.sizzleVideoUrl = normalizeOptionalUrlOrSitePath(
      data.sizzleVideoUrl,
      'Sizzle reel URL',
      'image'
    );
  }
  if (data.sizzlePosterUrl !== undefined) {
    sizzleUpdate.sizzlePosterUrl = normalizeOptionalUrlOrSitePath(
      data.sizzlePosterUrl,
      'Sizzle poster URL',
      'image'
    );
  }

  const { config } = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections,
    expectedUpdatedAt,
    configFields: {
      heroHeadline: emptyToNull(data.heroHeadline),
      heroSubhead: emptyToNull(data.heroSubhead),
      heroCtaLabel: emptyToNull(data.heroCtaLabel),
      heroCtaHref,
      aboutBody: emptyToNull(data.aboutBody),
      logoUrl,
      heroImageUrl,
      accentColor,
    },
    eventFields: sizzleUpdate,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);
  return config;
}

/**
 * Reorder public landing sections for an event (#1213).
 * `orderedKeys` is the full list of known section keys in the desired order.
 * Unknown keys are rejected. Materializes rows from defaults/JSON if none exist.
 * Requires admin (same gate as neighbouring settings actions).
 * Visibility is re-read inside the write transaction; expectedUpdatedAt closes
 * the multi-tab stale-write window (#1267).
 */
export async function reorderEventPageSections(
  eventId: string,
  orderedKeys: string[],
  expectedUpdatedAt: string | null
): Promise<EventPageSectionsWriteResult> {
  await requireAdmin();

  const expected = parseExpectedUpdatedAt(expectedUpdatedAt);

  if (!Array.isArray(orderedKeys) || orderedKeys.length === 0) {
    throw new Error('orderedKeys is required.');
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      eventType: true,
      pageConfig: { select: { sections: true, updatedAt: true } },
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
    },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const {
    parseSectionConfig,
    resolveSectionEntries,
    EVENT_PAGE_SECTION_KEYS,
  } = await import('@/lib/event-page-config');

  const knownKeySet = new Set<string>(EVENT_PAGE_SECTION_KEYS);
  const uniqueOrdered = new Set(orderedKeys);
  if (
    orderedKeys.length !== EVENT_PAGE_SECTION_KEYS.length ||
    uniqueOrdered.size !== orderedKeys.length ||
    orderedKeys.some((key) => !knownKeySet.has(key))
  ) {
    throw new Error(
      'orderedKeys must list every known public-page section key exactly once.'
    );
  }

  // Cheap pre-check so we fail before building the write payload; the
  // transaction re-checks under the updateMany guard.
  if (
    !sameInstant(event.pageConfig?.updatedAt ?? null, expected)
  ) {
    throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
  }

  const current = resolveSectionEntries(
    event.pageSections,
    event.pageConfig?.sections ?? null,
    event.eventType
  );
  const visibility = new Map(current.map((e) => [e.key, e.visible] as const));
  const orderedSections = orderedKeys.map((key) => ({
    key,
    visible:
      visibility.get(key as (typeof EVENT_PAGE_SECTION_KEYS)[number]) !== false,
  }));

  const normalized = parseSectionConfig(orderedSections, event.eventType);
  const written = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections: normalized,
    expectedUpdatedAt: expected,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);

  return {
    sections: written.sections,
    configUpdatedAt: written.configUpdatedAt,
  };
}

/**
 * Toggle visibility of one public landing section (#1213). Materializes the
 * full section set if no rows exist yet. Unknown keys are rejected.
 * Requires admin (same gate as neighbouring settings actions).
 * expectedUpdatedAt closes the multi-tab stale-write window (#1267).
 */
export async function setEventPageSectionVisibility(
  eventId: string,
  sectionKey: string,
  isVisible: boolean,
  expectedUpdatedAt: string | null
): Promise<EventPageSectionsWriteResult> {
  await requireAdmin();

  const expected = parseExpectedUpdatedAt(expectedUpdatedAt);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      eventType: true,
      pageConfig: { select: { sections: true, updatedAt: true } },
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
    },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const {
    parseSectionConfig,
    resolveSectionEntries,
    EVENT_PAGE_SECTION_KEYS,
  } = await import('@/lib/event-page-config');

  const knownKeySet = new Set<string>(EVENT_PAGE_SECTION_KEYS);
  if (typeof sectionKey !== 'string' || !knownKeySet.has(sectionKey)) {
    throw new Error('Unknown public-page section key.');
  }
  if (typeof isVisible !== 'boolean') {
    throw new Error('isVisible must be a boolean.');
  }

  if (
    !sameInstant(event.pageConfig?.updatedAt ?? null, expected)
  ) {
    throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
  }

  const current = resolveSectionEntries(
    event.pageSections,
    event.pageConfig?.sections ?? null,
    event.eventType
  );
  const orderedSections = current.map((entry) =>
    entry.key === sectionKey
      ? { key: entry.key, visible: isVisible }
      : { key: entry.key, visible: entry.visible }
  );
  const normalized = parseSectionConfig(orderedSections, event.eventType);

  const written = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections: normalized,
    expectedUpdatedAt: expected,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);

  return {
    sections: written.sections,
    configUpdatedAt: written.configUpdatedAt,
  };
}

// ─── ATTENDEE ORGANIZATIONS (#322) ───────────────────────────
// Curated logos for the public event hero marquee. Empty list → marquee
// omitted on the public page (never placeholder content).

export type AttendeeOrganizationDto = {
  id: string;
  name: string;
  logoUrl: string | null;
  displayOrder: number;
};

function revalidateEventPublicSurfaces(slug: string) {
  revalidatePath(`/organizer/events/${slug}/settings`);
  revalidatePath(`/events/${slug}`);
}

export async function createAttendeeOrganization(
  eventId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const name = data.name?.trim() ?? '';
  if (!name) throw new Error('Organization name is required.');
  if (name.length > 200) throw new Error('Organization name is too long.');

  const logoUrl = normalizeOptionalHttpUrl(data.logoUrl?.trim() || null, {
    label: 'Organization logo URL',
    kind: 'image',
  });

  const maxOrder = await prisma.eventAttendeeOrganization.aggregate({
    where: { eventId: event.id },
    _max: { displayOrder: true },
  });
  const displayOrder = (maxOrder._max.displayOrder ?? -1) + 1;

  const row = await prisma.eventAttendeeOrganization.create({
    data: {
      eventId: event.id,
      name,
      logoUrl,
      displayOrder,
    },
  });

  revalidateEventPublicSurfaces(event.slug);
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logoUrl,
    displayOrder: row.displayOrder,
  };
}

export async function updateAttendeeOrganization(
  eventId: string,
  orgId: string,
  data: { name: string; logoUrl: string | null }
): Promise<AttendeeOrganizationDto> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
  });
  if (!existing) throw new Error('Organization not found.');

  const name = data.name?.trim() ?? '';
  if (!name) throw new Error('Organization name is required.');
  if (name.length > 200) throw new Error('Organization name is too long.');

  const logoUrl = normalizeOptionalHttpUrl(data.logoUrl?.trim() || null, {
    label: 'Organization logo URL',
    kind: 'image',
  });

  const row = await prisma.eventAttendeeOrganization.update({
    where: { id: orgId },
    data: { name, logoUrl },
  });

  revalidateEventPublicSurfaces(event.slug);
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logoUrl,
    displayOrder: row.displayOrder,
  };
}

export async function deleteAttendeeOrganization(
  eventId: string,
  orgId: string
): Promise<void> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  const existing = await prisma.eventAttendeeOrganization.findFirst({
    where: { id: orgId, eventId: event.id },
    select: { id: true },
  });
  if (!existing) throw new Error('Organization not found.');

  await prisma.eventAttendeeOrganization.delete({ where: { id: orgId } });
  revalidateEventPublicSurfaces(event.slug);
}

/**
 * Reorder attendee organizations. `orderedIds` is the full id list in the
 * desired display order (0-based displayOrder assigned by index).
 */
export async function reorderAttendeeOrganizations(
  eventId: string,
  orderedIds: string[]
): Promise<void> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) throw new Error('Event not found');

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new Error('orderedIds is required.');
  }

  const existing = await prisma.eventAttendeeOrganization.findMany({
    where: { eventId: event.id },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((r) => r.id));
  // #322 round-1 fix (Codex MEDIUM): the length + membership checks alone
  // let a forged payload like [A, A] (missing B) sneak through when the
  // event has exactly {A, B} — same length, every id is a member — and
  // double-update A while leaving B's displayOrder stale/desynced. Require
  // orderedIds to also be internally unique (an exact-set match, not just a
  // same-size/all-members match).
  const uniqueOrderedIds = new Set(orderedIds);
  if (
    orderedIds.length !== existingIds.size ||
    uniqueOrderedIds.size !== orderedIds.length ||
    orderedIds.some((id) => !existingIds.has(id))
  ) {
    throw new Error('orderedIds must list every organization for this event.');
  }

  await prisma.$transaction(
    orderedIds.map((id, index) =>
      prisma.eventAttendeeOrganization.update({
        where: { id },
        data: { displayOrder: index },
      })
    )
  );

  revalidateEventPublicSurfaces(event.slug);
}

export async function updateTracking(
  eventId: string,
  data: {
    gaMeasurementId: string | null;
    metaPixelId: string | null;
    linkedinPartnerId: string | null;
    customHeadScripts: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      // Analytics ids reach inline script bodies on public event pages, so
      // only vendor-shaped values are persisted (see @/lib/analytics-ids).
      gaMeasurementId: normalizeAnalyticsId(
        "gaMeasurementId",
        data.gaMeasurementId
      ),
      metaPixelId: normalizeAnalyticsId("metaPixelId", data.metaPixelId),
      linkedinPartnerId: normalizeAnalyticsId(
        "linkedinPartnerId",
        data.linkedinPartnerId
      ),
      customHeadScripts: data.customHeadScripts,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/${updated.slug}`);
  return updated;
}

// ─── KNOWLEDGE BASE (FAQ) ──────────────────────────────────
// These items are the editable knowledge the AI support agent draws on, and
// they also power any public FAQ list. Only published items reach the agent.

export async function createFaqItem(
  eventId: string,
  data: {
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }
) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.create({
    data: { eventId, ...data },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return faqItem;
}

export async function updateFaqItem(
  faqItemId: string,
  data: Partial<{
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }>
) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.update({
    where: { id: faqItemId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}

export async function deleteFaqItem(faqItemId: string) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.delete({
    where: { id: faqItemId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}

/**
 * #1464: best-effort expire+cancel of open single-ticket checkout sessions
 * when demo mode turns on. Group-order seats are excluded (see #1569).
 *
 * Cancel each registration BEFORE expiring its Stripe session, and only
 * expire when the cancel actually took effect (round-4 review finding):
 * re-checking demoMode at write time (not the value this call started
 * with) stops a concurrent toggle-OFF from cancelling a registration
 * that is legitimately PENDING again, but the two calls are still
 * separate requests — doing the DB transition FIRST and gating the
 * Stripe call on its result means a toggle-OFF that lands between the
 * findMany and here leaves BOTH the registration PENDING and its
 * checkout session untouched, instead of leaving the registration
 * correctly PENDING but its still-valid session irreversibly expired.
 *
 * Not exported: "use server" modules may only export async functions, and
 * this is an internal step of updateDemoMode, not an action.
 */
async function sweepOpenDemoCheckoutSessions(eventId: string) {
  const pending = await prisma.registration.findMany({
    where: {
      eventId,
      status: 'PENDING',
      stripeCheckoutSessionId: { not: null },
      groupSeat: null,
    },
    select: {
      id: true,
      stripeCheckoutSessionId: true,
    },
  });

  for (const registration of pending) {
    const sessionId = registration.stripeCheckoutSessionId;
    if (!sessionId) continue;
    const cancelled = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        status: 'PENDING',
        event: { demoMode: true },
      },
      data: { status: 'CANCELLED' },
    });
    if (cancelled.count === 0) continue;
    // Codex #1583 (parity with the group sweep): surface a failed expire loudly.
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      createLogger('event-settings-actions').error(
        'Failed to expire open Checkout Session during demo-mode sweep',
        err,
        {
          code: 'ERR_PAY_LOG_DEMO_SWEEP_EXPIRE_FAILED',
          eventId,
          registrationId: registration.id,
          sessionId,
        }
      );
    }
  }
}

/**
 * #1569: group-order twin of sweepOpenDemoCheckoutSessions. When demo mode turns
 * on, expire+cancel any open GROUP-order checkout session for the event so a
 * pre-toggle group Checkout URL can never be paid after the toggle (the exact race
 * this issue is about). Same race-safe ordering as the single sweep: transition the
 * DB FIRST under a write-time `demoMode: true` re-check, and only expire the Stripe
 * session when that cancel actually took effect — so a toggle-OFF that lands mid-
 * sweep cannot expire a legitimately-PENDING order's still-valid session. The
 * order's still-PENDING seats are cancelled with it, scoped to this order only.
 * Not exported: an internal step of updateDemoMode, not an action.
 */
async function sweepOpenDemoGroupCheckoutSessions(eventId: string) {
  const pending = await prisma.groupOrder.findMany({
    where: {
      eventId,
      status: 'PENDING',
      stripeCheckoutSessionId: { not: null },
    },
    select: { id: true, stripeCheckoutSessionId: true },
  });

  for (const order of pending) {
    const sessionId = order.stripeCheckoutSessionId;
    if (!sessionId) continue;
    // Codex #1583: the order-cancel and its seat-cancel must be ATOMIC. As two
    // autocommit writes, a throw (or process death) between them left the order
    // CANCELLED with seats stuck PENDING and no way to re-sweep (findMany scans
    // PENDING orders only). One transaction: both commit or neither. The write-
    // time `demoMode: true` re-check keeps a mid-sweep toggle-OFF from cancelling
    // a legitimately-PENDING order. Stripe expiry is AFTER commit (it cannot live
    // in a DB transaction); if it fails the order+seats are still consistently
    // cancelled and the webhook already-cancelled backstop refunds any payment.
    const cancelledCount = await prisma.$transaction(async (tx) => {
      const res = await tx.groupOrder.updateMany({
        where: {
          id: order.id,
          status: 'PENDING',
          event: { demoMode: true },
        },
        data: { status: 'CANCELLED' },
      });
      if (res.count === 0) return 0;
      // Cancel the order's still-PENDING seats (scoped to THIS order only, never
      // unrelated registrations).
      await tx.registration.updateMany({
        where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return res.count;
    });
    if (cancelledCount === 0) continue;
    // Codex #1583: a failed expire must be LOUD, not silently swallowed. The DB
    // order is already CANCELLED, so a subsequent sweep (which scans PENDING)
    // won't retry this session — the webhook already-cancelled backstop refunds
    // any payment that still lands on it, but an operator needs the signal.
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      createLogger('event-settings-actions').error(
        'Failed to expire open group Checkout Session during demo-mode sweep',
        err,
        {
          code: 'ERR_PAY_LOG_DEMO_SWEEP_EXPIRE_FAILED',
          eventId,
          groupOrderId: order.id,
          sessionId,
        }
      );
    }
  }
}

/**
 * Toggle Event.demoMode (#741). Admin-only — the control lives under Site
 * Administration (`/organizer/admin/demo-mode`), not organizer event settings.
 * Flag stays per-event (no schema change); public demo discovery and mutation
 * guards still read this column.
 *
 * #1210: turning demo mode OFF ends any active preview session that depended
 * on this event (matching event-slug cookie, or a slug-less session when no
 * other demoMode events remain). Banner + readers share that invalidation
 * via clearDemoSessionCookiesServer / readDemoSessionCookies.
 */
export async function updateDemoMode(eventId: string, demoMode: boolean) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { demoMode },
  });

  if (demoMode === true) {
    await sweepOpenDemoCheckoutSessions(eventId);
    await sweepOpenDemoGroupCheckoutSessions(eventId);
  }

  if (!demoMode) {
    try {
      const { cookies } = await import('next/headers');
      const {
        DEMO_SESSION_COOKIE,
        DEMO_EVENT_SLUG_COOKIE,
        isDemoSessionCookieActive,
        parseDemoEventSlugCookie,
      } = await import('@/lib/demo-mode');
      const { clearDemoSessionCookiesServer } = await import(
        '@/lib/demo-mode-session-server'
      );
      const store = await cookies();
      const sessionActive = isDemoSessionCookieActive(
        store.get(DEMO_SESSION_COOKIE)?.value
      );
      if (sessionActive) {
        const sessionSlug = parseDemoEventSlugCookie(
          store.get(DEMO_EVENT_SLUG_COOKIE)?.value
        );
        let shouldClear = false;
        if (sessionSlug === updated.slug) {
          shouldClear = true;
        } else if (!sessionSlug) {
          const remaining = await prisma.event.findFirst({
            where: { demoMode: true },
            select: { id: true },
          });
          shouldClear = remaining == null;
        }
        if (shouldClear) {
          await clearDemoSessionCookiesServer();
        }
      }
    } catch {
      // Cookie write unavailable — layout readDemoSessionCookies will still
      // report inactive once demoMode is false on the next request.
    }
  }

  revalidatePath(`/organizer/admin/demo-mode`);
  revalidatePath(`/organizer/admin`);
  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/`);
  revalidatePath(`/events/${updated.slug}`);
  return updated;
}

/**
 * #116: organizer visibility + optional shared access password.
 * Password is hashed with bcrypt before storage; never returned to the client.
 */
export async function updateEventVisibility(
  eventId: string,
  data: {
    visibility: EventVisibility;
    /** New plaintext password; null/empty = leave existing hash unchanged. */
    password?: string | null;
    /** Explicitly remove the stored password hash. */
    clearPassword?: boolean;
  }
): Promise<{ visibility: EventVisibility; hasAccessPassword: boolean; slug: string }> {
  await requireAdmin();

  if (data.visibility !== 'PUBLIC' && data.visibility !== 'PRIVATE') {
    throw new Error('Invalid visibility');
  }

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true, accessPasswordHash: true },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

  let accessPasswordHash: string | null | undefined = undefined;
  if (data.visibility === 'PUBLIC' || data.clearPassword) {
    accessPasswordHash = null;
  } else if (data.password && data.password.trim().length > 0) {
    const trimmed = data.password.trim();
    if (trimmed.length < 4) {
      throw new Error('Access password must be at least 4 characters');
    }
    if (trimmed.length > 200) {
      throw new Error('Access password is too long');
    }
    accessPasswordHash = await hashEventAccessPassword(trimmed);
  }

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      visibility: data.visibility,
      ...(accessPasswordHash !== undefined ? { accessPasswordHash } : {}),
    },
    select: {
      slug: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/`);
  revalidatePath(`/events`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath('/sitemap.xml');

  return {
    visibility: updated.visibility ?? 'PUBLIC',
    hasAccessPassword: Boolean(updated.accessPasswordHash),
    slug: updated.slug,
  };
}

// ─── CUSTOM DOMAIN (#3) ────────────────────────────────────

export type CustomDomainSettingsDto = {
  customDomain: string | null;
  /** Domain the organizer is about to verify (not stored until verified). */
  challengeHostname: string | null;
  txtRecordValue: string | null;
};

export async function getCustomDomainChallenge(
  eventId: string,
  domainInput: string,
): Promise<
  | { success: true; domain: string; challengeHostname: string; txtRecordValue: string }
  | { success: false; error: string }
> {
  await requireAdmin();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const domain = normalizeCustomDomain(domainInput);
  if (!domain) {
    return {
      success: false,
      error: 'Enter a valid hostname (e.g. conference.example.com), without https://',
    };
  }

  const taken = await prisma.event.findFirst({
    where: { customDomain: domain, NOT: { id: eventId } },
    select: { id: true },
  });
  if (taken) {
    return { success: false, error: 'That domain is already assigned to another event' };
  }

  return {
    success: true,
    domain,
    challengeHostname: customDomainChallengeHostname(domain),
    txtRecordValue: customDomainTxtRecordValue(eventId, domain),
  };
}

/**
 * Verify DNS TXT ownership, then store Event.customDomain (or clear when empty).
 */
export async function verifyAndSetCustomDomain(
  eventId: string,
  domainInput: string | null,
): Promise<
  | { success: true; customDomain: string | null }
  | { success: false; error: string }
> {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  // Clear
  if (domainInput == null || domainInput.trim() === '') {
    await prisma.event.update({
      where: { id: eventId },
      data: { customDomain: null },
    });
    revalidatePath(`/organizer/events/${event.slug}/settings`);
    revalidatePath(`/events/${event.slug}`);
    revalidatePath('/sitemap.xml');
    return { success: true, customDomain: null };
  }

  const domain = normalizeCustomDomain(domainInput);
  if (!domain) {
    return {
      success: false,
      error: 'Enter a valid hostname (e.g. conference.example.com), without https://',
    };
  }

  const taken = await prisma.event.findFirst({
    where: { customDomain: domain, NOT: { id: eventId } },
    select: { id: true },
  });
  if (taken) {
    return { success: false, error: 'That domain is already assigned to another event' };
  }

  const dns = await verifyCustomDomainDns(eventId, domain);
  if (!dns.ok) {
    return { success: false, error: dns.reason };
  }

  await prisma.event.update({
    where: { id: eventId },
    data: { customDomain: domain },
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);
  revalidatePath('/sitemap.xml');
  return { success: true, customDomain: domain };
}

// ─── EMBEDS (#137) ─────────────────────────────────────────

export async function listEmbedConfigs(
  eventId: string,
): Promise<EmbedConfigDto[]> {
  await requireAdmin();
  const configs = await prisma.embedConfig.findMany({
    where: { eventId },
    orderBy: { createdAt: 'desc' },
  });
  return configs.map((c) => toEmbedConfigDto(c));
}

export async function createEmbedConfig(
  eventId: string,
  data: {
    allowedDomains: string[] | string;
    allowedCidrs?: string[] | string;
    enabled?: boolean;
  },
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  const userId = await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const allowedDomains = normalizeDomainList(data.allowedDomains);
  const allowedCidrs = normalizeCidrList(data.allowedCidrs ?? []);

  if (allowedDomains.length === 0 && allowedCidrs.length === 0) {
    return {
      success: false,
      error:
        'Add at least one allowed domain or CIDR. Empty allowlists deny all embeds.',
    };
  }

  const config = await prisma.embedConfig.create({
    data: {
      eventId,
      kind: 'SCHEDULE',
      token: generateEmbedToken(),
      allowedDomains,
      allowedCidrs,
      enabled: data.enabled !== false,
      createdBy: userId,
    },
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

export async function updateEmbedConfig(
  embedId: string,
  data: {
    allowedDomains?: string[] | string;
    allowedCidrs?: string[] | string;
    enabled?: boolean;
  },
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  await requireAdmin();

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  const allowedDomains =
    data.allowedDomains !== undefined
      ? normalizeDomainList(data.allowedDomains)
      : existing.allowedDomains;
  const allowedCidrs =
    data.allowedCidrs !== undefined
      ? normalizeCidrList(data.allowedCidrs)
      : existing.allowedCidrs;

  if (allowedDomains.length === 0 && allowedCidrs.length === 0) {
    return {
      success: false,
      error:
        'Add at least one allowed domain or CIDR. Empty allowlists deny all embeds.',
    };
  }

  const config = await prisma.embedConfig.update({
    where: { id: embedId },
    data: {
      allowedDomains,
      allowedCidrs,
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    },
  });

  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

export async function deleteEmbedConfig(
  embedId: string,
): Promise<{ success: true } | { success: false; error: string }> {
  await requireAdmin();

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  await prisma.embedConfig.delete({ where: { id: embedId } });
  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true };
}

export async function rotateEmbedToken(
  embedId: string,
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  await requireAdmin();

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  const config = await prisma.embedConfig.update({
    where: { id: embedId },
    data: { token: generateEmbedToken() },
  });

  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

// ---------------------------------------------------------------------------
// #1062: "Convince Your Boss" justification letter configuration
// ---------------------------------------------------------------------------

export interface EventJustificationConfigUpdateInput {
  enabled: boolean;
  valueBullets: string[];
  roiHourlyRate: number | null;
  roiHoursSavedPerWeek: number | null;
  showRoiMath: boolean;
  showKnowledgeShare: boolean;
  receiptLine: string | null;
  introOverride: string | null;
  closingOverride: string | null;
}

/**
 * Upsert the per-event justification-letter config. Only persuasion copy lives
 * here — dates, venue, price, and the early-bird deadline are derived from
 * Event/TicketType at render time and are deliberately NOT settable.
 */
export async function updateEventJustificationConfig(
  eventId: string,
  data: EventJustificationConfigUpdateInput
) {
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const { MAX_VALUE_BULLETS, parseValueBullets } = await import(
    '@/lib/justification-letter'
  );

  // Normalize through the same pure parser the renderer uses, so what an
  // organizer saves is exactly what the letter will show.
  const valueBullets = parseValueBullets(data.valueBullets);
  if (valueBullets.length > MAX_VALUE_BULLETS) {
    throw new Error(`At most ${MAX_VALUE_BULLETS} value bullets.`);
  }

  const positiveIntOrNull = (value: number | null) => {
    if (value == null || !Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    if (rounded <= 0) return null;
    if (rounded > 100_000) {
      throw new Error('ROI values must be realistic (100,000 or less).');
    }
    return rounded;
  };

  const emptyToNull = (value: string | null | undefined) => {
    const t = (value ?? '').trim();
    return t.length > 0 ? t : null;
  };

  const payload = {
    enabled: Boolean(data.enabled),
    valueBullets,
    roiHourlyRate: positiveIntOrNull(data.roiHourlyRate),
    roiHoursSavedPerWeek: positiveIntOrNull(data.roiHoursSavedPerWeek),
    showRoiMath: Boolean(data.showRoiMath),
    showKnowledgeShare: Boolean(data.showKnowledgeShare),
    receiptLine: emptyToNull(data.receiptLine),
    introOverride: emptyToNull(data.introOverride),
    closingOverride: emptyToNull(data.closingOverride),
  };

  await prisma.eventJustificationConfig.upsert({
    where: { eventId },
    create: { eventId, ...payload },
    update: payload,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}/convince-your-boss`);
  return { success: true };
}
