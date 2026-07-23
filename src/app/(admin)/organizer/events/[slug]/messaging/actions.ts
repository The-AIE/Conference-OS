'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { getCurrentUser, requireAdmin } from '@/lib/auth';
import {
  BROADCAST_CHANNELS,
  MAX_BROADCAST_RECIPIENTS,
  audienceIncludes,
  buildAudienceLabel,
  buildEventSponsorWhere,
  buildRegistrationWhere,
  buildSavedSegmentAudienceWhere,
  buildVolunteerSignupWhere,
  dedupeRecipientsByEmail,
  formatSmsMessage,
  parseAudienceSelector,
  safeEmailFromName,
  summarizeDeliveryOutcomes,
  validateAudienceOwnership,
  type AudienceSelector,
  type BroadcastChannel,
  type DeliveryOutcome,
} from '@/lib/broadcasts';
import { prisma } from '@/lib/db';
import { compileSegmentFilter } from '@/lib/segments';
import {
  normalizeEmailSubject,
  prepareEmailContent,
  type EmailBodyFormat,
} from '@/lib/email-content';
import {
  MODERATION_REJECTION_MESSAGE,
  detectDisallowedContent,
} from '@/lib/moderation';
import { sendEmail } from '@/lib/resend';
import { isTwilioConfigured, normalizePhone, sendSms } from '@/lib/twilio';
import { notifySlackAnnouncement } from '@/lib/integrations/slack-notifications';
import {
  BROADCAST_COMM_CATEGORY,
  getOptedOutEmails,
  normalizeCommEmail,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { parseStoredIntegrationConfig } from '@/lib/integrations/config-fields';
import {
  resolveReplyToFromIntegration,
} from '@/lib/reply-to';
import {
  normalizeTicketRoleKind,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import {
  countBroadcastAudience,
  searchBroadcastAttendees,
  type BroadcastAttendeeRow,
} from '@/lib/broadcast-recipients';
import { postBroadcastToCommunity } from '@/lib/esp/beehiiv-community-broadcast';

interface SendBroadcastInput {
  requestId: string;
  eventId: string;
  slug: string;
  channel: BroadcastChannel;
  subject?: string;
  body: string;
  bodyFormat?: EmailBodyFormat;
  smsBody?: string;
  audience: unknown;
  /** #21: also post body to Beehiiv Community when integration is enabled. */
  postToCommunity?: boolean;
}

interface SendTestBroadcastInput {
  eventId: string;
  slug: string;
  subject: string;
  body: string;
  bodyFormat?: EmailBodyFormat;
}

export interface SendBroadcastResult {
  success: boolean;
  error?: string;
  recipientCount?: number;
  emailSent?: number;
  smsSent?: number;
  failed?: number;
  smsSkippedUnconfigured?: boolean;
  /** #21 community post outcome when postToCommunity was requested. */
  communityPostStatus?: 'posted' | 'skipped' | 'error';
  communityPostMessage?: string;
}

/**
 * Resolved broadcast recipient (#178).
 * Attendees keep registrationId; sponsors/volunteers denormalize name/email/phone
 * with registrationId null. smsConsent is only true when the source model has an
 * explicit opt-in (registrations); Sponsor / VolunteerSignup have no consent flag
 * so they are email-only — never silent SMS.
 */
interface ResolvedRecipient {
  /** Stable key for this resolution (registration id or source-prefixed id). */
  key: string;
  registrationId: string | null;
  name: string;
  email: string;
  phone: string | null;
  smsConsent: boolean;
  roleKind: TicketRoleKind;
  source: 'attendee' | 'sponsor' | 'volunteer';
}

const CHUNK_SIZE = 20;

const recipientSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  smsConsent: true,
  ticketType: {
    select: { roleKind: true, isVendor: true },
  },
} as const;

function mapRegistrationToRecipient(registration: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  smsConsent: boolean | null;
  ticketType: { roleKind: string | null; isVendor: boolean | null } | null;
}): ResolvedRecipient {
  const vendorFallback =
    registration.ticketType?.isVendor === true ? 'VENDOR' : 'ATTENDEE';
  return {
    key: registration.id,
    registrationId: registration.id,
    name: `${registration.firstName} ${registration.lastName}`.trim(),
    email: registration.email,
    phone: normalizePhone(registration.phone),
    smsConsent: registration.smsConsent === true,
    roleKind: normalizeTicketRoleKind(
      registration.ticketType?.roleKind ?? vendorFallback
    ),
    source: 'attendee',
  };
}

