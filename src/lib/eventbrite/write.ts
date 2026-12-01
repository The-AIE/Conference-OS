/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Create each attendee's registration, answers, and sold-count increment in one transaction so
 * retries cannot skip a partial import. Resolve Eventbrite and Clerk network work before calling
 * this writer.
 */

import type { PrismaClient, RegistrationStatus } from "@prisma/client";
import type { RegistrationWriteInput, RegistrationWriter } from "./load";
import { toRegistrationAnswerCreateRows } from "@/lib/registration-answer-encryption";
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
          const [row] = toRegistrationAnswerCreateRows(registration.id,
            [{ questionId, value: answer.value == null ? '' : typeof answer.value === 'boolean' || typeof answer.value === 'number' ? String(answer.value) : answer.value }],
            [{ id: questionId, label: answer.questionLabel }]);
          await tx.registrationAnswer.upsert({
            where: {
              registrationId_questionId: {
                registrationId: registration.id,
                questionId,
              },
            },
            create: row,
            update: { value: row.value },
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
