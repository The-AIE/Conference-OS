/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { TokenFlowState } from "@/components/token-flow-state";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { groupSeatClaimUnavailable } from "@/lib/registrations/group-seat-claim-state";
import ClaimSeatClient from "./claim-client";

export const dynamic = "force-dynamic";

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
      registration: { select: { status: true } },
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

  const unavailable = groupSeatClaimUnavailable(seat);
  if (unavailable) {
    return (
      <TokenFlowState
        {...unavailable}
        eventSlug={seat.groupOrder.event.slug}
        eventName={seat.groupOrder.event.name}
        signInHref={unavailable.tone === "used" ? buildSignInUrl(`/events/${eventSlug}/me`) : undefined}
      />
    );
  }

  return <ClaimSeatClient seat={JSON.parse(JSON.stringify(seat))} />;
}