async function resolveAttendeeRecipients(
  eventId: string,
  audience: AudienceSelector
): Promise<ResolvedRecipient[] | { error: string }> {
  let where: Prisma.RegistrationWhereInput;

  if (audience.mode === 'saved_segment' && audience.savedSegmentId) {
    const segment = await prisma.savedSegment.findFirst({
      where: { id: audience.savedSegmentId, eventId },
      select: { id: true, definition: true },
    });
    if (!segment) {
      return {
        error: 'The selected saved segment does not belong to this event',
      };
    }
    let compiled: Prisma.RegistrationWhereInput;
    try {
      // Compiler output is the sole filter source — no parallel ad-hoc rebuild.
      compiled = compileSegmentFilter(segment.definition);
    } catch (err) {
      return {
        error:
          err instanceof Error
            ? err.message
            : 'Invalid saved segment filter',
      };
    }
    where = buildSavedSegmentAudienceWhere(eventId, compiled);
  } else {
    where = buildRegistrationWhere(eventId, audience);
  }

  const registrations = await prisma.registration.findMany({
    where,
    select: recipientSelect,
    orderBy: { createdAt: 'desc' },
    take: MAX_BROADCAST_RECIPIENTS + 1,
  });

  return registrations.map(mapRegistrationToRecipient);
}

async function resolveSponsorRecipients(
  eventId: string,
  audience: AudienceSelector
): Promise<ResolvedRecipient[]> {
  const rows = await prisma.eventSponsor.findMany({
    where: buildEventSponsorWhere(eventId, audience),
    select: {
      id: true,
      sponsor: {
        select: {
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          companyName: true,
        },
      },
    },
    take: MAX_BROADCAST_RECIPIENTS + 1,
  });

  return rows
    .map((row): ResolvedRecipient | null => {
      const email = row.sponsor.contactEmail?.trim() ?? '';
      if (!email) return null;
      const name =
        row.sponsor.contactName?.trim() ||
        row.sponsor.companyName?.trim() ||
        email;
      return {
        key: `sponsor:${row.id}`,
        registrationId: null,
        name,
        email,
        phone: normalizePhone(row.sponsor.contactPhone),
        // No Sponsor.smsConsent field — email only, never silent SMS.
        smsConsent: false,
        roleKind: 'ATTENDEE',
        source: 'sponsor',
      };
    })
    .filter((r): r is ResolvedRecipient => r !== null);
}

async function resolveVolunteerRecipients(
  eventId: string,
  audience: AudienceSelector
): Promise<ResolvedRecipient[]> {
  const rows = await prisma.volunteerSignup.findMany({
    where: buildVolunteerSignupWhere(eventId, audience),
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
    },
    take: MAX_BROADCAST_RECIPIENTS + 1,
  });

  return rows
    .map((row): ResolvedRecipient | null => {
      const email = row.email?.trim() ?? '';
      if (!email) return null;
      return {
        key: `volunteer:${row.id}`,
        registrationId: null,
        name: row.name?.trim() || email,
        email,
        phone: normalizePhone(row.phone),
        // No VolunteerSignup.smsConsent — email only, never silent SMS.
        smsConsent: false,
        roleKind: 'VOLUNTEER',
        source: 'volunteer',
      };
    })
    .filter((r): r is ResolvedRecipient => r !== null);
}

/**
 * Source-aware recipient resolution (#178).
 * Unions attendees (existing path) with event-scoped sponsors / volunteers,
 * then dedups by normalized email (prefer attendee when emails collide).
 */
async function resolveRecipients(
  eventId: string,
  audience: AudienceSelector
): Promise<ResolvedRecipient[] | { error: string }> {
  const collected: ResolvedRecipient[] = [];

  // Individual + saved_segment are always attendee-only (groups forced on parse).
  const wantsAttendees =
    audience.mode === 'individual' ||
    audience.mode === 'saved_segment' ||
    audienceIncludes(audience, 'attendees');

  if (wantsAttendees) {
    const attendees = await resolveAttendeeRecipients(eventId, audience);
    if (!Array.isArray(attendees)) return attendees;
    collected.push(...attendees);
  }

  if (audience.mode === 'segment' && audienceIncludes(audience, 'sponsors')) {
    collected.push(...(await resolveSponsorRecipients(eventId, audience)));
  }

  if (audience.mode === 'segment' && audienceIncludes(audience, 'volunteers')) {
    collected.push(...(await resolveVolunteerRecipients(eventId, audience)));
  }

  return dedupeRecipientsByEmail(collected);
}

