/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { isCommunityPartnerTier } from "@/lib/community-partners-core";
import { normalizeContactEmail } from "@/lib/org-partner-contacts-core";
import { emailIsOnSponsorRecord } from "@/lib/partner-onboarding-core";

// #891. Server-side projection only. Never serialize this row to the manager UI.
export const deliverySelect = {
  id: true, applicationId: true, email: true, updatedAt: true,
  deliveryState: true, deliveryClaimedAt: true, inviteId: true,
  invite: { select: {
    id: true, eventSponsorId: true, sponsorId: true, email: true, status: true,
    redeemedAt: true, revokedAt: true, completedAt: true, clerkUserId: true,
    wizardStep: true, expiresAt: true, clerkInvitationId: true, clerkSignInTokenId: true,
  } },
  application: { select: {
    id: true, status: true, eventId: true, eventSponsorId: true,
    event: { select: { demoMode: true } },
    eventSponsor: { select: {
      id: true, eventId: true, sponsorId: true,
      tier: { select: { name: true, kind: true, price: true, eventId: true } },
      sponsor: { select: { contactEmail: true, contacts: { select: { email: true } } } },
    } },
  } },
} satisfies Prisma.CommunityPartnerOrganizerSelect;

type Recipient = Prisma.CommunityPartnerOrganizerGetPayload<{ select: typeof deliverySelect }>;
export type DeliveryScope = { eventId: string; applicationId: string; organizerId: string };

/**
 * The caller supplies trusted event scope and a server clock. "retry" is a
 * candidate for manual retry only, still subject to both issue rate limits.
 * #881 uses ON DELETE SET NULL. A missing binding cannot distinguish a
 * crash before binding from deletion after send. Resume only QUEUED work.
 * FAILED means confirmed failure. Ambiguous provider outcomes stay SENDING.
 */
export function deliveryPlan(row: Recipient, scope: DeliveryScope, now: Date, staleBefore: Date) {
  const app = row.application;
  const link = app.eventSponsor;
  const invite = row.invite;
  if (!scope.eventId || !scope.applicationId || !scope.organizerId ||
      row.id !== scope.organizerId || row.applicationId !== scope.applicationId ||
      app.id !== scope.applicationId || app.eventId !== scope.eventId ||
      app.status !== "APPROVED" || app.event.demoMode === true ||
      !link || link.id !== app.eventSponsorId || link.eventId !== scope.eventId ||
      (link.tier.eventId !== null && link.tier.eventId !== scope.eventId) ||
      !isCommunityPartnerTier(link.tier) ||
      !row.deliveryState || normalizeContactEmail(row.email) !== row.email ||
      !emailIsOnSponsorRecord(row.email, link.sponsor, link.sponsor.contacts) ||
      (invite?.id ?? null) !== row.inviteId ||
      (row.deliveryState === "SENDING") !== (row.deliveryClaimedAt !== null) ||
      !Number.isFinite(now.getTime())) return "blocked";

  // Scope, revocation and redemption come before "busy". A retry claim holds the invitation it
  // started with, and that invitation can be revoked or accepted while the claim is fresh.
  if (invite) {
    if (invite.eventSponsorId !== link.id || invite.sponsorId !== link.sponsorId ||
        invite.email !== row.email) return "blocked";
    if (invite.revokedAt || invite.status === "REVOKED") return "revoked";
    if (invite.redeemedAt || invite.status === "REDEEMED" || invite.completedAt ||
        invite.clerkUserId !== null || invite.wizardStep === "complete") return "redeemed";
  }

  if (row.deliveryState === "SENDING" && row.deliveryClaimedAt &&
      !(row.deliveryClaimedAt < staleBefore && staleBefore < now)) return "busy";

  if (invite) {
    if (row.deliveryState === "SENDING") return "reconcile";
    if (row.deliveryState === "QUEUED") return "blocked";
    if (invite.status === "EXPIRED" || invite.expiresAt <= now) return "retry";
    if (row.deliveryState === "SENT") return "sent";
    // No replacement on evidence of provider issuance without reconciliation.
    return row.deliveryState === "FAILED" && !invite.clerkInvitationId && !invite.clerkSignInTokenId
      ? "retry" : "reconcile";
  }

  return row.deliveryState === "QUEUED" ? "resume" : "reconcile";
}

/**
 * Compare the exact delivery snapshot in the same serializable transaction.
 * Also use this predicate with the returned SENDING row for binding and
 * completion so an old worker cannot write over erasure or a later claim.
 */
export function deliveryFence(row: Recipient) {
  return {
    id: row.id, applicationId: row.applicationId, email: row.email, updatedAt: row.updatedAt,
    deliveryState: row.deliveryState, deliveryClaimedAt: row.deliveryClaimedAt, inviteId: row.inviteId,
  } satisfies Prisma.CommunityPartnerOrganizerWhereInput;
}
