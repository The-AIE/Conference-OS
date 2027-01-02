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
import { sponsorReportAvailable } from "@/lib/sponsor-report-access";
import { sponsorAccessForUser } from "@/lib/sponsor-access";
import { prisma } from "@/lib/db";
import { readEventSponsorOrLegacy } from "@/lib/event-sponsor-rollout-read";
import {
  computeCompAllotmentUsage,
  getEffectiveBenefitsForEventSponsor,
  resolveCompAllotment,
} from "@/lib/services/sponsorship";
import {
  activeBoothFor,
  getCompTicketUsage,
  listBoothsForSponsor,
} from "@/lib/services/sponsorship-read";
import { sponsorPassAvailability } from "@/lib/services/sponsor-pass-availability";
import { shapeCompPasses } from "@/lib/sponsor-comp-passes";
import { buildSponsorSuccessChecklist } from "@/lib/success-checklists";
import {
  listLeadsForEventSponsor,
  SPONSOR_LEADS_DEFAULT_PAGE_SIZE,
} from "@/lib/booth-lead-capture";
import { getLeadsEnrichmentForSponsor } from "@/lib/crm/enrichment";
import {
  getEventSponsorPagePaths,
  getPartnerPagePaths,
  loadPartnerDiscountCodeView,
} from "@/lib/partner-discount-code-server";
import { isPartnerDiscountCodePublished } from "@/lib/partner-discount-code";
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
} from "@/lib/external-ticket";
import { isPublicEventSponsor } from "@/lib/public-sponsors";
import { notFound, redirect } from "next/navigation";
import { companyEditor } from "@/lib/sponsor-company-access";
import { isUploadThingConfigured } from "@/lib/uploadthing-cleanup";
import CompanyContactsPanel from "./company-contacts-panel";
import CompanyProfilePanel from "./company-profile-panel";
import PartnerPagePanel from "./partner-page-panel";
import { sponsorDeliverablesSelect } from "@/lib/sponsor-deliverables-read";
import DeliverablesPanel from "./deliverables-panel";
import type { PassAssignment } from "./sponsor-dashboard-types";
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

async function readDashboardPasses(eventSponsorId: string, eventId: string, managePasses: boolean, demoPreview: boolean) {
  const scope = {
    where: { eventSponsorId, eventId },
    orderBy: { createdAt: "asc" },
  } as const;
  const baseFields = { id: true, status: true, ticketTypeId: true } as const;
  const editablePasses = managePasses
    ? await prisma.sponsorCompTicket.findMany({
        ...scope,
        select: {
          ...baseFields, claimedByRegistrationId: true,
          updatedAt: true, assigneeEmail: true, lastSentAt: true, claimTokenExpiresAt: true,
        },
      })
    : null;
  const rawPasses = editablePasses ?? await prisma.sponsorCompTicket.findMany({
    ...scope,
    select: demoPreview ? baseFields : { ...baseFields, claimedByRegistrationId: true },
  });
  return { rawPasses, editablePasses, nowMs: Date.now() };
}