async function markRecipient(
  broadcastId: string,
  recipient: Pick<ResolvedRecipient, 'registrationId' | 'email'>,
  channel: 'EMAIL' | 'SMS',
  success: boolean,
  error?: string
) {
  const data = {
    status: success ? ('SENT' as const) : ('FAILED' as const),
    error: success ? null : error?.slice(0, 200) || 'Delivery failed',
  };
  if (recipient.registrationId) {
    await prisma.broadcastRecipient.updateMany({
      where: {
        broadcastId,
        registrationId: recipient.registrationId,
        channel,
      },
      data,
    });
    return;
  }
  // Non-registration recipients: match denormalized email (registrationId null).
  await prisma.broadcastRecipient.updateMany({
    where: {
      broadcastId,
      registrationId: null,
      email: recipient.email,
      channel,
    },
    data,
  });
}

export async function sendBroadcast(
  input: SendBroadcastInput
): Promise<SendBroadcastResult> {
  const adminId = await requireAdmin();
  const user = await getCurrentUser();

  if (!input || typeof input !== 'object') {
    return { success: false, error: 'Invalid broadcast request' };
  }
  if (
    typeof input.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.requestId
    ) ||
    typeof input.eventId !== 'string' ||
    !input.eventId ||
    typeof input.slug !== 'string' ||
    !input.slug
  ) {
    return { success: false, error: 'Choose a valid event' };
  }
  if (!BROADCAST_CHANNELS.includes(input.channel)) {
    return { success: false, error: 'Choose a valid delivery channel' };
  }

  const wantsEmail = input.channel === 'EMAIL' || input.channel === 'BOTH';
  const wantsSms = input.channel === 'SMS' || input.channel === 'BOTH';
  const bodyFormat = input.bodyFormat ?? 'plain';
  if (bodyFormat !== 'plain' && bodyFormat !== 'html') {
    return { success: false, error: 'Choose a valid email body format' };
  }
  const content = prepareEmailContent(
    input.body,
    wantsEmail ? bodyFormat : 'plain'
  );
  if (!content.ok) return { success: false, error: content.error };

  const subject = normalizeEmailSubject(input.subject);
  const requestedSmsBody =
    typeof input.smsBody === 'string' ? input.smsBody.trim() : '';
  const smsOverride = requestedSmsBody
    ? prepareEmailContent(requestedSmsBody, 'plain')
    : null;
  if (smsOverride && !smsOverride.ok) {
    return { success: false, error: smsOverride.error };
  }
  const requestedSmsText = smsOverride?.ok ? smsOverride.text : '';

  if (wantsEmail && (!subject || subject.length > 200)) {
    return { success: false, error: 'Email subject must be 1 to 200 characters' };
  }

  // Broadcasts are sent to attendees — reject disallowed language.
  const broadcastTexts = [
    content.ok ? content.text : '',
    subject,
    requestedSmsText,
  ].filter(Boolean);
  for (const chunk of broadcastTexts) {
    if (detectDisallowedContent(chunk).flagged) {
      return { success: false, error: MODERATION_REJECTION_MESSAGE };
    }
  }

  const parsedAudience = parseAudienceSelector(input.audience);
  if (!parsedAudience.ok) {
    return { success: false, error: parsedAudience.error };
  }
  const audience = parsedAudience.value;

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found' };
  }
  const smsText = formatSmsMessage(
    event.name,
    requestedSmsText || content.text
  );
  if (wantsSms && smsText.length > 1_600) {
    return {
      success: false,
      error: 'SMS text is too long after sender and opt-out text are added',
    };
  }

  const [ticketTypes, selectedRegistrations, ownedSegments, ownedSponsorTiers] =
    await Promise.all([
      audience.ticketTypeIds.length
        ? prisma.ticketType.findMany({
            where: { eventId: event.id, id: { in: audience.ticketTypeIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      audience.individualIds.length
        ? prisma.registration.findMany({
            where: {
              eventId: event.id,
              id: { in: audience.individualIds },
              status: { not: 'CANCELLED' },
            },
            select: { id: true },
          })
        : Promise.resolve([]),
      audience.mode === 'saved_segment' && audience.savedSegmentId
        ? prisma.savedSegment.findMany({
            where: {
              eventId: event.id,
              id: audience.savedSegmentId,
            },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
      audience.sponsorTierIds.length
        ? prisma.sponsorTier.findMany({
            where: {
              id: { in: audience.sponsorTierIds },
              OR: [
                { eventId: event.id },
                { eventSponsors: { some: { eventId: event.id } } },
              ],
            },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string }[]),
    ]);

  const ownershipError = validateAudienceOwnership(
    audience,
    ticketTypes.map((ticketType) => ticketType.id),
    selectedRegistrations.map((registration) => registration.id),
    ownedSegments.map((segment) => segment.id),
    ownedSponsorTiers.map((tier) => tier.id)
  );
  if (ownershipError) {
    return { success: false, error: ownershipError };
  }

  const resolved = await resolveRecipients(event.id, audience);
  if (!Array.isArray(resolved)) {
    return { success: false, error: resolved.error };
  }
  const recipients = resolved;
  if (recipients.length === 0) {
    return { success: false, error: 'No recipients match this audience' };
  }
  if (recipients.length > MAX_BROADCAST_RECIPIENTS) {
    return {
      success: false,
      error: `This audience matches more than ${MAX_BROADCAST_RECIPIENTS} recipients. Narrow the saved segment or ad-hoc filters and try again — synchronous sends are capped at ${MAX_BROADCAST_RECIPIENTS}.`,
    };
  }

  // #50: respect CommPreference opt-outs for non-transactional broadcasts.
  // Organizer group sends map to event_updates (not transactional/service).
  const prefDb = prisma as unknown as CommPreferenceDb;
  const recipientEmails = recipients.map((r) => r.email);
  const [emailOptedOut, smsOptedOut] = await Promise.all([
    wantsEmail
      ? getOptedOutEmails(
          recipientEmails,
          'email',
          BROADCAST_COMM_CATEGORY,
          prefDb
        )
      : Promise.resolve(new Set<string>()),
    wantsSms
      ? getOptedOutEmails(
          recipientEmails,
          'sms',
          BROADCAST_COMM_CATEGORY,
          prefDb
        )
      : Promise.resolve(new Set<string>()),
  ]);

  const emailAllowed = (email: string) =>
    !emailOptedOut.has(normalizeCommEmail(email));
  const smsAllowed = (recipient: ResolvedRecipient) =>
    recipient.smsConsent &&
    Boolean(recipient.phone) &&
    !smsOptedOut.has(normalizeCommEmail(recipient.email));

  const smsRecipients = recipients.filter(smsAllowed);
  if (input.channel === 'SMS' && smsRecipients.length === 0) {
    return { success: false, error: 'No opted-in recipients have a valid mobile number' };
  }
  if (
    input.channel === 'EMAIL' &&
    recipients.every((r) => !emailAllowed(r.email))
  ) {
    return {
      success: false,
      error: 'All matching recipients have opted out of event update emails',
    };
  }

  const audienceLabel = buildAudienceLabel(
    audience,
    new Map(ticketTypes.map((ticketType) => [ticketType.id, ticketType.name])),
    recipients.length,
    ownedSegments[0]?.name ?? null,
    new Map(ownedSponsorTiers.map((tier) => [tier.id, tier.name]))
  );
  let broadcast: { id: string };
  try {
    broadcast = await prisma.broadcast.create({
      data: {
        requestId: input.requestId,
        eventId: event.id,
        channel: input.channel,
        subject: wantsEmail ? subject : null,
        body: wantsEmail ? content.storageBody : content.text,
        smsBody: requestedSmsText || null,
        audience: audience as unknown as Prisma.InputJsonValue,
        audienceLabel,
        recipientCount: recipients.length,
        status: 'SENDING',
        createdBy: user?.email || user?.id || adminId,
      },
      select: { id: true },
    });
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : '';
    if (code !== 'P2002') throw error;

    const existing = await prisma.broadcast.findFirst({
      where: { requestId: input.requestId, eventId: event.id },
      select: {
        status: true,
        recipientCount: true,
        emailSent: true,
        smsSent: true,
        failedCount: true,
      },
    });
    if (!existing) throw error;
    const complete = existing.status === 'SENT' || existing.status === 'PARTIAL';
    return {
      success: complete,
      error: complete ? undefined : 'This broadcast is already being processed',
      recipientCount: existing.recipientCount,
      emailSent: existing.emailSent,
      smsSent: existing.smsSent,
      failed: existing.failedCount,
    };
  }

  const pendingRows: Prisma.BroadcastRecipientCreateManyInput[] = [];
  for (const recipient of recipients) {
    if (wantsEmail && emailAllowed(recipient.email)) {
      pendingRows.push({
        broadcastId: broadcast.id,
        registrationId: recipient.registrationId,
        name: recipient.name,
        email: recipient.email,
        channel: 'EMAIL',
      });
    }
    if (wantsSms && smsAllowed(recipient)) {
      pendingRows.push({
        broadcastId: broadcast.id,
        registrationId: recipient.registrationId,
        name: recipient.name,
        email: recipient.email,
        phone: recipient.phone,
        channel: 'SMS',
      });
    }
  }
  if (pendingRows.length === 0) {
    await prisma.broadcast.update({
      where: { id: broadcast.id },
      data: {
        status: 'FAILED',
        failedCount: 0,
        emailSent: 0,
        smsSent: 0,
        sentAt: new Date(),
      },
    });
    return {
      success: false,
      error: 'No recipients remain after messaging preference opt-outs',
      recipientCount: recipients.length,
      emailSent: 0,
      smsSent: 0,
      failed: 0,
    };
  }
  await prisma.broadcastRecipient.createMany({ data: pendingRows });

  const fromName = safeEmailFromName(event.name) || 'Conference OS';
  const from = `"${fromName}" <noreply@conferenceos.app>`;
  const outcomes: DeliveryOutcome[] = [];

  // #48: per-audience reply-to from Resend event integration config + env defaults.
  let resendConfig: Record<string, string> = {};
  try {
    const resendIntegration = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: 'resend',
        },
      },
      select: { config: true },
    });
    resendConfig = parseStoredIntegrationConfig(resendIntegration?.config);
  } catch {
    resendConfig = {};
  }

  for (let index = 0; index < recipients.length; index += CHUNK_SIZE) {
    const batch = recipients.slice(index, index + CHUNK_SIZE);
    const batchOutcomes = await Promise.all(
      batch.flatMap((recipient) => {
        const deliveries: Promise<DeliveryOutcome>[] = [];
        if (wantsEmail && emailAllowed(recipient.email)) {
          deliveries.push(
            (async () => {
              const replyTo = resolveReplyToFromIntegration(
                recipient.roleKind,
                resendConfig
              );
              const result = await sendEmail({
                to: recipient.email,
                subject,
                html: content.html,
                text: content.text,
                from,
                ...(replyTo ? { replyTo } : {}),
              });
              await markRecipient(
                broadcast.id,
                recipient,
                'EMAIL',
                result.success,
                result.error
              );
              return { channel: 'EMAIL', success: result.success };
            })()
          );
        }
        if (wantsSms && smsAllowed(recipient)) {
          deliveries.push(
            (async () => {
              const result = await sendSms({ to: recipient.phone!, body: smsText });
              await markRecipient(
                broadcast.id,
                recipient,
                'SMS',
                result.success,
                result.error
              );
              return { channel: 'SMS', success: result.success };
            })()
          );
        }
        return deliveries;
      })
    );
    outcomes.push(...batchOutcomes);
  }

  const summary = summarizeDeliveryOutcomes(outcomes);
  await prisma.broadcast.update({
    where: { id: broadcast.id },
    data: {
      emailSent: summary.emailSent,
      smsSent: summary.smsSent,
      failedCount: summary.failed,
      status: summary.status,
      sentAt: new Date(),
    },
  });

  if (summary.emailSent + summary.smsSent > 0) {
    await notifySlackAnnouncement({
      eventId: event.id,
      eventName: event.name,
      broadcastId: broadcast.id,
      subject,
      body: content.text,
      audienceLabel,
    });
  }

  // #21: optional community post (same composer). Never fails the broadcast.
  let communityPostStatus: SendBroadcastResult['communityPostStatus'];
  let communityPostMessage: string | undefined;
  if (input.postToCommunity === true) {
    const community = await postBroadcastToCommunity({
      eventId: event.id,
      subject,
      bodyText: content.text,
    });
    communityPostStatus = community.status;
    communityPostMessage =
      community.status === 'posted'
        ? `Posted to community (${community.postId})`
        : community.status === 'skipped'
          ? community.message || community.reason
          : community.message;
  }

  revalidatePath(`/organizer/events/${event.slug}/messaging`);
  return {
    success: summary.emailSent + summary.smsSent > 0,
    error:
      summary.emailSent + summary.smsSent > 0
        ? undefined
        : 'No messages could be sent',
    recipientCount: recipients.length,
    emailSent: summary.emailSent,
    smsSent: summary.smsSent,
    failed: summary.failed,
    smsSkippedUnconfigured: wantsSms && !isTwilioConfigured(),
    communityPostStatus,
    communityPostMessage,
  };
}

export async function sendTestBroadcast(
  input: SendTestBroadcastInput
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const user = await getCurrentUser();
  const destination = user?.email?.trim();
  if (!destination) {
    return { success: false, error: 'Your account does not have an email address' };
  }
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.eventId !== 'string' ||
    !input.eventId ||
    typeof input.slug !== 'string' ||
    !input.slug
  ) {
    return { success: false, error: 'Choose a valid event' };
  }

  const bodyFormat = input.bodyFormat ?? 'plain';
  if (bodyFormat !== 'plain' && bodyFormat !== 'html') {
    return { success: false, error: 'Choose a valid email body format' };
  }
  const subject = normalizeEmailSubject(input.subject);
  if (!subject || subject.length > 200) {
    return { success: false, error: 'Email subject must be 1 to 200 characters' };
  }
  const content = prepareEmailContent(input.body, bodyFormat);
  if (!content.ok) return { success: false, error: content.error };

  for (const chunk of [subject, content.text].filter(Boolean)) {
    if (detectDisallowedContent(chunk).flagged) {
      return { success: false, error: MODERATION_REJECTION_MESSAGE };
    }
  }

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { name: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const fromName = safeEmailFromName(event.name) || 'Conference OS';
  const result = await sendEmail({
    to: destination,
    subject: `[Test] ${subject}`.slice(0, 200),
    html: content.html,
    text: content.text,
    from: `"${fromName}" <noreply@conferenceos.app>`,
  });
  return result.success
    ? { success: true }
    : { success: false, error: result.error || 'Test email could not be sent' };
}

/** Server-side audience count — never requires loading all registrations into the client. */
export async function previewBroadcastAudience(input: {
  eventId: string;
  slug: string;
  audience: unknown;
}): Promise<{ success: true; total: number; smsEligible: number } | { success: false; error: string }> {
  await requireAdmin();
  if (!input?.eventId || !input?.slug) {
    return { success: false, error: 'Choose a valid event' };
  }
  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const parsed = parseAudienceSelector(input.audience);
  if (!parsed.ok) return { success: false, error: parsed.error };

  const counts = await countBroadcastAudience(event.id, parsed.value);
  return { success: true, total: counts.total, smsEligible: counts.smsEligible };
}

/** Cursor-paginated attendee search for the individual-recipient picker. */
export async function searchMessagingAttendees(input: {
  eventId: string;
  slug: string;
  search?: string;
  cursor?: string | null;
  pageSize?: number;
}): Promise<
  | {
      success: true;
      rows: BroadcastAttendeeRow[];
      hasMore: boolean;
      nextCursor: string | null;
      pageSize: number;
    }
  | { success: false; error: string }
> {
  await requireAdmin();
  if (!input?.eventId || !input?.slug) {
    return { success: false, error: 'Choose a valid event' };
  }
  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const page = await searchBroadcastAttendees(event.id, {
    search: typeof input.search === 'string' ? input.search : '',
    cursor: input.cursor ?? null,
    pageSize: input.pageSize,
  });
  return { success: true, ...page };
}

export type { BroadcastAttendeeRow };
