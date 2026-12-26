/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import type { SponsorAccess } from "@/lib/sponsor-access";
import { sponsorEventDealSubjectPredicates } from "@/lib/crm/sponsorship-workspace-read";

// Read through the authorized EventSponsor. Both the explicit link and the
// organizer's CRM subject must point to this deal. Never select free-text notes.
export function sponsorDeliverablesSelect(grant: SponsorAccess) {
  return {
    where: {
      eventId: grant.eventId,
      eventSponsorId: grant.id,
      OR: [...sponsorEventDealSubjectPredicates(grant.id)],
    },
    select: { id: true, name: true, dueAt: true, status: true },
    orderBy: [
      { dueAt: { sort: "asc", nulls: "last" } },
      { name: "asc" },
      { id: "asc" },
    ],
  } satisfies Prisma.CrmDeliverableFindManyArgs;
}
