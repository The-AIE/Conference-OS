/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  getEffectiveBenefitsForEventSponsor,
  resolveCompAllotment,
} from "@/lib/services/sponsorship";
import {
  activeBoothFor,
  getCompTicketUsage,
  listBoothsForSponsor,
} from "@/lib/services/sponsorship-read";
import { shapeCompPasses } from "@/lib/sponsor-comp-passes";
import { buildSponsorSuccessChecklist } from "@/lib/success-checklists";
import {
  listLeadsForEventSponsor,
  SPONSOR_LEADS_DEFAULT_PAGE_SIZE,
} from "@/lib/booth-lead-capture";
import { getLeadsEnrichmentForSponsor } from "@/lib/crm/enrichment";
import { notFound, redirect } from "next/navigation";
import SponsorDashboard from "./sponsor-dashboard";
import SponsorLeadsPanel, {
  type SponsorLeadEnrichmentRow,
} from "./sponsor-leads-panel";

export const metadata = {
  title: "Your Sponsorship",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ eventSponsorId: string }>;
  searchParams: Promise<{ leadsPage?: string }>;
}

export default async function SponsorshipDetailPage({
  params,
  searchParams,
}: PageProps) {
  const { eventSponsorId } = await params;
  const { leadsPage: leadsPageRaw } = await searchParams;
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
    await getEffectiveBenefitsForEventSponsor(es.event.id, es.id);

  // Private passes inventory — scoped to this eventSponsor only. Never passed
  // to the public booth page. Demo preview proves no sponsor ownership, so it
  // may receive pass counts/statuses but must not even select claimed-attendee
  // identity from the database (#476).
  const rawPasses = await prisma.sponsorCompTicket.findMany({
    where: { eventSponsorId: es.id },
    orderBy: { createdAt: "asc" },
    select: demoPreview
      ? {
          id: true,
          status: true,
          ticketTypeId: true,
        }
      : {
          id: true,
          status: true,
          claimedByEmail: true,
          claimedByRegistrationId: true,
          ticketTypeId: true,
        },
  });

  // Normalize the two query shapes into the private dashboard view model.
  // The explicit demo nulls are defense in depth for tests or future data
  // sources that return fields beyond the Prisma select above.
  const passes = rawPasses.map((pass) => ({
    id: pass.id,
    status: pass.status,
    claimedByEmail:
      !demoPreview &&
      "claimedByEmail" in pass &&
      (typeof pass.claimedByEmail === "string" || pass.claimedByEmail === null)
        ? pass.claimedByEmail
        : null,
    claimedByRegistrationId:
      !demoPreview &&
      "claimedByRegistrationId" in pass &&
      (typeof pass.claimedByRegistrationId === "string" ||
        pass.claimedByRegistrationId === null)
        ? pass.claimedByRegistrationId
        : null,
    ticketTypeId: pass.ticketTypeId,
  }));

  const registrationIds = [
    ...new Set(
      passes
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
  const passesPanel = shapeCompPasses(passes, registrationNames, ticketTypeNames);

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

  // #1250: leads scoped strictly by this EventSponsor id (#1249 boundary).
  //
  // Demo Mode reaches this page WITHOUT proving sponsor identity — the
  // ownership check above is skipped for `demoPreview` (#1116). That is
  // acceptable for sponsorship/benefit display, but captured leads carry
  // attendee names and email addresses, so they must not ride through the
  // same bypass. A demo visitor gets no leads at all.
  //
  // Pagination + batch enrichment keep the query budget O(1) in lead count
  // for a single page (list page + count + org + one contact IN-batch).
  const pageSize = SPONSOR_LEADS_DEFAULT_PAGE_SIZE;
  const requestedPage = Math.max(
    1,
    Number.parseInt(leadsPageRaw || "1", 10) || 1,
  );

  let leadEnrichmentRows: SponsorLeadEnrichmentRow[] = [];
  let leadsTotal = 0;
  let leadsPage = 1;

  if (!demoPreview) {
    // First page fetch; if the page is past the end, re-clamp and re-fetch.
    let page = requestedPage;
    let listed = await listLeadsForEventSponsor(es.id, {
      take: pageSize,
      skip: (page - 1) * pageSize,
    });
    leadsTotal = listed.total;
    const maxPage = Math.max(1, Math.ceil(leadsTotal / pageSize) || 1);
    if (page > maxPage) {
      page = maxPage;
      listed = await listLeadsForEventSponsor(es.id, {
        take: pageSize,
        skip: (page - 1) * pageSize,
      });
      leadsTotal = listed.total;
    }
    leadsPage = page;

    // Emails for the contact batch come only from leads already scoped by
    // eventSponsorId inside listLeadsForEventSponsor.
    const batch = await getLeadsEnrichmentForSponsor({
      eventSponsorId: es.id,
      leads: listed.leads,
    });
    leadEnrichmentRows = batch.map((view) => ({
      leadId: view.lead.id,
      capturedAt: view.lead.capturedAt.toISOString(),
      source: view.lead.source,
      firstName: view.lead.firstName,
      lastName: view.lead.lastName,
      email: view.lead.email,
      companyName: view.lead.companyName,
      jobTitle: view.lead.jobTitle,
      status: view.status,
      sideBySide: view.sideBySide,
    }));
  }

  return (
    <>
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
      <div className="mx-auto w-full max-w-4xl px-4 pb-12 sm:px-6">
        <SponsorLeadsPanel
          leads={leadEnrichmentRows}
          pagination={{
            page: leadsPage,
            pageSize,
            total: leadsTotal,
            basePath: `/sponsor/${es.id}`,
          }}
        />
      </div>
    </>
  );
}
