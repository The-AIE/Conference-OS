'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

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
  assertMediaRegistrationStatusTransition,
  isMediaRegistrationStatus,
  mediaRegistrationFormSchema,
  type MediaRegistrationFormData,
  type MediaRegistrationStatus,
} from '@/lib/media-registration';
import { claimSponsoredPressSlot } from '@/lib/media-partner-press-quota';
import {
  approveMediaApplication,
  denyMediaApplication,
} from '@/lib/media-comped-approval';
import { revalidatePath } from 'next/cache';
import type { MediaRegistration, Prisma } from '@prisma/client';

const log = createLogger('media-registration');

/**
 * Accept public media credential applications behind rate limiting, a honeypot, and bot checks.
 * Keep applicant email out of logs.
 */
// server-action-guard: public — public page /events/[eventSlug]/media creates the caller's own registration after assertPublicActionRateLimit('public:media-registration-submit') and assertNotBot
export async function submitMediaRegistration(
  eventSlug: string,
  data: MediaRegistrationFormData
): Promise<{
  success: boolean;
  applicationId?: string;
  /**
   * False means the application was saved but its confirmation email failed. Let the confirmation
   * page report that distinction without claiming delivery.
   */
  emailSent?: boolean;
  error?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:media-registration-submit',
    'publicForm'
  );
  if (!rl.ok) {
    return { success: false, error: rl.error };
  }

  const bot = await assertNotBot();
  if (!bot.ok) {
    return { success: false, error: bot.error };
  }

  // Return apparent success for honeypot submissions so bots cannot distinguish the trap.
  if (typeof data.website === 'string' && data.website.length > 0) {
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

    const validated = mediaRegistrationFormSchema.parse(data);
    const portfolioUrl =
      validated.portfolioUrl && validated.portfolioUrl.length > 0
        ? validated.portfolioUrl
        : null;

    // Optionally claim a sponsored press credential from a media partner. An absent sponsor ID follows
    // the independent journalist application flow.
    const rawSponsorId =
      typeof validated.sponsoringEventSponsorId === 'string'
        ? validated.sponsoringEventSponsorId.trim()
        : '';

    let application: {
      id: string;
      firstName: string;
      lastName: string;
      outlet: string;
    };

    if (rawSponsorId) {
      // Verify partner belongs to this event and is MEDIA-kind before claim.
      const sponsor = await prisma.eventSponsor.findFirst({
        where: {
          id: rawSponsorId,
          eventId: event.id,
          tier: { kind: 'MEDIA' },
        },
        select: { id: true },
      });
      if (!sponsor) {
        return {
          success: false,
          error: 'Invalid media partner for sponsored press credentials.',
        };
      }
      // Atomic quota consumption (FOR UPDATE + insert; DB unique backstop).
      const claimed = await claimSponsoredPressSlot({
        eventSponsorId: sponsor.id,
        data: {
          eventId: event.id,
          firstName: validated.firstName,
          lastName: validated.lastName,
          email: validated.email,
          outlet: validated.outlet,
          roleTitle: validated.roleTitle,
          portfolioUrl,
          coverageIntent: validated.coverageIntent,
          datesAttending: validated.datesAttending,
        },
      });
      if (!claimed.ok) {
        return { success: false, error: claimed.error };
      }
      application = claimed.application;
    } else {
      application = await prisma.mediaRegistration.create({
        data: {
          eventId: event.id,
          firstName: validated.firstName,
          lastName: validated.lastName,
          email: validated.email,
          outlet: validated.outlet,
          roleTitle: validated.roleTitle,
          portfolioUrl,
          coverageIntent: validated.coverageIntent,
          datesAttending: validated.datesAttending,
          sponsoringEventSponsorId: null,
          status: 'SUBMITTED',
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          outlet: true,
        },
      });
    }

    const safeFirst = escapeHtml(validated.firstName);
    const safeEvent = escapeHtml(event.name);
    const safeOutlet = escapeHtml(validated.outlet);

    // Use the applicant address only for delivery and correlate failures by application ID, never by
    // email. Capture sendEmail()'s failure result so the confirmation page does not falsely claim
    // delivery.
    const emailResult = await sendEmail({
      to: validated.email,
      subject: `Media application received: ${event.name}`,
      html: `
        <h2>Thank you for your media application</h2>
        <p>Dear ${safeFirst},</p>
        <p>We received your media credentials request for <strong>${safeEvent}</strong>
        on behalf of <strong>${safeOutlet}</strong>. Our team will review it and
        email you with a decision.</p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
    });
    if (!emailResult.success) {
      log.warn('Media application confirmation email failed to send', {
        code: emailResult.code,
        mediaRegistrationId: application.id,
        eventId: event.id,
      });
    }

    // Include names and outlet in the activity payload, but omit the applicant email.
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.mediaApplicationSubmitted,
      summary: `${application.firstName} ${application.lastName} applied for media credentials (${application.outlet})`,
      subject: { kind: 'media_application', id: application.id },
      fields: {
        firstName: application.firstName,
        lastName: application.lastName,
        outlet: application.outlet,
        mediaRegistrationId: application.id,
      },
      actorType: 'SYSTEM',
      actorId: null,
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaApplicationSubmitted}:${application.id}`,
    });

    return {
      success: true,
      applicationId: application.id,
      emailSent: emailResult.success,
    };
  } catch (error) {
    // Keep request bodies and applicant email out of error logs to avoid exposing personal data.
    log.error('Error submitting media registration application');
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

async function decideMediaRegistration(
  applicationId: string,
  status: 'APPROVED' | 'DENIED',
  actorId: string,
  reviewNotes?: string | null,
  approvedTicketTypeId?: string
): Promise<{ success: boolean; error?: string; emailSent?: boolean }> {
  const application = await prisma.mediaRegistration.findUnique({
    where: { id: applicationId },
    include: {
      event: { select: { id: true, name: true, slug: true } },
    },
  });

  if (!application) {
    return { success: false, error: 'Application not found' };
  }

  await assertNotDemoEvent(application.eventId);

  const fromStatus = application.status as MediaRegistrationStatus;
  const transition = assertMediaRegistrationStatusTransition(fromStatus, status);
  if (!transition.ok) {
    // Optimistic pre-check only — a friendlier message for the common,
    // non-concurrent case (re-clicking an already-decided row). It is NOT
    // the actual authority: approve re-checks inside the Serializable
    // transaction; deny re-asserts SUBMITTED on updateMany.
    return { success: false, error: transition.error };
  }

  const notes =
    typeof reviewNotes === 'string' && reviewNotes.trim().length > 0
      ? reviewNotes.trim().slice(0, 2000)
      : null;

  if (status === 'APPROVED') {
    if (!approvedTicketTypeId) {
      return {
        success: false,
        error: 'Pick a ticket type to approve this media application against',
      };
    }
    return await approveMediaApplication(
      application,
      approvedTicketTypeId,
      actorId,
      notes
    );
  }

  return await denyMediaApplication(application, actorId, notes);
}

/**
 * Restrict press-kit revocation to administrators. Atomically transition only approved, unrevoked
 * records; public resources return 404 once revokedAt is set.
 */
export async function revokeMediaRegistrationAccess(
  applicationId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    let actorId: string;
    try {
      actorId = await requireAdmin();
    } catch {
      return { success: false, error: 'Unauthorized' };
    }

    if (typeof applicationId !== 'string' || applicationId.length === 0) {
      return { success: false, error: 'Application not found' };
    }

    const application = await prisma.mediaRegistration.findUnique({
      where: { id: applicationId },
      include: {
        event: { select: { id: true, name: true, slug: true } },
      },
    });

    if (!application) {
      return { success: false, error: 'Application not found' };
    }

    await assertNotDemoEvent(application.eventId);

    if (application.status !== 'APPROVED') {
      return {
        success: false,
        error: 'Only approved media credentials can be revoked.',
      };
    }

    if (application.revokedAt) {
      return { success: false, error: 'This press-kit token is already revoked.' };
    }

    const claim = await prisma.mediaRegistration.updateMany({
      where: {
        id: applicationId,
        status: 'APPROVED',
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });

    if (claim.count !== 1) {
      return {
        success: false,
        error: 'This press-kit token is already revoked.',
      };
    }

    const fullName = `${application.firstName} ${application.lastName}`.trim();
    await recordActivity({
      eventId: application.eventId,
      name: ACTIVITY_EVENT_NAMES.mediaAccessRevoked,
      summary: `Media press-kit access revoked: ${fullName} (${application.outlet})`,
      subject: { kind: 'media_application', id: application.id },
      fields: {
        firstName: application.firstName,
        lastName: application.lastName,
        outlet: application.outlet,
        mediaRegistrationId: application.id,
        revoked: true,
      },
      actorType: 'HUMAN',
      actorId,
    });

    if (application.event.slug) {
      revalidatePath(`/organizer/events/${application.event.slug}/media`);
      revalidatePath(
        `/events/${application.event.slug}/media/resources/${application.accessToken}`
      );
    }

    return { success: true };
  } catch (_error) {
    log.error('Error revoking media registration access');
    return { success: false, error: 'Failed to revoke access. Please try again.' };
  }
}

/**
 * Restrict application approval and denial to administrators. Approval creates a comped
 * registration using a selected ticket type that is both zero-price and isComped.
 */
export async function updateMediaRegistrationStatus(
  applicationId: string,
  status: 'APPROVED' | 'DENIED',
  reviewNotes?: string | null,
  approvedTicketTypeId?: string
): Promise<{ success: boolean; error?: string; emailSent?: boolean }> {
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

    if (status === 'APPROVED' && !approvedTicketTypeId) {
      return {
        success: false,
        error: 'Pick a ticket type to approve this media application against',
      };
    }

    return await decideMediaRegistration(
      applicationId,
      status,
      actorId,
      reviewNotes,
      approvedTicketTypeId
    );
  } catch (_error) {
    log.error('Error updating media registration status');
    return { success: false, error: 'Failed to update status. Please try again.' };
  }
}

