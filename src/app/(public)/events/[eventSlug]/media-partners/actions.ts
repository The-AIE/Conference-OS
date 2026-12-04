'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { publicAppUrl } from '@/lib/public-app-url';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { assertNotDemoEventBySlug, assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { assertNotBot } from '@/lib/bot-protection';
import { sendEmail } from '@/lib/resend';
import { z } from 'zod';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { escapeHtml } from '@/lib/safe-html';
import { createLogger } from '@/lib/logger';
import {
  assertMediaPartnerApplicationStatusTransition,
  isMediaPartnerApplicationStatus,
  mediaPartnerApplicationFormSchema,
  normalizeEventSponsorCta,
  type MediaPartnerApplicationFormData,
  type MediaPartnerApplicationStatus,
} from '@/lib/media-partner-application';
import {
  ensureMediaPartnerTiers,
  listMediaPartnerTiersForEvent,
} from '@/lib/media-partner-tiers';
import { revalidatePath } from 'next/cache';
import type { MediaPartnerApplication, Prisma } from '@prisma/client';
import {
  sendMediaPartnerThankYouEmail,
} from '@/lib/media-partner-thank-you';
import {
  defaultSponsorStageDefId,
  toPipelineStageKey,
} from '@/lib/crm/registry';

const log = createLogger('media-partner-application');

/**
 * Accept public media partner applications behind rate limiting, a honeypot, and bot checks. Keep
 * applicant email out of logs.
 */
// server-action-guard: public — public page /events/[eventSlug]/media-partners/apply creates the caller's own application after assertPublicActionRateLimit('public:media-partner-application-submit') and assertNotBot
export async function submitMediaPartnerApplication(
  eventSlug: string,
  data: MediaPartnerApplicationFormData
): Promise<{
  success: boolean;
  applicationId?: string;
  emailSent?: boolean;
  error?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:media-partner-application-submit',
    'publicForm'
  );
  if (!rl.ok) {
    return { success: false, error: rl.error };
  }

  const bot = await assertNotBot();
  if (!bot.ok) {
    return { success: false, error: bot.error };
  }

  // Honeypot — pretend success so bots do not learn the trap.
  if (typeof data.companyUrl === 'string' && data.companyUrl.length > 0) {
    return { success: true };
  }

  // Return demo mutation failures in the action-result shape so Next.js does not mask their useful
  // message as a generic server error.
  try {
    await assertNotDemoEventBySlug(eventSlug);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    throw error;
  }

  try {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true },
    });

    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    const validated = mediaPartnerApplicationFormSchema.parse(data);

    // Public submit must not seed tiers — only accept a published MEDIA
    // tier the organizer has already created (or seeded via admin path).
    const tier = await prisma.sponsorTier.findFirst({
      where: {
        id: validated.tierId,
        eventId: event.id,
        kind: 'MEDIA',
        isPublished: true,
      },
      select: { id: true, name: true },
    });
    if (!tier) {
      return {
        success: false,
        error: 'Please choose a valid media partner tier.',
      };
    }

    const website =
      validated.website && validated.website.length > 0
        ? validated.website
        : null;
    const logoUrl =
      validated.logoUrl && validated.logoUrl.length > 0
        ? validated.logoUrl
        : null;
    const description =
      validated.description && validated.description.length > 0
        ? validated.description
        : null;
    const cta = normalizeEventSponsorCta({
      ctaTitle: validated.ctaTitle,
      ctaDescription: validated.ctaDescription,
      ctaUrl: validated.ctaUrl,
      ctaLabel: validated.ctaLabel,
    });

    const application = await prisma.mediaPartnerApplication.create({
      data: {
        eventId: event.id,
        tierId: tier.id,
        orgName: validated.orgName,
        website,
        logoUrl,
        description,
        contactName: validated.contactName,
        contactEmail: validated.contactEmail,
        ctaTitle: cta.ctaTitle,
        ctaDescription: cta.ctaDescription,
        ctaUrl: cta.ctaUrl,
        ctaLabel: cta.ctaLabel,
        status: 'SUBMITTED',
      },
      select: {
        id: true,
        orgName: true,
        contactName: true,
      },
    });

    const safeContact = escapeHtml(validated.contactName);
    const safeEvent = escapeHtml(event.name);
    const safeOrg = escapeHtml(validated.orgName);

    const emailResult = await sendEmail({
      to: validated.contactEmail,
      subject: `Media partner application received: ${event.name}`,
      html: `
        <h2>Thank you for applying as a media partner</h2>
        <p>Dear ${safeContact},</p>
        <p>We received the media partner application for
        <strong>${safeOrg}</strong> at <strong>${safeEvent}</strong>.
        Our team will review it and email you with a decision.</p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
    });
    if (!emailResult.success) {
      log.warn('Media partner application confirmation email failed to send', {
        code: emailResult.code,
        mediaPartnerApplicationId: application.id,
        eventId: event.id,
      });
    }

    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.mediaPartnerApplicationSubmitted,
      summary: `${application.orgName} applied as a media partner`,
      subject: { kind: 'media_partner_application', id: application.id },
      fields: {
        orgName: application.orgName,
        contactName: application.contactName,
        mediaPartnerApplicationId: application.id,
        tierId: tier.id,
        tierName: tier.name,
      },
      actorType: 'SYSTEM',
      actorId: null,
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaPartnerApplicationSubmitted}:${application.id}`,
    });

    return {
      success: true,
      applicationId: application.id,
      emailSent: emailResult.success,
    };
  } catch (error) {
    // Keep request bodies and applicant email out of error logs to avoid exposing personal data.
    log.error('Error submitting media partner application');
    if (error instanceof z.ZodError) {
      return {
        success: false,
        error: error.issues[0]?.message || 'Validation failed',
      };
    }
    return {
      success: false,
      error: 'Failed to submit application. Please try again.',
    };
  }
}

