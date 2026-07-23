/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { TokenFlowState } from "@/components/token-flow-state";
import { buildSignInUrl } from "@/lib/auth-redirect";
import ClaimSeatClient from "./claim-client";

export const dynamic = "force-dynamic";

/** Compare claim expiry outside the component body (react-hooks/purity). */
function isClaimLinkExpired(expiresAt: Date): boolean {
  return expiresAt.getTime() <= Date.now();
}

export default async function ClaimSeatPage({
  params,
}: {
  params: Promise<{ eventSlug: string; claimToken: string }>;
}) {
  const { eventSlug, claimToken } = await params;
  const returnPath = `/events/${eventSlug}/register/group/claim/${claimToken}`;
  const signInHref = buildSignInUrl(returnPath);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  if (!claimToken?.trim()) {
    return (
      <TokenFlowState
        tone="missing"
        title="Open the full link from your email"
        message="This group seat claim page needs the secure token from your invitation email."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  const seat = await prisma.groupSeat.findUnique({
    where: { claimToken },
    select: {
      claimToken: true,
      claimedAt: true,
      revokedAt: true,
      groupOrder: {
        select: {
          status: true,
          paymentStatus: true,
          claimExpiresAt: true,
          ticketTypeId: true,
          event: {
            select: {
              id: true,
              slug: true,
              name: true,
              registrationQuestions: {
                where: { active: true },
                orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
              },
            },
          },
          ticketType: { select: { name: true } },
        },
      },
    },
  });

  if (!seat || seat.groupOrder.event.slug !== eventSlug) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This claim link is invalid or expired"
        message="The group seat invitation may have been revoked, already used, or typed incorrectly. Ask your group organizer for a new invitation link."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  if (seat.revokedAt) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This seat invitation was revoked"
        message="Your group organizer cancelled this seat. Contact them if you still need a ticket."
        eventSlug={seat.groupOrder.event.slug}
        eventName={seat.groupOrder.event.name}
      />
    );
  }

  if (seat.claimedAt) {
    return (
      <TokenFlowState
        tone="used"
        title="This seat was already claimed"
        message="This invitation link has already been used. Sign in to view your registration if you claimed it."
        eventSlug={seat.groupOrder.event.slug}
        eventName={seat.groupOrder.event.name}
        signInHref={buildSignInUrl(`/events/${eventSlug}/me`)}
      />
    );
  }

  const expiresAt = seat.groupOrder.claimExpiresAt
    ? new Date(seat.groupOrder.claimExpiresAt)
    : null;
  if (expiresAt && isClaimLinkExpired(expiresAt)) {
    return (
      <TokenFlowState
        tone="expired"
        title="This claim link has expired"
        message="Ask your group organizer to resend a fresh invitation link."
        eventSlug={seat.groupOrder.event.slug}
        eventName={seat.groupOrder.event.name}
      />
    );
  }

  return <ClaimSeatClient seat={JSON.parse(JSON.stringify(seat))} />;
}
