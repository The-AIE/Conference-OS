/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import {
  getCurrentUser,
  requireAuthOrDemoEventSponsor,
} from "@/lib/auth";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { prisma } from "@/lib/db";
import {
  sponsorForUser,
  listBoothsForSponsor,
  activeBoothFor,
  getEffectiveBenefitsForEventSponsor,
  getCompTicketUsage,
  resolveCompAllotment,
} from "@/lib/services/sponsorship";
import { shapeCompPasses } from "@/lib/sponsor-comp-passes";
import { buildSponsorSuccessChecklist } from "@/lib/success-checklists";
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
  const { eventSponsorId } = await params;
  const returnPath = `/sponsor/${eventSponsorId}`;
  // Demo Mode sponsor role preview may open a representative EventSponsor
  // without a Clerk session when the event is demoMode (#1116).
  const access = await requireAuthOrDemoEventSponsor(eventSponsorId, returnPath);
  const demoPreview = access.mode === "demo";
  const user = demoPreview ? null : await getCurrentUser();
  if (!demoPreview && !user) redirect(buildSignInUrl(returnPath));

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
          demoMode: true,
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

  // Access: linked sponsor account, contact-email match (auto-link), or admin.
  // Demo Mode: already verified demoMode EventSponsor in the gate above.
  if (!demoPreview) {
    if (!user) redirect(buildSignInUrl(returnPath));
    if (user.role !== "admin") {
      const sponsor = await sponsorForUser(user.id, user.email);
      if (!sponsor || sponsor.id !== es.sponsorId) {
        redirect("/sponsor");
      }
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

  const [registrations, eventTicketTypes, compUsage] = await Promise.all([
    registrationIds.length > 0
      ? prisma.registration.findMany({
          where: { id: { in: registrationIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : Promise.resolve([] as Array<{ id: string; firstName: string; lastName: string }>),
    prisma.ticketType.findMany({
      where: { eventId: es.eventId },
      orderBy: [{ price: "asc" }, { name: "asc" }],
      select: { id: true, name: true, isComped: true, price: true },
    }),
    getCompTicketUsage(es.id),
  ]);

  const registrationNames = new Map(
    registrations.map((r) => [r.id, `${r.firstName} ${r.lastName}`.trim()])
  );
  const ticketTypeNames = new Map(eventTicketTypes.map((t) => [t.id, t.name]));
  const passesPanel = shapeCompPasses(rawPasses, registrationNames, ticketTypeNames);

  // Allotment: tier.ticketsIncluded, overridable via customBenefits.
  const allotment = resolveCompAllotment({
    tierTicketsIncluded: es.tier.ticketsIncluded,
    customBenefits: es.customBenefits,
  });

  const benefitsCompletedCount = effectiveBenefits.filter((b) =>
    effectiveStatuses.some((s) => s.benefitId === b.id && s.completed)
  ).length;

  const successChecklist = buildSponsorSuccessChecklist({
    eventSponsorId: es.id,
    eventSlug: es.event.slug,
    sponsor: {
      companyName: es.sponsor.companyName,
      logoUrl: es.sponsor.logoUrl,
    },
    eventSponsorLogoUrl: es.logoUrl,
    booths: es.booths.map((b) => ({ status: b.status })),
    virtualBooth: es.virtualBooth
      ? {
          headline: es.virtualBooth.headline,
          body: es.virtualBooth.body,
          assetCount: es.virtualBooth.assets.length,
        }
      : null,
    benefitCount: effectiveBenefits.length,
    benefitsCompletedCount,
  });

  return (
    <SponsorDashboard
      eventSponsor={{ ...es, benefitStatuses: effectiveStatuses }}
      myBooth={myBooth}
      pickableBooths={pickableBooths}
      addOns={es.event.sponsorAddOns}
      effectiveBenefits={effectiveBenefits}
      passesPanel={passesPanel}
      compUsage={{
        allotment,
        claimed: compUsage.claimed,
        open: compUsage.open,
        remaining: compUsage.remaining,
        used: compUsage.used,
        summaryLabel: compUsage.summaryLabel,
        tierTicketsIncluded: compUsage.tierTicketsIncluded,
        overrideAllotment: compUsage.overrideAllotment,
      }}
      ticketTypes={eventTicketTypes}
      successChecklist={successChecklist}
    />
  );
}
