/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { parseCommunityPartnerNotes } from "@/lib/community-partners-core";

type PartnerLink =
  | { status: "unlinked" | "invalid" }
  | { status: "typed" | "notes"; affiliateOrganizationId: string };

// Free text can discuss the marker, including after a real marker. Only
// lines starting with the reserved bracketed token can describe a link.
// Parse just that line so whitespace cannot join a split marker across lines.
export function partnerLinkMarker(notes: string | null | undefined) {
  const lines = notes
    ?.split(/[\r\n\u2028\u2029]/)
    .filter(line => /^\s*\[cos:communityPartner\b/.test(line)) ?? [];
  if (lines.length > 1) return null;
  return parseCommunityPartnerNotes(lines[0]?.trim());
}

/**
 * Resolve a sponsorship within an already authorized event. This describes
 * the association only. Callers making decisions should use their transaction
 * snapshot and apply their own authorization and quota checks.
 */
export async function readCommunityPartnerLink(
  db: Pick<Prisma.TransactionClient, "eventSponsor" | "affiliateOrganization">,
  eventId: string,
  eventSponsorId: string,
): Promise<PartnerLink> {
  if (!eventId || !eventSponsorId) return { status: "invalid" };
  const sponsor = await db.eventSponsor.findFirst({
    where: { eventId, id: eventSponsorId },
    select: { affiliateOrganizationId: true, notes: true },
  });
  if (!sponsor) return { status: "invalid" };
  const forward = partnerLinkMarker(sponsor.notes);
  if (!forward) return { status: "invalid" };
  const typed = sponsor.affiliateOrganizationId !== null;
  const id = sponsor.affiliateOrganizationId ?? forward.affiliateOrgId;
  if (!id) return { status: typed || forward.isCommunityPartner ? "invalid" : "unlinked" };

  const org = await db.affiliateOrganization.findFirst({
    where: { eventId, id },
    select: { notes: true, eventSponsor: { select: { id: true } } },
  });
  if (!org || (org.eventSponsor?.id ?? null) !== (typed ? eventSponsorId : null)) {
    return { status: "invalid" };
  }
  const reverse = partnerLinkMarker(org.notes);
  if (!reverse) return { status: "invalid" };
  // A legacy pair needs both markers. A typed pair accepts plain notes,
  // but never follows an inconsistent or ambiguous marker in either record.
  if (!typed && (!forward.isCommunityPartner || !reverse.isCommunityPartner)) return { status: "invalid" };
  if (
    (forward.isCommunityPartner && forward.affiliateOrgId !== id) ||
    (reverse.isCommunityPartner && reverse.eventSponsorId !== eventSponsorId) ||
    (forward.eventSponsorId !== null && forward.eventSponsorId !== eventSponsorId) ||
    (reverse.affiliateOrgId !== null && reverse.affiliateOrgId !== id)
  ) return { status: "invalid" };

  return { status: typed ? "typed" : "notes", affiliateOrganizationId: id };
}