async function decideMediaPartnerApplication(
  applicationId: string,
  status: 'APPROVED' | 'DENIED',
  actorId: string,
  reviewNotes?: string | null
): Promise<{
  success: boolean;
  error?: string;
  emailSent?: boolean;
  eventSponsorId?: string;
}> {
  const application = await prisma.mediaPartnerApplication.findUnique({
    where: { id: applicationId },
    include: {
      event: { select: { id: true, name: true, slug: true } },
      tier: {
        select: {
          id: true,
          name: true,
          kind: true,
          eventId: true,
          benefitItems: { select: { id: true } },
        },
      },
    },
  });

  if (!application) {
    return { success: false, error: 'Application not found' };
  }

  await assertNotDemoEvent(application.eventId);

  const fromStatus = application.status as MediaPartnerApplicationStatus;
  const transition = assertMediaPartnerApplicationStatusTransition(
    fromStatus,
    status
  );
  if (!transition.ok) {
    return { success: false, error: transition.error };
  }

  if (application.tier.kind !== 'MEDIA' || application.tier.eventId !== application.eventId) {
    return {
      success: false,
      error: 'Application is not linked to a valid media partner tier.',
    };
  }

  const notes =
    typeof reviewNotes === 'string' && reviewNotes.trim().length > 0
      ? reviewNotes.trim().slice(0, 2000)
      : null;

  if (status === 'DENIED') {
    const claim = await prisma.mediaPartnerApplication.updateMany({
      where: { id: applicationId, status: 'SUBMITTED' },
      data: {
        status: 'DENIED',
        reviewedBy: actorId,
        reviewNotes: notes ?? application.reviewNotes,
      },
    });
    if (claim.count !== 1) {
      return {
        success: false,
        error: 'This application has already been decided.',
      };
    }

    await recordActivity({
      eventId: application.eventId,
      name: ACTIVITY_EVENT_NAMES.mediaPartnerApplicationDenied,
      summary: `Media partner application denied: ${application.orgName}`,
      subject: { kind: 'media_partner_application', id: application.id },
      fields: {
        orgName: application.orgName,
        status: 'DENIED',
        mediaPartnerApplicationId: application.id,
      },
      actorType: 'HUMAN',
      actorId,
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaPartnerApplicationDenied}:${application.id}`,
    });

    const safeContact = escapeHtml(application.contactName);
    const safeEvent = escapeHtml(application.event.name);
    const emailResult = await sendEmail({
      to: application.contactEmail,
      subject: `Media partner application update: ${application.event.name}`,
      html: `
        <h2>Media partner application update</h2>
        <p>Dear ${safeContact},</p>
        <p>Thank you for applying to be a media partner of
        <strong>${safeEvent}</strong>. After review, we are not able to
        approve this request at this time.</p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
    });
    if (!emailResult.success) {
      log.warn('Media partner denial email failed to send', {
        code: emailResult.code,
        mediaPartnerApplicationId: application.id,
        eventId: application.eventId,
      });
    }

    if (application.event.slug) {
      revalidatePath(
        `/organizer/events/${application.event.slug}/media-partners`
      );
    }
    return { success: true, emailSent: emailResult.success };
  }

  // APPROVE: atomic state claim (updateMany status guard) then materialize
  // Sponsor + EventSponsor + benefit checklist rows in the same transaction.
  const cta = normalizeEventSponsorCta({
    ctaTitle: application.ctaTitle,
    ctaDescription: application.ctaDescription,
    ctaUrl: application.ctaUrl,
    ctaLabel: application.ctaLabel,
  });

  let eventSponsorId: string | undefined;
  try {
    const created = await prisma.$transaction(async (tx) => {
      // True compare-and-set: only the writer that flips SUBMITTED→APPROVED wins.
      const claim = await tx.mediaPartnerApplication.updateMany({
        where: { id: applicationId, status: 'SUBMITTED' },
        data: {
          status: 'APPROVED',
          reviewedBy: actorId,
          reviewNotes: notes ?? application.reviewNotes,
        },
      });
      if (claim.count !== 1) {
        return null;
      }

      const sponsor = await tx.sponsor.create({
        data: {
          companyName: application.orgName,
          website: application.website,
          logoUrl: application.logoUrl,
          description: application.description,
          contactName: application.contactName,
          contactEmail: application.contactEmail,
        },
      });

      let pipelineStageId: string | null = null;
      try {
        const org = await tx.organization.findFirst({
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });
        if (org) {
          const stageId = defaultSponsorStageDefId(
            org.id,
            toPipelineStageKey('COMMITTED'),
          );
          const stageRow = await tx.crmPipelineStageDef.findUnique({
            where: { id: stageId },
            select: { id: true },
          });
          pipelineStageId = stageRow?.id ?? null;
        }
      } catch {
        pipelineStageId = null;
      }

      const eventSponsor = await tx.eventSponsor.create({
        data: {
          eventId: application.eventId,
          sponsorId: sponsor.id,
          tierId: application.tierId,
          logoUrl: application.logoUrl,
          paid: true, // in-kind — no cash payment owed
          pipelineStage: 'COMMITTED',
          pipelineStageId,
          ctaTitle: cta.ctaTitle,
          ctaDescription: cta.ctaDescription,
          ctaUrl: cta.ctaUrl,
          ctaLabel: cta.ctaLabel,
          notes: 'cos:mediaPartner #1248',
        },
      });

      await tx.mediaPartnerApplication.update({
        where: { id: applicationId },
        data: { eventSponsorId: eventSponsor.id },
      });

      // Fulfillment checklist rows inside the same transaction so approval
      // never commits without them (or rolls back entirely on failure).
      const benefitIds = application.tier.benefitItems.map((b) => b.id);
      if (benefitIds.length > 0) {
        await tx.sponsorBenefitStatus.createMany({
          data: benefitIds.map((benefitId) => ({
            eventSponsorId: eventSponsor.id,
            benefitId,
            completed: false,
          })),
          skipDuplicates: true,
        });
      }

      return { eventSponsorId: eventSponsor.id };
    });

    if (!created) {
      return {
        success: false,
        error: 'This application has already been decided.',
      };
    }
    eventSponsorId = created.eventSponsorId;
  } catch {
    log.error('Error approving media partner application');
    return {
      success: false,
      error: 'Failed to approve application. Please try again.',
    };
  }

  await recordActivity({
    eventId: application.eventId,
    name: ACTIVITY_EVENT_NAMES.mediaPartnerApplicationApproved,
    summary: `Media partner approved: ${application.orgName}`,
    subject: { kind: 'media_partner_application', id: application.id },
    fields: {
      orgName: application.orgName,
      status: 'APPROVED',
      mediaPartnerApplicationId: application.id,
      eventSponsorId: eventSponsorId ?? null,
    },
    actorType: 'HUMAN',
    actorId,
    idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaPartnerApplicationApproved}:${application.id}`,
  });

  const safeContact = escapeHtml(application.contactName);
  const safeEvent = escapeHtml(application.event.name);
  const safeOrg = escapeHtml(application.orgName);
  const pageUrl = application.event.slug
    ? publicAppUrl(`/events/${application.event.slug}/sponsors/${eventSponsorId}`)
    : '';

  const emailResult = await sendEmail({
    to: application.contactEmail,
    subject: `Media partner application approved: ${application.event.name}`,
    html: `
      <h2>Welcome as a media partner</h2>
      <p>Dear ${safeContact},</p>
      <p>Your media partner application for <strong>${safeOrg}</strong> at
      <strong>${safeEvent}</strong> has been approved.
      ${pageUrl ? `Your public page: <a href="${escapeHtml(pageUrl)}">${escapeHtml(pageUrl)}</a>.` : ''}
      </p>
      <p>Best regards,<br/>The ${safeEvent} Team</p>
    `,
  });
  if (!emailResult.success) {
    log.warn('Media partner approval email failed to send', {
      code: emailResult.code,
      mediaPartnerApplicationId: application.id,
      eventId: application.eventId,
    });
  }

  if (application.event.slug) {
    revalidatePath(
      `/organizer/events/${application.event.slug}/media-partners`
    );
    revalidatePath(`/events/${application.event.slug}/sponsors`);
    if (eventSponsorId) {
      revalidatePath(
        `/events/${application.event.slug}/sponsors/${eventSponsorId}`
      );
    }
  }

  return {
    success: true,
    emailSent: emailResult.success,
    eventSponsorId,
  };
}

/**
 * Organizer/admin only: approve or deny a media partner application.
 * Approve creates Sponsor + EventSponsor under the chosen MEDIA tier.
 */
export async function updateMediaPartnerApplicationStatus(
  applicationId: string,
  status: 'APPROVED' | 'DENIED',
  reviewNotes?: string | null
): Promise<{
  success: boolean;
  error?: string;
  emailSent?: boolean;
  eventSponsorId?: string;
}> {
  try {
    let actorId: string;
    try {
      actorId = await requireAdmin();
    } catch {
      return { success: false, error: 'Unauthorized' };
    }

    if (status !== 'APPROVED' && status !== 'DENIED') {
      return { success: false, error: 'Invalid status' };
    }

    return await decideMediaPartnerApplication(
      applicationId,
      status,
      actorId,
      reviewNotes
    );
  } catch {
    log.error('Error updating media partner application status');
    return { success: false, error: 'Failed to update status. Please try again.' };
  }
}

export interface MediaPartnerApplicationSearchFilters {
  status?: string;
  q?: string;
  sort?: string;
  page?: number;
}

export interface MediaPartnerApplicationSearchResult {
  success: boolean;
  error?: string;
  applications?: MediaPartnerApplication[];
  totalCount?: number;
  currentPage?: number;
}

const SEARCH_PAGE_SIZE = 20;

export async function searchMediaPartnerApplications(
  eventId: string,
  filters: MediaPartnerApplicationSearchFilters
): Promise<MediaPartnerApplicationSearchResult> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, error: 'Unauthorized' };
  }

  if (typeof eventId !== 'string' || eventId.length === 0) {
    return { success: false, error: 'Invalid event' };
  }

  const statusFilter =
    filters.status && isMediaPartnerApplicationStatus(filters.status)
      ? filters.status
      : 'ALL';
  const searchQuery = (filters.q || '').trim().slice(0, 200);
  const sortBy = filters.sort || 'createdAt_desc';
  const requestedPage =
    Math.max(1, Math.floor(Number(filters.page) || 1)) || 1;

  const where: Prisma.MediaPartnerApplicationWhereInput = { eventId };
  if (statusFilter !== 'ALL') {
    where.status = statusFilter;
  }
  if (searchQuery) {
    where.OR = [
      { orgName: { contains: searchQuery, mode: 'insensitive' } },
      { contactName: { contains: searchQuery, mode: 'insensitive' } },
      { contactEmail: { contains: searchQuery, mode: 'insensitive' } },
    ];
  }

  const totalCount = await prisma.mediaPartnerApplication.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / SEARCH_PAGE_SIZE));
  const pageNum = Math.min(requestedPage, totalPages);

  const [sortField, sortDir] = sortBy.split('_');
  const allowed = new Set(['createdAt', 'orgName', 'status']);
  const field = allowed.has(sortField) ? sortField : 'createdAt';
  const orderBy: Prisma.MediaPartnerApplicationOrderByWithRelationInput = {
    [field]: sortDir === 'asc' ? 'asc' : 'desc',
  } as Prisma.MediaPartnerApplicationOrderByWithRelationInput;

  const applications = await prisma.mediaPartnerApplication.findMany({
    where,
    orderBy,
    skip: (pageNum - 1) * SEARCH_PAGE_SIZE,
    take: SEARCH_PAGE_SIZE,
  });

  return { success: true, applications, totalCount, currentPage: pageNum };
}

/** Organizer helper: seed Logo + Email MEDIA tiers if missing. */
export async function ensureMediaPartnerTiersAction(
  eventSlug: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, error: 'Unauthorized' };
  }
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, slug: true },
  });
  if (!event) return { success: false, error: 'Event not found' };
  await ensureMediaPartnerTiers(event.id);
  revalidatePath(`/organizer/events/${event.slug}/media-partners`);
  revalidatePath(`/organizer/events/${event.slug}/sponsorship`);
  return { success: true };
}

/** Organizer: send post-event thank-you listing media partners. */
export async function sendMediaPartnerThankYouAction(
  eventSlug: string
): Promise<{
  success: boolean;
  error?: string;
  attendeeSent?: number;
  mailingListId?: string;
  /** True when the audience exceeded the per-send cap; see recipientCap. */
  truncated?: boolean;
  attendeeTotal?: number;
  recipientCap?: number;
}> {
  try {
    let actorId: string;
    try {
      actorId = await requireAdmin();
    } catch {
      return { success: false, error: 'Unauthorized' };
    }
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (!event) return { success: false, error: 'Event not found' };

    const result = await sendMediaPartnerThankYouEmail({
      eventId: event.id,
      actorId,
    });
    if (!result.success) {
      return { success: false, error: result.error };
    }
    return {
      success: true,
      attendeeSent: result.attendeeSent,
      mailingListId: result.mailingListId,
      truncated: result.truncated,
      attendeeTotal: result.attendeeTotal,
      recipientCap: result.recipientCap,
    };
  } catch {
    log.error('Error sending media partner thank-you email');
    return { success: false, error: 'Failed to send thank-you email.' };
  }
}

/** Public page helper (not a mutation) — list tiers for the apply form. */
// server-action-guard: public — public apply page /events/[eventSlug]/media-partners/apply renders these published MEDIA tier fields
export async function getMediaPartnerTiersForApply(eventId: string) {
  return listMediaPartnerTiersForEvent(eventId);
}
