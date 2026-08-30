'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
import { revalidatePath } from 'next/cache';
import type { MediaRegistration, Prisma } from '@prisma/client';

const log = createLogger('media-registration');

/**
 * Public media credential application (#791).
 * Rate-limited, honeypot + bot gate, no email in logs (PII #95).
 */
export async function submitMediaRegistration(
  eventSlug: string,
  data: MediaRegistrationFormData
): Promise<{
  success: boolean;
  applicationId?: string;
  /** False when the application saved but the confirmation email failed to
   * send (Resend/network issue) — lets the confirmation page avoid claiming
   * an email went out when it didn't (#791 round 2 HIGH finding). */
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

  // Honeypot — pretend success so bots do not learn the trap (#499 pattern).
  if (typeof data.website === 'string' && data.website.length > 0) {
    return { success: true };
  }

  // #1666: return the normal action-result shape rather than letting the
  // error propagate — a Server Action masks an uncaught throw to a generic
  // 500 with no useful message for the caller.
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

    // #1248: optional sponsored press-credential slot on a media partner.
    // Null/empty preserves the independent #791 journalist flow exactly.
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

    // Confirmation email uses the applicant address for delivery only —
    // never written to logs (error path below omits email). sendEmail()
    // returns {success:false} rather than throwing on delivery failure —
    // capture it so the caller can tell the confirmation page not to claim
    // an email went out when it didn't (#791 round 2 HIGH finding). Never
    // log the address itself (PII #95); the application id is enough to
    // correlate.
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

    // Activity payload: names/outlet only — no email field (PII #95 spirit).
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
    // Do not log request body or email — PII (#95).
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
  reviewNotes?: string | null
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
    // the actual authority: the atomic `updateMany` below re-asserts
    // SUBMITTED at write time regardless of what this read saw.
    return { success: false, error: transition.error };
  }

  const notes =
    typeof reviewNotes === 'string' && reviewNotes.trim().length > 0
      ? reviewNotes.trim().slice(0, 2000)
      : null;

  // Atomic compare-and-set (#791 round 2 BLOCKER finding): the earlier
  // read-then-write let two near-simultaneous decisions (an approve and a
  // deny racing, or a double-click) both pass the `fromStatus === SUBMITTED`
  // check above before either had written, so both could succeed with
  // last-writer-wins and contradictory applicant emails. Re-asserting
  // `status: 'SUBMITTED'` in the `where` — not just the `id` — makes the
  // transition itself the gate: only the request whose `updateMany`
  // actually flips a still-SUBMITTED row wins, exactly one writer, ever.
  // Same claim-and-check shape as `src/inngest/project-task-reminders.ts`
  // (#972 round 10).
  const claim = await prisma.mediaRegistration.updateMany({
    where: { id: applicationId, status: 'SUBMITTED' },
    data: {
      status,
      reviewedBy: actorId,
      reviewNotes: notes ?? application.reviewNotes,
    },
  });

  if (claim.count !== 1) {
    // Someone else's decision (or another tab/click from this same admin)
    // already won the transition between our read above and this write.
    // A clear error instead of a silent no-op — the caller must not record
    // activity or send an email for a decision that didn't actually happen.
    return {
      success: false,
      error: 'This application has already been decided.',
    };
  }

  const eventName = ACTIVITY_EVENT_NAMES[
    status === 'APPROVED' ? 'mediaApplicationApproved' : 'mediaApplicationDenied'
  ];
  const fullName = `${application.firstName} ${application.lastName}`.trim();

  await recordActivity({
    eventId: application.eventId,
    name: eventName,
    summary:
      status === 'APPROVED'
        ? `Media credentials approved: ${fullName} (${application.outlet})`
        : `Media credentials denied: ${fullName} (${application.outlet})`,
    subject: { kind: 'media_application', id: application.id },
    fields: {
      firstName: application.firstName,
      lastName: application.lastName,
      outlet: application.outlet,
      status,
      mediaRegistrationId: application.id,
      // Email intentionally omitted from activity payload (PII #95).
    },
    actorType: 'HUMAN',
    actorId,
    idempotencyKey: `${eventName}:${application.id}`,
  });

  const safeFirst = escapeHtml(application.firstName);
  const safeEvent = escapeHtml(application.event.name);
  const safeOutlet = escapeHtml(application.outlet);

  const emailResult =
    status === 'APPROVED'
      ? await sendEmail({
          to: application.email,
          subject: `Media credentials approved: ${application.event.name}`,
          html: `
        <h2>You're approved</h2>
        <p>Dear ${safeFirst},</p>
        <p>Your media credentials request for <strong>${safeEvent}</strong>
        (${safeOutlet}) has been approved. We will follow up with access details
        and resources when they are ready.</p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
        })
      : await sendEmail({
          to: application.email,
          subject: `Media application update: ${application.event.name}`,
          html: `
        <h2>Media application update</h2>
        <p>Dear ${safeFirst},</p>
        <p>Thank you for applying for media credentials for
        <strong>${safeEvent}</strong>. After review, we are not able to approve
        this request at this time.</p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
        });

  // The DB transition already committed above and must stay terminal even
  // if the notification fails — but a failure must not be silent (#791
  // round 2 HIGH finding). Log loudly with the application id only, never
  // the email address (PII #95), and hand `emailSent` back to the caller so
  // the organizer UI can say so instead of implying delivery succeeded.
  if (!emailResult.success) {
    log.warn('Media decision notification email failed to send', {
      code: emailResult.code,
      mediaRegistrationId: application.id,
      eventId: application.eventId,
      status,
    });
  }

  if (application.event.slug) {
    revalidatePath(`/organizer/events/${application.event.slug}/media`);
  }

  return { success: true, emailSent: emailResult.success };
}