export default async function SponsorshipDetailPage({
  params,
  searchParams,
}: PageProps) {
  const { eventSponsorId } = await params;
  const { leadsPage: leadsPageRaw } = await searchParams;
  const returnPath = `/sponsor/${eventSponsorId}`;
  // Allow a sponsor demo preview without Clerk authentication only when the associated event is
  // demo-enabled.
  const access = await requireAuthOrDemoEventSponsor(eventSponsorId, returnPath);
  const demoPreview = access.mode === "demo";
  const user = demoPreview ? null : await getCurrentUser();
  if (!demoPreview && !user) redirect(buildSignInUrl(returnPath));

  // Authorize before loading any private dashboard fields. Only a verified
  // demo session or a site administrator may skip the sponsorship check.
  const grant = user && user.role !== "admin"
    ? (await sponsorAccessForUser(user.id, user.email, { id: eventSponsorId }))
        .find((row) => row.id === eventSponsorId)
    : null;
  if (user && user.role !== "admin" && !grant) redirect("/sponsor");

  const dashboardSelect = {
      id: true,
      eventId: true,
      sponsorId: true,
      deliverables: grant ? sponsorDeliverablesSelect(grant) : false,
      customBenefits: true,
      pipelineStage: true,
      logoUrl: true,
      paid: true,
      event: {
        select: {
          id: true,
          name: true,
          slug: true,
          timezone: true,
          demoMode: true,
          status: true,
          endDate: true,
          externalTicketUrl: true,
          sponsorAddOns: {
            where: { isActive: true },
            orderBy: { displayOrder: "asc" },
            select: {
              id: true,
              name: true,
              description: true,
              price: true,
              inventory: true,
              _count: { select: { purchases: true } },
            },
          },
        },
      },
      reps: user ? { where: companyEditor(user.id), select: { id: true } } : false,
      sponsor: { select: {
        companyName: true, logoUrl: true,
        ...(!demoPreview ? { website: true, description: true } : {}),
      } },
      tier: {
        select: {
          name: true,
          ticketsIncluded: true,
          boothIncluded: true,
          boothSizeOptions: true,
          benefitItems: {
            orderBy: { displayOrder: "asc" },
            select: { id: true },
          },
        },
      },
      addOns: {
        select: {
          id: true,
          addOnId: true,
          paid: true,
          addOn: {
            select: { name: true, description: true, price: true },
          },
        },
      },
      booths: {
        select: {
          id: true,
          boothNumber: true,
          sizeLabel: true,
          status: true,
          heldUntil: true,
        },
      },
      virtualBooth: {
        select: {
          headline: true,
          body: true,
          videoUrl: true,
          isPublished: true,
          offers: {
            orderBy: { displayOrder: "asc" },
            select: {
              id: true,
              title: true,
              description: true,
              url: true,
              ctaLabel: true,
            },
          },
          assets: {
            orderBy: { displayOrder: "asc" },
            select: { id: true, kind: true, title: true, url: true },
          },
        },
      },
  } as const;
  const es = await readEventSponsorOrLegacy(
    () =>
      prisma.eventSponsor.findUnique({
        where: grant ?? { id: eventSponsorId },
        select: { ...dashboardSelect, publishCodeOnPartnerPage: true },
      }),
    async () => {
      const row = await prisma.eventSponsor.findUnique({
        where: grant ?? { id: eventSponsorId },
        select: dashboardSelect,
      });
      return row ? { ...row, publishCodeOnPartnerPage: false } : null;
    },
  );

  if (!es) notFound();

  // Contact names and addresses go only to a current administrator of this
  // exact sponsorship. The read carries that membership check itself, so a
  // removal between the query above and this one returns nothing.
  const companyContacts = user && es.reps?.length
    ? await prisma.sponsor.findFirst({
        where: {
          id: es.sponsorId,
          events: { some: { id: es.id, reps: { some: companyEditor(user.id) } } },
        },
        select: {
          contactName: true,
          contactEmail: true,
          contacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
            select: { id: true, name: true, email: true, role: true, isPrimary: true, createdAt: true },
          },
        },
      })
    : null;

  const pickableBooths = await listBoothsForSponsor(es.id);
  const myBooth = activeBoothFor(es.booths) ?? null;
  // Ensure checklist status rows cover the union of tier benefits and add-on grants.
  const { benefits: effectiveBenefits, statuses: effectiveStatuses } =
    await getEffectiveBenefitsForEventSponsor(es.event.id, es.id);

  // Private passes inventory — scoped to this eventSponsor only. Never passed
  // to the public booth page. Demo preview proves no sponsor ownership, so it
  // may receive pass counts/statuses but must not even select claimed-attendee
  // identity from the database (#476).
  const managePasses = access.mode === "user" && access.readOnly === false &&
    !!user && user.id === access.userId && es.event.demoMode === false;
  const { rawPasses, editablePasses, nowMs } = await readDashboardPasses(es.id, es.eventId, managePasses, demoPreview);

  // Normalize the two query shapes into the private dashboard view model.
  // The explicit demo nulls are defense in depth for tests or future data
  // sources that return fields beyond the Prisma select above.
  const passes = rawPasses.map((pass) => ({
    id: pass.id,
    status: pass.status,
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

  const [registrations, eventTicketTypes, compUsage, partnerDiscount, reportAvailable] = await Promise.all([
    registrationIds.length > 0
      ? prisma.registration.findMany({
          where: { id: { in: registrationIds }, eventId: es.eventId },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            status: true,
            checkInAt: true,
          },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            firstName: string;
            lastName: string;
            status: string;
            checkInAt: Date | null;
          }>
        ),
    prisma.ticketType.findMany({
      where: { eventId: es.eventId },
      orderBy: [{ price: "asc" }, { name: "asc" }],
      select: { id: true, name: true, isComped: true, price: true },
    }),
    demoPreview ? Promise.resolve(null) : getCompTicketUsage(es.id),
    loadPartnerDiscountCodeView(es, { maskCode: demoPreview }),
    !user || access.readOnly || user.id !== access.userId || es.event.demoMode
      ? false
      : sponsorReportAvailable(prisma, { id: es.id, eventId: es.eventId, sponsorId: es.sponsorId }),
  ]);

  const registrationFacts = new Map(
    registrations.map((registration) => [
      registration.id,
      {
        name: `${registration.firstName} ${registration.lastName}`.trim(),
        status: registration.status,
        checkInAt: registration.checkInAt,
      },
    ])
  );
  const ticketTypeNames = new Map(eventTicketTypes.map((t) => [t.id, t.name]));
  const passesPanel = shapeCompPasses(passes, registrationFacts, ticketTypeNames, {
    timeZone: es.event.timezone,
  });
  const assignments = new Map<string, PassAssignment>();
  for (const row of editablePasses ?? []) {
    if (!(row.updatedAt instanceof Date) || row.claimedByRegistrationId !== null || (row.status !== "ALLOCATED" && row.status !== "SENT")) continue;
    assignments.set(row.id, {
      version: row.updatedAt.getTime(),
      recipient: row.assigneeEmail,
      delivery: row.assigneeEmail === null ? "open" :
        row.status === "SENT" && row.lastSentAt ? "sent" : "unconfirmed",
      expired: !row.ticketTypeId || (row.claimTokenExpiresAt !== null && row.claimTokenExpiresAt.getTime() <= nowMs),
    });
  }
  const dashboardPassesPanel = {
    issued: passesPanel.issued,
    claimed: passesPanel.claimed,
    checkedIn: passesPanel.checkedIn,
    cancelled: passesPanel.cancelled,
    unclaimed: passesPanel.unclaimed,
    revoked: passesPanel.revoked,
    unknown: passesPanel.unknown,
    summaryLabel: passesPanel.summaryLabel,
    rows: passesPanel.rows.map((pass) => ({
      id: pass.id,
      ticketTypeName: pass.ticketTypeName,
      partnerStatus: pass.partnerStatus,
      attendeeName: pass.attendeeName,
      checkInAt: pass.checkInAt,
      checkInLabel: pass.checkInLabel,
      canRevoke: pass.canRevoke && assignments.has(pass.id),
      ...(assignments.has(pass.id) ? { assignment: assignments.get(pass.id) } : {}),
    })),
  };

  // Demo viewers receive only the published tier default; sponsor owners may
  // receive their negotiated custom allotment.
  const allotment = resolveCompAllotment({
    tierTicketsIncluded: es.tier.ticketsIncluded,
    customBenefits: demoPreview ? null : es.customBenefits,
  });
  const dashboardCompUsage = demoPreview || !compUsage
    ? computeCompAllotmentUsage(allotment, passes)
    : compUsage;

  const available = demoPreview || !compUsage ? new Map<string, number>()
    : await sponsorPassAvailability(prisma, { eventId: es.eventId, eventSponsorId: es.id }, compUsage.remaining);
  const passChoices = eventTicketTypes.flatMap(({ id, name, isComped }) => {
    const remaining = available === null ? dashboardCompUsage.remaining : available.get(id) ?? 0;
    return remaining > 0 ? [{ id, name, isComped, remaining }] : [];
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

  // Scope leads to this EventSponsor and return none in demo mode because its identity bypass must
  // never expose attendee names or email. Paginate and enrich in batches so each page uses a fixed
  // number of queries regardless of lead count.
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

  const boothPath = demoPreview
    ? `/events/${es.event.slug}/sponsors/${es.id}`
    : ((await getEventSponsorPagePaths(es.event.id, es.event.slug, "sponsors")).get(es.id) ??
      `/events/${es.event.slug}/sponsors/${es.id}`);

  // Share the partner page only when registration is open, the partner is
  // publicly listed, and the organizer has published the linked code;
  // otherwise share a registration link while registration is open. Demo
  // preview shows a masked code, so it gets neither.
  const registrationOpen =
    !isEventRegistrationClosed({
      status: es.event.status,
      endDate: es.event.endDate,
    }) && !hasExternalTicketConfigured(es.event.externalTicketUrl);
  const shareCode = partnerDiscount && !demoPreview && registrationOpen;
  const partnerPagePath =
    shareCode && isPartnerDiscountCodePublished(es) && isPublicEventSponsor(es)
      ? ((await getPartnerPagePaths(es.event.id, es.event.slug)).get(es.id) ??
        `/events/${es.event.slug}/partners/${es.id}`)
      : null;
  const registerLinkPath =
    shareCode && !partnerPagePath
      ? `/events/${es.event.slug}/register?code=${encodeURIComponent(partnerDiscount.code)}`
      : null;

  // Client boundary: project only fields SponsorDashboard renders. Demo
  // preview does not prove sponsor ownership, so payment state and unpublished
  // virtual-booth drafts are omitted; comp usage uses only the tier default.
  // Organizer-only contract, payment-provider, notes, and pipeline fields are
  // never selected above or serialized here.
  const dashboardEventSponsor = {
    id: es.id,
    ...(!demoPreview ? { paid: es.paid } : {}),
    event: { name: es.event.name, slug: es.event.slug },
    sponsor: { companyName: es.sponsor.companyName },
    tier: {
      name: es.tier.name,
      boothIncluded: es.tier.boothIncluded,
      boothSizeOptions: es.tier.boothSizeOptions,
      benefitItems: es.tier.benefitItems.map((benefit) => ({ id: benefit.id })),
    },
    benefitStatuses: effectiveStatuses.map((status) => ({
      benefitId: status.benefitId,
      completed: status.completed,
    })),
    addOns: es.addOns.map((purchase) => ({
      id: purchase.id,
      addOnId: purchase.addOnId,
      ...(!demoPreview ? { paid: purchase.paid } : {}),
      addOn: {
        name: purchase.addOn.name,
        description: purchase.addOn.description,
        price: purchase.addOn.price,
      },
    })),
    virtualBooth:
      demoPreview && es.virtualBooth && !es.virtualBooth.isPublished
        ? null
        : es.virtualBooth,
  };

  const dashboardBooth = myBooth
    ? {
        id: myBooth.id,
        boothNumber: myBooth.boothNumber,
        sizeLabel: myBooth.sizeLabel,
        status: myBooth.status,
        heldUntil: myBooth.heldUntil,
      }
    : null;

  const dashboardPickableBooths = pickableBooths.map((booth) => ({
    id: booth.id,
    boothNumber: booth.boothNumber,
    sizeLabel: booth.sizeLabel,
    status: booth.status,
    heldUntil: booth.heldUntil,
    price: booth.price,
    isFree: booth.isFree,
  }));

  const dashboardAddOns = es.event.sponsorAddOns.map((addOn) => ({
    id: addOn.id,
    name: addOn.name,
    description: addOn.description,
    price: addOn.price,
    inventory: addOn.inventory,
    purchaseCount: addOn._count.purchases,
  }));

  return (
    <>
      <SponsorDashboard
        eventSponsor={dashboardEventSponsor}
        reportAvailable={reportAvailable}
        companyProfile={user && es.reps?.length ? (<>
          <CompanyProfilePanel
            eventSponsorId={es.id}
            eventName={es.event.name}
            eventLogoUrl={es.logoUrl}
            company={{
              companyName: es.sponsor.companyName,
              website: es.sponsor.website ?? null,
              description: es.sponsor.description ?? null,
              logoUrl: es.sponsor.logoUrl,
            }}
            uploadsEnabled={isUploadThingConfigured()}
          />
          {companyContacts ? (
            <CompanyContactsPanel
              eventSponsorId={es.id}
              contacts={companyContacts.contacts}
              embeddedName={companyContacts.contactName}
              embeddedEmail={companyContacts.contactEmail}
            />
          ) : null}
        </>) : null}
        myBooth={dashboardBooth}
        pickableBooths={dashboardPickableBooths}
        addOns={dashboardAddOns}
        effectiveBenefits={effectiveBenefits.map((benefit) => ({
          id: benefit.id,
          name: benefit.name,
          description: benefit.description,
          quantity: benefit.quantity,
        }))}
        passesPanel={dashboardPassesPanel}
        compUsage={{
          allotment: dashboardCompUsage.allotment,
          claimed: dashboardCompUsage.claimed,
          open: dashboardCompUsage.open,
          remaining: dashboardCompUsage.remaining,
          summaryLabel: dashboardCompUsage.summaryLabel,
          tierTicketsIncluded: es.tier.ticketsIncluded,
          ...(!demoPreview && compUsage
            ? { overrideAllotment: compUsage.overrideAllotment }
            : {}),
        }}
        ticketTypes={passChoices}
        successChecklist={successChecklist}
        partnerDiscount={partnerDiscount}
        partnerPagePath={partnerPagePath}
        registerLinkPath={registerLinkPath}
        boothPath={boothPath}
      />
      <div className="mx-auto w-full max-w-4xl px-4 pb-12 sm:px-6">
        {grant && (
          <DeliverablesPanel items={es.deliverables} timeZone={es.event.timezone} />
        )}
        {user && !demoPreview && !access.readOnly && es.reps?.length ? (
          <PartnerPagePanel actorId={user.id} eventSponsorId={es.id} />
        ) : null}
        <SponsorLeadsPanel
          leads={leadEnrichmentRows}
          exportSponsorId={user && !access.readOnly && es.event.demoMode === false ? es.id : undefined}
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
