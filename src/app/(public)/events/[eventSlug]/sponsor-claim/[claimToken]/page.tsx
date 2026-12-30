/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { findCompTicketByClaimToken } from "@/lib/services/sponsorship-read";
import { compClaimUnavailableReason } from "@/lib/services/sponsorship";
import { TokenFlowState } from "@/components/token-flow-state";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { CLAIM_UNAVAILABLE, sponsorClaimRequirements } from "@/lib/services/sponsor-claim-requirements";
import SponsorClaimClient from "./claim-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Claim complimentary pass",
  robots: { index: false, follow: false },
};

export default async function SponsorCompClaimPage({
  params,
}: {
  params: Promise<{ eventSlug: string; claimToken: string }>;
}) {
  const { eventSlug, claimToken } = await params;
  const returnPath = `/events/${eventSlug}/sponsor-claim/${claimToken}`;
  const signInHref = buildSignInUrl(returnPath);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  const seat = await findCompTicketByClaimToken(claimToken);
  if (!seat || seat.event.slug !== eventSlug) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This claim link is invalid or expired"
        message="Complimentary pass links are single-use and time-limited. Ask your sponsor contact for a new invitation if you still need a pass."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  const statusError = compClaimUnavailableReason({
    status: seat.status,
    claimTokenExpiresAt: seat.claimTokenExpiresAt,
    eventSlug: seat.event.slug,
    expectedEventSlug: eventSlug,
  });
  const requirements = !statusError && seat.ticketTypeId
    ? await sponsorClaimRequirements(prisma, {
        eventId: seat.event.id, eventSponsorId: seat.eventSponsor.id, ticketTypeId: seat.ticketTypeId,
      }, seat.event.registrationQuestions).catch(() => null)
    : null;
  const ticket = requirements && seat.ticketTypeId
    ? await prisma.ticketType.findFirst({
        where: { id: seat.ticketTypeId, eventId: seat.event.id },
        select: { name: true },
      })
    : null;
  if (!requirements || !ticket) {
    return (
      <TokenFlowState
        tone="invalid"
        title="Pass unavailable"
        message={statusError ?? CLAIM_UNAVAILABLE}
        eventSlug={eventSlug}
        eventName={seat.event.name}
      />
    );
  }

  const payload = {
    claimToken,
    status: seat.status,
    claimTokenExpiresAt: seat.claimTokenExpiresAt
      ? seat.claimTokenExpiresAt.toISOString()
      : null,
    ticketTypeId: seat.ticketTypeId,
    ticketTypeName: ticket.name,
    unavailable: null,
    sponsorCompanyName: seat.eventSponsor.sponsor.companyName,
    event: {
      slug: seat.event.slug,
      name: seat.event.name,
      registrationQuestions: requirements.questions,
    },
  };

  return <SponsorClaimClient seat={JSON.parse(JSON.stringify(payload))} />;
}
