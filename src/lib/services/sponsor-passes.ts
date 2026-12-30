/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sponsor comp-pass commands: allocate, mark sent, revoke and claim.
 * Moved unchanged from `sponsorship.ts` (#861), which re-exports them.
 */

import { withSerializableRetryWithClient } from "@/lib/prisma-retry";
import { prisma } from "@/lib/db";
import { rethrowPartnerCompAllocationError } from '@/lib/services/sponsorship-public-errors';
import { z } from "zod";
import {
  buildCompClaimPath,
  buildCompClaimUrl,
  hashCompClaimToken,
  isCompClaimTokenShape,
  issueCompClaimToken,
  compClaimUnavailableReason,
} from "@/lib/sponsor-comp-tickets";
import { isDriverSerializationConflict } from "@/lib/serializable-retry-policy";
import { CLAIM_UNAVAILABLE, sponsorClaimRequirements } from "@/lib/services/sponsor-claim-requirements";
import { sponsorPassAvailability } from "@/lib/services/sponsor-pass-availability";
import { appError } from "@/lib/errors";
import { assertCanConsumeSponsorPasses } from "@/lib/partner-pass-budget";
import {
  createRegistrationInInventoryTransaction,
  runInventoryTransaction,
  TicketInventoryError,
} from "@/app/(public)/events/[eventSlug]/register/inventory";
import { assertNoActiveRegistration } from "@/lib/registrations/existing";
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";
import { toRegistrationAnswerCreateRows } from "@/lib/registration-answer-encryption";
import { getCompTicketUsage } from "@/lib/services/sponsorship-read";
import { requireEventId } from "@/lib/services/sponsorship-guards";

const COMP_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const allocateCompTicketsSchema = z.object({
  eventId: z.string().min(1),
  eventSponsorId: z.string().min(1),
  ticketTypeId: z.string().min(1),
  count: z.number().int().min(1).max(100),
  /** Optional absolute expiry; omit for no expiry. */
  expiresAt: z.date().nullable().optional(),
});

export type AllocatedCompTicket = {
  id: string;
  claimToken: string;
  claimPath: string;
  claimUrl: string;
  ticketTypeId: string | null;
  claimTokenExpiresAt: Date | null;
  status: "ALLOCATED";
};

/**
 * Generate per-seat SponsorCompTicket rows with hashed claim tokens.
 * Enforces allotment: used + count must not exceed allotment.
 * Returns raw tokens once (never stored).
 */
export async function allocateCompTickets(input: z.infer<typeof allocateCompTicketsSchema>) { return allocateCompTicketsWithClient(prisma, input); }
export async function allocateCompTicketsWithClient(client: Pick<typeof prisma, "$transaction" | "eventSponsor" | "ticketType">, input: z.infer<typeof allocateCompTicketsSchema>) {
  const data = allocateCompTicketsSchema.parse(input);
  requireEventId(data.eventId);

  const es = await client.eventSponsor.findFirst({
    where: { id: data.eventSponsorId, eventId: data.eventId },
    select: {
      id: true,
      eventId: true,
      event: {
        select: { id: true, slug: true },
      },
    },
  });
  if (!es) {
    throw new Error("Sponsorship not found for this event.");
  }

  const ticketType = await client.ticketType.findFirst({
    where: { id: data.ticketTypeId, eventId: data.eventId },
    select: {
      id: true,
      name: true,
    },
  });
  if (!ticketType) {
    throw new Error("Ticket type not found for this event.");
  }

  // Serializable so two concurrent allocate calls cannot overshoot allotment.
  try {
    return await withSerializableRetryWithClient(client, async (tx) => {
      const budget = await assertCanConsumeSponsorPasses(tx, {
        eventId: data.eventId,
        eventSponsorId: es.id,
        count: data.count,
      });
      const available = await sponsorPassAvailability(tx, {
        eventId: data.eventId, eventSponsorId: es.id,
      }, budget.remaining);
      if (available !== null && (available.get(ticketType.id) ?? 0) < data.count) {
        throw appError("ERR_API_001", { message: "That ticket type or quantity is unavailable." });
      }
      const created: AllocatedCompTicket[] = [];
      for (let i = 0; i < data.count; i += 1) {
        const issued = issueCompClaimToken({
          expiresAt: data.expiresAt ?? null,
        });
        const row = await tx.sponsorCompTicket.create({
          data: {
            eventSponsorId: es.id,
            eventId: es.eventId,
            ticketTypeId: ticketType.id,
            claimTokenHash: issued.tokenHash,
            claimTokenExpiresAt: issued.expiresAt,
            status: "ALLOCATED",
          },
          select: {
            id: true,
            ticketTypeId: true,
            claimTokenExpiresAt: true,
            status: true,
          },
        });
        created.push({
          id: row.id,
          claimToken: issued.token,
          claimPath: buildCompClaimPath(es.event.slug, issued.token),
          claimUrl: buildCompClaimUrl(es.event.slug, issued.token),
          ticketTypeId: row.ticketTypeId,
          claimTokenExpiresAt: row.claimTokenExpiresAt,
          status: "ALLOCATED",
        });
      }
      const usage = await getCompTicketUsage(es.id, tx);
      return { seats: created, usage };
    }, { classifier: "driver", exhaustion: "typed" });
  } catch (error) {
    rethrowPartnerCompAllocationError(error);
  }
}

/**
 * Mark an open seat as SENT (optional lifecycle step after sharing the link).
 */
export async function markCompTicketSent(eventId: string, compTicketId: string) {
  requireEventId(eventId);
  const existing = await prisma.sponsorCompTicket.findFirst({
    where: { id: compTicketId, eventId, status: { in: ["ALLOCATED", "SENT"] } },
    select: { id: true, eventSponsorId: true, claimTokenHash: true },
  });
  if (!existing) throw new Error("Pass not found or is no longer open.");
  const updated = await prisma.sponsorCompTicket.updateMany({
    where: {
      id: compTicketId,
      eventId,
      eventSponsorId: existing.eventSponsorId,
      claimTokenHash: existing.claimTokenHash,
      // Assigned seats require the versioned, audited assignment command.
      assigneeEmail: null, assigneeName: null, lastSentAt: null, claimedByEmail: null,
      claimedByRegistrationId: null,
      status: { in: ["ALLOCATED", "SENT"] },
    },
    data: { status: "SENT" },
  });
  if (updated.count !== 1) {
    throw new Error("Pass not found or is no longer open.");
  }
  return prisma.sponsorCompTicket.findFirstOrThrow({ where: { id: compTicketId, eventId } });
}

/**
 * Revoke an unclaimed seat; frees allotment capacity.
 * Claimed seats cannot be revoked (cancel the registration separately).
 */
export async function revokeCompTicket(eventId: string, compTicketId: string) {
  requireEventId(eventId);
  const row = await prisma.sponsorCompTicket.findFirst({
    where: { id: compTicketId, eventId },
    select: { id: true, status: true, eventSponsorId: true, claimTokenHash: true },
  });
  if (!row) throw new Error("Pass not found for this event.");
  if (row.status === "CLAIMED") {
    throw new Error("Claimed passes cannot be revoked; cancel the registration instead.");
  }
  if (row.status === "REVOKED") return { id: row.id, status: row.status };
  const updated = await prisma.sponsorCompTicket.updateMany({
    where: {
      id: compTicketId, eventId, status: row.status, eventSponsorId: row.eventSponsorId,
      claimTokenHash: row.claimTokenHash, claimedByRegistrationId: null,
      // Assigned seats require the versioned, audited assignment command.
      assigneeEmail: null, assigneeName: null, lastSentAt: null, claimedByEmail: null,
    },
    data: { status: "REVOKED" },
  });
  if (updated.count !== 1) throw new Error("Pass not found for this event.");
  return prisma.sponsorCompTicket.findFirstOrThrow({ where: { id: compTicketId, eventId } });
}

export type ClaimCompTicketInput = {
  claimToken: string;
  eventSlug: string;
  firstName: string;
  lastName: string;
  email: string;
  answers?: RegistrationAnswerInput;
};

/**
 * Public redemption: validate token hash + status + expiry, create a real
 * unpaid Registration (CONFIRMED, paidAmountCents 0), mark seat CLAIMED.
 */
export async function claimCompTicket(input: ClaimCompTicketInput): Promise<{
  registrationId: string;
  eventId: string;
  eventSlug: string;
}> {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim().toLowerCase();
  if (
    !firstName ||
    !lastName ||
    firstName.length > 100 ||
    lastName.length > 100 ||
    !COMP_EMAIL.test(email) ||
    email.length > 320
  ) {
    throw new Error("Enter a valid attendee name and email.");
  }
  if (!isCompClaimTokenShape(input.claimToken)) {
    throw new Error("This claim link is invalid.");
  }

  const tokenHash = hashCompClaimToken(input.claimToken);

  try {
    const result = await runInventoryTransaction(async (tx) => {
      const event = await tx.event.findUnique({
        where: { slug: input.eventSlug },
        select: { id: true, slug: true },
      });
      // A slug that does not resolve is not an event. Fail before any write.
      if (!event) throw new Error("CLAIM:This claim link is invalid.");

      const seat = await tx.sponsorCompTicket.findFirst({
        where: { claimTokenHash: tokenHash, eventId: event.id },
        include: {
          event: {
            select: {
              id: true,
              slug: true,
              name: true,
            },
          },
        },
      });
      if (!seat || seat.eventId !== event.id) {
        throw new Error("CLAIM:This claim link is invalid.");
      }

      const unavailable = compClaimUnavailableReason({
        status: seat.status,
        claimTokenExpiresAt: seat.claimTokenExpiresAt,
        eventSlug: seat.event.slug,
        expectedEventSlug: input.eventSlug,
      });
      if (unavailable) throw new Error(`CLAIM:${unavailable}`);

      if (!seat.ticketTypeId) {
        throw new Error("CLAIM:This pass is not bound to a ticket type.");
      }

      const questions = await tx.registrationQuestion.findMany({
        where: { eventId: seat.eventId, active: true },
        select: {
          id: true,
          label: true,
          helpText: true,
          type: true,
          options: true,
          required: true,
          displayOrder: true,
          ticketTypeIds: true,
          conditionalQuestionId: true,
          conditionalEquals: true,
        },
      });
      const requirements = await sponsorClaimRequirements(tx, {
        eventId: event.id, eventSponsorId: seat.eventSponsorId, ticketTypeId: seat.ticketTypeId,
      }, questions).catch((error: unknown) => {
        if (isDriverSerializationConflict(error)) throw error;
        return null;
      });
      if (!requirements) throw new Error(`CLAIM:${CLAIM_UNAVAILABLE}`);
      const validation = validateRegistrationAnswers(
        requirements.questions,
        seat.ticketTypeId,
        input.answers ?? {}
      );
      if (!validation.ok) throw new Error(`CLAIM:${validation.error}`);

      // Hidden questions are omitted by general validation, even for forged answers.
      if (requirements.trainingId !== null) {
        const trainingId = requirements.trainingId;
        const stored = validation.values.find(answer => answer.questionId === trainingId)?.value;
        const submitted = input.answers?.[trainingId];
        // General SELECT validation trims input before checking membership.
        // A stale or direct submission must not resolve to a different option.
        if (stored === undefined || (Array.isArray(stored)
          ? !Array.isArray(submitted) || stored.length !== submitted.length || stored.some((v, i) => v !== submitted[i])
          : stored !== submitted)) {
          throw new Error("CLAIM:Select a training option for this pass.");
        }
      }

      // Leave a sponsor pass unclaimed when its email already owns a registration.
      await assertNoActiveRegistration(seat.eventId, email, tx);

      // Create real registration without payment; occupies inventory.
      // requireTicketSalesOpen: false — comps redeem even when public sales close.
      const registration = await createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: false,
        data: {
          eventId: seat.eventId,
          ticketTypeId: seat.ticketTypeId,
          clerkUserId: `sponsor_comp_${seat.id}`,
          firstName,
          lastName,
          email,
          status: "CONFIRMED",
          paidAmountCents: 0,
          organization: null,
        },
      });

      if (validation.values.length) {
        await tx.registrationAnswer.createMany({
          data: toRegistrationAnswerCreateRows(
            registration.id,
            validation.values,
            questions
          ),
        });
      }

      const claimed = await tx.sponsorCompTicket.updateMany({
        where: {
          id: seat.id,
          eventId: event.id,
          eventSponsorId: seat.eventSponsorId,
          ticketTypeId: seat.ticketTypeId,
          claimTokenHash: tokenHash,
          claimTokenExpiresAt: seat.claimTokenExpiresAt
            ? { equals: seat.claimTokenExpiresAt, gt: new Date() }
            : null,
          status: { in: ["ALLOCATED", "SENT"] },
          claimedByRegistrationId: null,
        },
        data: {
          status: "CLAIMED",
          claimedByEmail: email,
          claimedByRegistrationId: registration.id,
        },
      });
      // The write may have waited on a row lock after its timestamp was
      // captured. Throw inside the transaction so the seat, registration,
      // answers and inventory all roll back together on expiry.
      if (seat.claimTokenExpiresAt && seat.claimTokenExpiresAt.getTime() <= Date.now()) {
        throw new Error("CLAIM:This claim link has expired.");
      }
      if (claimed.count !== 1) {
        await tx.registration.update({
          where: { id: registration.id },
          data: { status: "CANCELLED" },
        });
        throw new Error("CLAIM:This complimentary pass has already been claimed.");
      }

      return {
        registrationId: registration.id,
        eventId: seat.eventId,
        eventSlug: seat.event.slug,
      };
    });
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CLAIM:")) {
      throw new Error(error.message.slice(6));
    }
    if (error instanceof TicketInventoryError) {
      throw new Error(error.message);
    }
    throw error;
  }
}
