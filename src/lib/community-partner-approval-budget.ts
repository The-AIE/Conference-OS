/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { readCommunityPartnerLink } from "@/lib/community-partner-link";
import {
  encodeCommunityPartnerNotes, isCommunityPartnerTier, parseCommunityPartnerNotes,
} from "@/lib/community-partners-core";
import { readAffiliatePartnerPassBudget, readSponsorPassBudget } from "@/lib/partner-pass-budget";

type Match = {
  eventId: string;
  applicationId: string;
  reviewedBy: string;
  eventSponsorId: string;
  affiliateOrganizationId: string;
};

/** The only refusal this step raises itself. Database errors pass through unchanged. */
export class ApprovalBudgetError extends Error {}

function conflict(): never {
  throw new ApprovalBudgetError("Community partner budget could not be verified.");
}

function linksIn(notes: string | null) {
  return (notes ?? "").split(/[\r\n\u2028\u2029]/)
    .map(line => parseCommunityPartnerNotes(line.trim()));
}

function ensureMarker(notes: string | null, marker: string, compatible: boolean) {
  if (compatible) return notes;
  // Never overwrite, trim or duplicate an existing structured line. The
  // #869 reader has already checked conflicts, including indented markers.
  if (notes?.split(/[\r\n\u2028\u2029]/).some(line => /^\s*\[cos:communityPartner\b/.test(line))) {
    return conflict();
  }
  return notes ? marker + "\n" + notes : marker;
}

/**
 * Internal step of #888. Call only inside the winning authorized serializable
 * approval transaction, after binding its exact match. Propagate failures
 * so even the decision rolls back. Never invoke on an approval replay.
 * A fresh pair must already have its #869 typed link. A legacy pair may
 * keep its reciprocal markers. This step has no quota or seat write.
 */
export async function ensureApprovalPassBudget(tx: Prisma.TransactionClient, input: Match) {
  const { eventId, applicationId, reviewedBy, eventSponsorId, affiliateOrganizationId } = input;
  if (!eventId || !applicationId || !reviewedBy || !eventSponsorId || !affiliateOrganizationId) return conflict();
  const decision = await tx.communityPartnerApplication.findFirst({
    where: { id: applicationId, eventId, eventSponsorId, reviewedBy, status: "APPROVED",
      event: { OR: [{ demoMode: false }, { demoMode: null }] } },
    select: { id: true },
  });
  if (!decision) return conflict();
  const link = await readCommunityPartnerLink(tx, eventId, eventSponsorId);
  if ((link.status !== "typed" && link.status !== "notes") ||
      link.affiliateOrganizationId !== affiliateOrganizationId) return conflict();

  const company = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: { notes: true,
      tier: { select: { name: true, price: true, kind: true, eventId: true } } },
  });
  const org = await tx.affiliateOrganization.findFirst({
    where: { id: affiliateOrganizationId, eventId }, select: { notes: true },
  });
  // A shared tier with no event is accepted, as on the page and discount code paths.
  if (!company || !org || (company.tier.eventId !== null && company.tier.eventId !== eventId) ||
      !isCommunityPartnerTier(company.tier)) return conflict();

  // A prior one-way note can still account for issued seats. Do not hide
  // those grants by attaching a competing owner to the same allowance.
  const others = await tx.eventSponsor.findMany({
    where: { eventId, id: { not: eventSponsorId }, notes: { contains: "cos:communityPartner" } },
    select: { notes: true },
  });
  const affiliates = await tx.affiliateOrganization.findMany({
    where: { eventId, id: { not: affiliateOrganizationId }, notes: { contains: "cos:communityPartner" } },
    select: { notes: true },
  });
  if (others.some(row => linksIn(row.notes).some(note => note.affiliateOrgId === affiliateOrganizationId)) ||
      affiliates.some(row => linksIn(row.notes).some(note => note.eventSponsorId === eventSponsorId))) return conflict();

  const marker = encodeCommunityPartnerNotes({ affiliateOrgId: affiliateOrganizationId, eventSponsorId });
  const forward = ensureMarker(company.notes, marker,
    parseCommunityPartnerNotes(company.notes).affiliateOrgId === affiliateOrganizationId);
  const reverse = ensureMarker(org.notes, marker,
    parseCommunityPartnerNotes(org.notes).eventSponsorId === eventSponsorId);
  if (forward !== company.notes) {
    const changed = await tx.eventSponsor.updateMany({
      where: { id: eventSponsorId, eventId, affiliateOrganizationId, notes: company.notes },
      data: { notes: forward },
    });
    if (changed.count !== 1) return conflict();
  }
  if (reverse !== org.notes) {
    const changed = await tx.affiliateOrganization.updateMany({
      where: { id: affiliateOrganizationId, eventId, notes: org.notes },
      data: { notes: reverse },
    });
    if (changed.count !== 1) return conflict();
  }

  const sponsor = await readSponsorPassBudget(tx, eventSponsorId);
  const grants = await readAffiliatePartnerPassBudget(tx, { eventId, affiliateOrganizationId });
  if (sponsor.eventId !== eventId || sponsor.linkStatus !== "linked" || grants.linkStatus !== "linked" ||
      sponsor.allotment !== grants.allotment || sponsor.used !== grants.used ||
      sponsor.remaining !== grants.remaining) return conflict();
  return { allotment: sponsor.allotment, used: sponsor.used, remaining: sponsor.remaining };
}
