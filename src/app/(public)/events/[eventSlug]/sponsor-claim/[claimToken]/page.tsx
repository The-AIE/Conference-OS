/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import {
  findCompTicketByClaimToken,
  compClaimUnavailableReason,
} from "@/lib/services/sponsorship";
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
  const seat = await findCompTicketByClaimToken(claimToken);
  if (!seat || seat.event.slug !== eventSlug) notFound();

  let ticketTypeName = "Event pass";
  if (seat.ticketTypeId) {
    const tt = await prisma.ticketType.findUnique({
      where: { id: seat.ticketTypeId },
      select: { name: true },
    });
    if (tt) ticketTypeName = tt.name;
  }

  const unavailable = compClaimUnavailableReason({
    status: seat.status,
    claimTokenExpiresAt: seat.claimTokenExpiresAt,
    eventSlug: seat.event.slug,
    expectedEventSlug: eventSlug,
  });

  const payload = {
    claimToken,
    status: seat.status,
    claimTokenExpiresAt: seat.claimTokenExpiresAt
      ? seat.claimTokenExpiresAt.toISOString()
      : null,
    ticketTypeId: seat.ticketTypeId,
    ticketTypeName,
    unavailable,
    sponsorCompanyName: seat.eventSponsor.sponsor.companyName,
    event: {
      slug: seat.event.slug,
      name: seat.event.name,
      registrationQuestions: seat.event.registrationQuestions,
    },
  };

  return <SponsorClaimClient seat={JSON.parse(JSON.stringify(payload))} />;
}
