/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { requireAuth, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  sponsorForUser,
  listBoothsForSponsor,
  activeBoothFor,
  getEffectiveBenefitsForEventSponsor,
} from "@/lib/services/sponsorship";
import { shapeCompPasses } from "@/lib/sponsor-comp-passes";
import { notFound, redirect } from "next/navigation";
import SponsorDashboard from "./sponsor-dashboard";

export const metadata = {
  title: "Your Sponsorship",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ eventSponsorId: string }>;
}

export default async function SponsorshipDetailPage({ params }: PageProps) {
  await requireAuth();
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const { eventSponsorId } = await params;

  const es = await prisma.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    include: {
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          startDate: true,
          endDate: true,
          sponsorAddOns: {
            where: { isActive: true },
            orderBy: { displayOrder: "asc" },
            include: { purchases: true },
          },
        },
      },
      sponsor: true,
      tier: { include: { benefitItems: { orderBy: { displayOrder: "asc" } } } },
      benefitStatuses: true,
      addOns: { include: { addOn: true } },
      booths: true,
      virtualBooth: {
        include: {
          offers: { orderBy: { displayOrder: "asc" } },
          assets: { orderBy: { displayOrder: "asc" } },
        },
      },
    },
  });

  if (!es) notFound();

  // Access: linked sponsor account, contact-email match (auto-link), or admin
  if (user.role !== "admin") {
    const sponsor = await sponsorForUser(user.id, user.email);
    if (!sponsor || sponsor.id !== es.sponsorId) {
      redirect("/sponsor");
    }
  }

  const pickableBooths = await listBoothsForSponsor(es.id);
  const myBooth = activeBoothFor(es.booths) ?? null;
  // Ensure checklist status rows exist for tier ∪ add-on-granted union (#285).
  const { benefits: effectiveBenefits, statuses: effectiveStatuses } =
    await getEffectiveBenefitsForEventSponsor(es.id);

  // Private passes inventory — scoped to this eventSponsor only. Never passed
  // to the public booth page.
  const rawPasses = await prisma.sponsorCompTicket.findMany({
    where: { eventSponsorId: es.id },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      status: true,
      claimedByEmail: true,
      claimedByRegistrationId: true,
      ticketTypeId: true,
    },
  });

  const registrationIds = [
    ...new Set(
      rawPasses
        .map((t) => t.claimedByRegistrationId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const ticketTypeIds = [
    ...new Set(
      rawPasses
        .map((t) => t.ticketTypeId)
        .filter((id): id is string => Boolean(id))
    ),
  ];

  const [registrations, ticketTypes] = await Promise.all([
    registrationIds.length > 0
      ? prisma.registration.findMany({
          where: { id: { in: registrationIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : Promise.resolve([] as Array<{ id: string; firstName: string; lastName: string }>),
    ticketTypeIds.length > 0
      ? prisma.ticketType.findMany({
          where: { id: { in: ticketTypeIds } },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
  ]);

  const registrationNames = new Map(
    registrations.map((r) => [r.id, `${r.firstName} ${r.lastName}`.trim()])
  );
  const ticketTypeNames = new Map(ticketTypes.map((t) => [t.id, t.name]));
  const passesPanel = shapeCompPasses(rawPasses, registrationNames, ticketTypeNames);

  return (
    <SponsorDashboard
      eventSponsor={{ ...es, benefitStatuses: effectiveStatuses }}
      myBooth={myBooth}
      pickableBooths={pickableBooths}
      addOns={es.event.sponsorAddOns}
      effectiveBenefits={effectiveBenefits}
      passesPanel={passesPanel}
    />
  );
}