/**
 * Organizer/admin only: revoke a press-kit token (#793).
 * Atomic compare-and-set: only an APPROVED, not-yet-revoked row flips.
 * The public resources page 404s the moment `revokedAt` is set.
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
 * Organizer/admin only: approve or deny a media application.
 * Conversion to a comped Registration is intentionally out of scope (#792).
 */
export async function updateMediaRegistrationStatus(
  applicationId: string,
  status: 'APPROVED' | 'DENIED',
  reviewNotes?: string | null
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

    return await decideMediaRegistration(
      applicationId,
      status,
      actorId,
      reviewNotes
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
  reviewNotes?: string | null
): Promise<{
  success: boolean;
  error?: string;
  updatedCount?: number;
  errors?: string[];
  /** Ids that actually transitioned — lets the caller reconcile its
   * selection against a partial failure instead of assuming all-or-nothing
   * (#791 round 2 MEDIUM finding). */
  succeededIds?: string[];
  /** Count of successful decisions whose notification email failed to
   * send (round-3 review finding: the single-row path reports this
   * honestly via `emailSent`, but the bulk path was discarding it and
   * reporting an unqualified success even when every email silently
   * failed). Absent/0 means no known email failures among the successes. */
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

    let updatedCount = 0;
    let emailFailedCount = 0;
    const succeededIds: string[] = [];
    const errors: string[] = [];
    for (const id of applicationIds) {
      const result = await decideMediaRegistration(
        id,
        status,
        actorId,
        reviewNotes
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
 * Organizer/admin only — POST-based server action backing the approval
 * queue's free-text search (#791 round 2 HIGH finding). The previous
 * implementation pushed the raw query — including when an organizer
 * searched by applicant email, itself PII (#95) — into `?q=` on the page
 * URL, where it lands in browser history and request telemetry outside
 * Sentry's request-body/header scrubbing (`src/lib/sentry/init.ts`, which
 * does not touch URLs). A Server Action call keeps the query in a POST
 * body instead, so it never appears in a URL at all. Mirrors the
 * status/sort/page validation in `page.tsx`'s server-rendered (no-search)
 * query.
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
