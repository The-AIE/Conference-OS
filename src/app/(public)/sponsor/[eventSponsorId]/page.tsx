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

  return (
    <SponsorDashboard
      eventSponsor={{ ...es, benefitStatuses: effectiveStatuses }}
      myBooth={myBooth}
      pickableBooths={pickableBooths}
      addOns={es.event.sponsorAddOns}
      effectiveBenefits={effectiveBenefits}
    />
  );
}