/**
 * Bulk approve/deny — sequential so each row re-checks lifecycle.
 */
export async function bulkUpdateMediaRegistrationStatus(
  applicationIds: string[],
  status: 'APPROVED' | 'DENIED',
  reviewNotes?: string | null,
  approvedTicketTypeId?: string
): Promise<{
  success: boolean;
  error?: string;
  updatedCount?: number;
  errors?: string[];
  /**
   * Return IDs that actually transitioned so the caller can reconcile its selection after partial
   * failure.
   */
  succeededIds?: string[];
  /**
   * Count successful decisions whose notification emails failed. Absent or zero means no known email
   * failures among those successes.
   */
  emailFailedCount?: number;
}> {
  try {
    let actorId: string;
    try {
      actorId = await requireAdmin();
    } catch {
      return { success: false, error: 'Unauthorized' };
    }

    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      return { success: false, error: 'No applications selected' };
    }

    if (status === 'APPROVED' && !approvedTicketTypeId) {
      return {
        success: false,
        error: 'Pick a ticket type to approve these media applications against',
      };
    }

    let updatedCount = 0;
    let emailFailedCount = 0;
    const succeededIds: string[] = [];
    const errors: string[] = [];
    for (const id of applicationIds) {
      const result = await decideMediaRegistration(
        id,
        status,
        actorId,
        reviewNotes,
        approvedTicketTypeId
      );
      if (result.success) {
        updatedCount++;
        succeededIds.push(id);
        if (result.emailSent === false) emailFailedCount++;
      } else {
        errors.push(`${id}: ${result.error ?? 'failed'}`);
      }
    }

    return {
      success: errors.length === 0,
      updatedCount,
      succeededIds,
      errors: errors.length ? errors : undefined,
      emailFailedCount,
    };
  } catch {
    log.error('Error bulk updating media registration statuses');
    return { success: false, error: 'Failed to update statuses. Please try again.' };
  }
}

