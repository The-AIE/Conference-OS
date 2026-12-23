/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { withSerializableRetry, type SerializableRetryOptions } from "@/lib/prisma-retry";
import { parseCommunityPartnerNotes } from "@/lib/community-partners-core";
import { mergeCompAllotmentOverride } from "@/lib/sponsor-comp-tickets";
import { getCompTicketUsage } from "@/lib/services/sponsorship-read";

export class EventSponsorCustomBenefitsNotFoundError extends Error {}

type CustomBenefitsMutation<T> = {
  customBenefits: Record<string, unknown> | null;
  result: T;
};

/** Serialize every read-merge-write of EventSponsor.customBenefits. */
export async function updateEventSponsorCustomBenefits<T>(
  eventId: string,
  eventSponsorId: string,
  mutate: (input: {
    current: unknown;
    eventSponsor: {
      id: string;
      notes: string | null;
      tier: { name: string; price: number; kind: string };
    };
    tx: Prisma.TransactionClient;
  }) => Promise<CustomBenefitsMutation<T>>,
  options?: Pick<SerializableRetryOptions, "exhaustion">,
): Promise<T> {
  return withSerializableRetry(async (tx) => {
    const eventSponsor = await tx.eventSponsor.findFirst({
      where: { id: eventSponsorId, eventId },
      select: {
        id: true,
        customBenefits: true,
        notes: true,
        tier: { select: { name: true, price: true, kind: true } },
      },
    });
    if (!eventSponsor) {
      throw new EventSponsorCustomBenefitsNotFoundError(
        "Sponsorship not found for this event.",
      );
    }

    const mutation = await mutate({
      current: eventSponsor.customBenefits,
      eventSponsor,
      tx,
    });
    await tx.eventSponsor.update({
      where: { id: eventSponsor.id },
      data: {
        customBenefits:
          mutation.customBenefits === null
            ? Prisma.DbNull
            : (mutation.customBenefits as Prisma.InputJsonValue),
      },
    });
    return mutation.result;
  }, options);
}

/** Set or clear the organizer's comp-ticket override without losing other keys. */
export async function setCompTicketAllotmentOverride(
  eventId: string,
  eventSponsorId: string,
  allotment: number | null,
) {
  if (!eventId) throw new Error("eventId is required");
  if (allotment != null && (!Number.isFinite(allotment) || allotment < 0)) {
    throw new Error("Allotment must be a non-negative integer.");
  }
  await updateEventSponsorCustomBenefits(
    eventId,
    eventSponsorId,
    async ({ current, eventSponsor, tx }) => {
      if (
        allotment != null &&
        !parseCommunityPartnerNotes(eventSponsor.notes).isCommunityPartner
      ) {
        const usage = await getCompTicketUsage(eventSponsorId, tx);
        if (Math.floor(allotment) < usage.used) {
          throw new Error(
            `Cannot set allotment to ${Math.floor(allotment)}: ${usage.used} pass(es) already allocated.`,
          );
        }
      }
      return {
        customBenefits: mergeCompAllotmentOverride(current, allotment),
        result: undefined,
      };
    },
    { exhaustion: "typed" },
  );
  return prisma.eventSponsor.findFirstOrThrow({
    where: { id: eventSponsorId, eventId },
  });
}
