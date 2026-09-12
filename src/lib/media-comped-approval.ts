/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #792: approve a media application into a comped Registration, or deny
 * with a decline email and no registration. Called from the organizer
 * media server actions.
 */

import { nanoid } from 'nanoid';
import { revalidatePath } from 'next/cache';
import type { MediaRegistration } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { escapeHtml } from '@/lib/safe-html';
import { createLogger } from '@/lib/logger';
import { assertEligibleMediaTicketType } from '@/lib/media-registration';
import { mediaResourcesPath } from '@/lib/media-resources';
import { publicAppUrl } from '@/lib/public-app-url';
import { buildConfirmationUrl } from '@/lib/confirmation-token';
import { sendEmail } from '@/lib/resend';
import { notifySlackRegistrationConfirmed } from '@/lib/integrations/slack-notifications';
import { notifyDiscordRegistrationConfirmed } from '@/lib/integrations/discord-notifications';
import {
  runInventoryTransaction,
  createRegistrationInInventoryTransaction,
  TicketInventoryError,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import {
  AlreadyRegisteredError,
  assertNoActiveRegistration,
  DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE,
} from '@/lib/registrations/existing';

const log = createLogger('media-comped-approval');

class AlreadyApprovedError extends Error {}
class IneligibleMediaTicketTypeError extends Error {}

export type MediaApplicationWithEvent = MediaRegistration & {
  event: { id: string; name: string; slug: string };
};

export type MediaDecisionResult = {
  success: boolean;
  error?: string;
  emailSent?: boolean;
};

function revalidateMediaPaths(slug: string | null | undefined) {
  if (!slug) return;
  revalidatePath(`/organizer/events/${slug}/media`);
  revalidatePath(`/organizer/events/${slug}/registrations`);
}

/**
 * Approves a media application into a real, comped Registration on a
 * $0 / isComped ticket type. Mirrors scholarship approval: two-layer
 * idempotency (early return + Serializable re-check) and
 * createRegistrationInInventoryTransaction as the inventory source of truth.
 */
export async function approveMediaApplication(
  application: MediaApplicationWithEvent,
  approvedTicketTypeId: string,
  actorId: string,
  notes: string | null
): Promise<MediaDecisionResult> {
  if (application.status === 'APPROVED') {
    return { success: false, error: 'Application is already approved' };
  }

  const ticketType = await prisma.ticketType.findUnique({
    where: { id: approvedTicketTypeId },
    select: {
      id: true,
      eventId: true,
      name: true,
      isComped: true,
      price: true,
    },
  });

  const eligible = assertEligibleMediaTicketType(
    ticketType,
    application.eventId
  );
  if (!eligible.ok) {
    return { success: false, error: eligible.error };
  }

  let registration;
  try {
    registration = await runInventoryTransaction(async (tx) => {
      const current = await tx.mediaRegistration.findUnique({
        where: { id: application.id },
        select: { status: true },
      });
      if (!current || current.status === 'APPROVED') {
        throw new AlreadyApprovedError('Application is already approved');
      }
      if (current.status !== 'SUBMITTED') {
        throw new AlreadyApprovedError(
          'This application has already been decided.'
        );
      }

      const liveTicket = await tx.ticketType.findUnique({
        where: { id: approvedTicketTypeId },
        select: { eventId: true, isComped: true, price: true, name: true },
      });
      const liveEligible = assertEligibleMediaTicketType(
        liveTicket,
        application.eventId
      );
      if (!liveEligible.ok) {
        throw new IneligibleMediaTicketTypeError(liveEligible.error);
      }

      // #2001: no second ticket for someone already registered on this email.
      await assertNoActiveRegistration(application.eventId, application.email, tx);

      const reg = await createRegistrationInInventoryTransaction(tx, {
        data: {
          eventId: application.eventId,
          ticketTypeId: approvedTicketTypeId,
          clerkUserId: `media_${nanoid()}`,
          firstName: application.firstName,
          lastName: application.lastName,
          email: application.email,
          organization: application.outlet,
          jobTitle: application.roleTitle,
          isMediaCredential: true,
          status: 'CONFIRMED',
        },
      });

      const claimed = await tx.mediaRegistration.updateMany({
        where: { id: application.id, status: 'SUBMITTED' },
        data: {
          status: 'APPROVED',
          reviewedBy: actorId,
          reviewNotes: notes ?? application.reviewNotes,
          registrationId: reg.id,
        },
      });
      if (claimed.count !== 1) {
        throw new AlreadyApprovedError(
          'This application has already been decided.'
        );
      }

      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId,
          action: 'media.approve',
          entityType: 'MediaRegistration',
          entityId: application.id,
          diff: {
            previousStatus: application.status,
            status: 'APPROVED',
            approvedTicketTypeId,
            registrationId: reg.id,
            eventId: application.eventId,
          },
        },
      });

      return reg;
    });
  } catch (error) {
    if (error instanceof TicketInventoryError) {
      return {
        success: false,
        error:
          error.code === 'TICKET_SOLD_OUT'
            ? `"${ticketType?.name ?? 'That ticket type'}" has no availability left`
            : error.message,
      };
    }
    if (
      error instanceof AlreadyApprovedError ||
      error instanceof IneligibleMediaTicketTypeError
    ) {
      return { success: false, error: error.message };
    }
    if (error instanceof AlreadyRegisteredError) {
      return { success: false, error: DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE };
    }
    throw error;
  }

  const fullName = `${application.firstName} ${application.lastName}`.trim();
  await recordActivity({
    eventId: application.eventId,
    name: ACTIVITY_EVENT_NAMES.mediaApplicationApproved,
    summary: `Media credentials approved: ${fullName} (${application.outlet})`,
    subject: { kind: 'media_application', id: application.id },
    fields: {
      firstName: application.firstName,
      lastName: application.lastName,
      outlet: application.outlet,
      status: 'APPROVED',
      mediaRegistrationId: application.id,
      registrationId: registration.id,
    },
    actorType: 'HUMAN',
    actorId,
    idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaApplicationApproved}:${application.id}`,
  });

  const resourcesUrl = publicAppUrl(
    mediaResourcesPath(application.event.slug, application.accessToken)
  );
  const confirmationUrl = buildConfirmationUrl(
    application.event.slug,
    registration.id,
    { baseUrl: publicAppUrl('/') }
  );
  const safeFirst = escapeHtml(application.firstName);
  const safeEvent = escapeHtml(application.event.name);
  const safeOutlet = escapeHtml(application.outlet);
  const safeResources = escapeHtml(resourcesUrl);
  const safeConfirm = escapeHtml(confirmationUrl);
  const safeQr = escapeHtml(registration.qrCode);

  const emailResult = await sendEmail({
    to: application.email,
    subject: `Media credentials approved: ${application.event.name}`,
    html: `
        <h2>You're approved</h2>
        <p>Dear ${safeFirst},</p>
        <p>Your media credentials request for <strong>${safeEvent}</strong>
        (${safeOutlet}) has been approved. You're confirmed — no further
        payment or registration needed.</p>
        <p>Press kit and resources:<br/>
        <a href="${safeResources}">${safeResources}</a></p>
        <p>Your badge / check-in QR:<br/>
        <a href="${safeConfirm}">${safeConfirm}</a></p>
        <p>Check-in code: <code>${safeQr}</code></p>
        <p>Best regards,<br/>The ${safeEvent} Team</p>
      `,
  });

  if (!emailResult.success) {
    log.warn('Media decision notification email failed to send', {
      code: emailResult.code,
      mediaRegistrationId: application.id,
      eventId: application.eventId,
      status: 'APPROVED',
    });
  }

  await notifySlackRegistrationConfirmed({
    eventId: application.eventId,
    sourceKey: `registration:${registration.id}`,
  });
  await notifyDiscordRegistrationConfirmed({
    eventId: application.eventId,
    sourceKey: `registration:${registration.id}`,
  });

  revalidateMediaPaths(application.event.slug);
  return { success: true, emailSent: emailResult.success };
}

/**
 * Denial: courteous decline email, no Registration created (#792 AC).
 * Atomic compare-and-set on SUBMITTED so a concurrent approve cannot also
 * win last-writer-wins (#791).
 */
export async function denyMediaApplication(
  application: MediaApplicationWithEvent,
  actorId: string,
  notes: string | null
): Promise<MediaDecisionResult> {
  const claim = await prisma.mediaRegistration.updateMany({
    where: { id: application.id, status: 'SUBMITTED' },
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

  const fullName = `${application.firstName} ${application.lastName}`.trim();
  await recordActivity({
    eventId: application.eventId,
    name: ACTIVITY_EVENT_NAMES.mediaApplicationDenied,
    summary: `Media credentials denied: ${fullName} (${application.outlet})`,
    subject: { kind: 'media_application', id: application.id },
    fields: {
      firstName: application.firstName,
      lastName: application.lastName,
      outlet: application.outlet,
      status: 'DENIED',
      mediaRegistrationId: application.id,
    },
    actorType: 'HUMAN',
    actorId,
    idempotencyKey: `${ACTIVITY_EVENT_NAMES.mediaApplicationDenied}:${application.id}`,
  });

  const safeFirst = escapeHtml(application.firstName);
  const safeEvent = escapeHtml(application.event.name);

  const emailResult = await sendEmail({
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

  if (!emailResult.success) {
    log.warn('Media decision notification email failed to send', {
      code: emailResult.code,
      mediaRegistrationId: application.id,
      eventId: application.eventId,
      status: 'DENIED',
    });
  }

  revalidateMediaPaths(application.event.slug);
  return { success: true, emailSent: emailResult.success };
}