const MEDIA_SEARCH_PAGE_SIZE = 20;
const MEDIA_SEARCH_ALLOWED_SORT_FIELDS = new Set([
  'createdAt',
  'firstName',
  'lastName',
  'outlet',
  'status',
]);

export interface MediaRegistrationSearchFilters {
  status?: string;
  q?: string;
  sort?: string;
  page?: number;
}

export interface MediaRegistrationSearchResult {
  success: boolean;
  error?: string;
  applications?: MediaRegistration[];
  totalCount?: number;
  currentPage?: number;
}

/**
 * Use an administrator-only POST Server Action for free-text search so applicant emails stay out of
 * URLs, browser history, and request URL telemetry. Validate status, sort, and pagination
 * consistently with the server-rendered page query.
 */
export async function searchMediaRegistrations(
  eventId: string,
  filters: MediaRegistrationSearchFilters
): Promise<MediaRegistrationSearchResult> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, error: 'Unauthorized' };
  }

  if (typeof eventId !== 'string' || eventId.length === 0) {
    return { success: false, error: 'Invalid event' };
  }

  const statusFilter =
    filters.status && isMediaRegistrationStatus(filters.status)
      ? filters.status
      : 'ALL';
  const searchQuery = (filters.q || '').trim().slice(0, 200);
  const sortBy = filters.sort || 'createdAt_desc';
  const requestedPage =
    Math.max(1, Math.floor(Number(filters.page) || 1)) || 1;

  const where: Prisma.MediaRegistrationWhereInput = { eventId };
  if (statusFilter !== 'ALL') {
    where.status = statusFilter;
  }
  if (searchQuery) {
    where.OR = [
      { firstName: { contains: searchQuery, mode: 'insensitive' } },
      { lastName: { contains: searchQuery, mode: 'insensitive' } },
      { email: { contains: searchQuery, mode: 'insensitive' } },
      { outlet: { contains: searchQuery, mode: 'insensitive' } },
      { roleTitle: { contains: searchQuery, mode: 'insensitive' } },
    ];
  }

  const totalCount = await prisma.mediaRegistration.count({ where });
  const totalPages = Math.max(
    1,
    Math.ceil(totalCount / MEDIA_SEARCH_PAGE_SIZE)
  );
  const pageNum = Math.min(requestedPage, totalPages);

  const [sortField, sortDir] = sortBy.split('_');
  const field = MEDIA_SEARCH_ALLOWED_SORT_FIELDS.has(sortField)
    ? sortField
    : 'createdAt';
  const orderBy: Prisma.MediaRegistrationOrderByWithRelationInput = {
    [field]: sortDir === 'asc' ? 'asc' : 'desc',
  } as Prisma.MediaRegistrationOrderByWithRelationInput;

  const applications = await prisma.mediaRegistration.findMany({
    where,
    orderBy,
    skip: (pageNum - 1) * MEDIA_SEARCH_PAGE_SIZE,
    take: MEDIA_SEARCH_PAGE_SIZE,
  });

  return { success: true, applications, totalCount, currentPage: pageNum };
}
