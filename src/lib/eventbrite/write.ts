/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-attendee EventBrite import writes (#1446).
 *
 * Registration create + answer upserts + ticket sold increment run inside
 * one `prisma.$transaction`. A mid-attendee failure rolls back so a re-run
 * retries the whole attendee instead of skipping a partial row.
 *
 * Network I/O (EventBrite HTTP, Clerk create-or-link) must stay outside
 * this function — `applyImport` resolves Clerk before calling the writer.
 */

import type { PrismaClient, RegistrationStatus } from "@prisma/client";
import type { RegistrationWriteInput, RegistrationWriter } from "./load";
import type { NormalizedEventbriteAttendee } from "./types";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

export function statusFor(attendee: {
  cancelled: boolean;
  refunded: boolean;
  checkedIn: boolean;
}): RegistrationStatus {
  if (attendee.cancelled || attendee.refunded) return "CANCELLED";
  if (attendee.checkedIn) return "CHECKED_IN";
  return "CONFIRMED";
}

function registrationCreateData(
  attendee: NormalizedEventbriteAttendee,
  eventId: string,
  ticketTypeId: string,
  clerkUserId: string,
) {
  return {
    eventId,
    ticketTypeId,
    clerkUserId,
    firstName: attendee.firstName,
    lastName: attendee.lastName,
    email: attendee.email,
    organization: attendee.organization,
    jobTitle: attendee.jobTitle,
    phone: attendee.phone,
    eventbriteAttendeeId: attendee.eventbriteAttendeeId,
    eventbriteOrderId: attendee.eventbriteOrderId,
    eventbriteBarcode: attendee.eventbriteBarcode,
    registrationSource: "EVENTBRITE" as const,
    paidAmountCents: attendee.paidAmountCents,
    checkInAt: attendee.checkInAt,
    status: statusFor(attendee),
    // Prefer EventBrite barcode as QR when present and unique-enough.
    ...(attendee.eventbriteBarcode
      ? { qrCode: `eb:${attendee.eventbriteBarcode}` }
      : {}),
  };
}

/**
 * Prisma writer used by the EventBrite attendee import CLI.
 *
 * Each `createRegistration` call is one attendee and one transaction.
 * Callers must not wrap a whole import batch in a single transaction.
 */
export function createPrismaWriter(prisma: PrismaClient): RegistrationWriter {
  return {
    async createRegistration(input: RegistrationWriteInput) {
      const { attendee, eventId, ticketTypeId, clerkUserId, questionIdsByLabel } =
        input;

      const registration = await prisma.$transaction(async (tx) => {
        const registration = await tx.registration.create({
          data: registrationCreateData(
            attendee,
            eventId,
            ticketTypeId,
            clerkUserId,
          ),
          select: { id: true },
        });

        for (const answer of attendee.answers) {
          const questionId =
            questionIdsByLabel.get(answer.questionLabel.trim().toLowerCase()) ??
            null;
          if (!questionId) continue;
          await tx.registrationAnswer.upsert({
            where: {
              registrationId_questionId: {
                registrationId: registration.id,
                questionId,
              },
            },
            create: {
              registrationId: registration.id,
              questionId,
              value: answer.value as object,
            },
            update: {
              value: answer.value as object,
            },
          });
        }

        // Bump sold count when mapping to a real ticket type (best-effort).
        await tx.ticketType.update({
          where: { id: ticketTypeId },
          data: { sold: { increment: 1 } },
        });

        return registration;
      });
      invalidatePublicTicketRemainingCounts();
      return registration;
    },
  };
}
