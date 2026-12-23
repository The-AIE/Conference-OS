/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Event-wide partner budget reads. Writers keep the transaction-scoped
 * single-partner readers in partner-pass-budget.ts.
 */

import {
  parseCommunityPartnerNotes,
  parseRetiredPartnerGrantIds,
} from "@/lib/community-partners-core";
import {
  ACTIVE_SCHOLARSHIP_REGISTRATION_STATUSES,
  activeScholarshipGrantWhere,
  countActivePartnerGrants,
  floorCount,
  readOverrideAllotment,
  resolveCommunityPartnerLink,
  resolvePartnerPassAllowance,
  usageFromCounts,
  type PartnerPassBudgetClient,
  type PartnerPassBudgetSnapshot,
  type PartnerPassScholarship,
  type PartnerPassSeat,
} from "@/lib/partner-pass-budget";
import {
  computeCompAllotmentUsage,
  resolveCompAllotment,
} from "@/lib/sponsor-comp-tickets";

type LoadedPartnerOrg = {
  id: string;
  eventId: string;
  notes: string | null;
  quota: number;
  name: string;
};

type LoadedPartnerSponsor = {
  id: string;
  eventId: string;
  notes: string | null;
  customBenefits: unknown;
  tier: { ticketsIncluded: number };
};

type LoadedPartnerSeat = PartnerPassSeat & { eventSponsorId: string };
type LoadedPartnerScholarship = PartnerPassScholarship & {
  affiliateOrganizationId: string | null;
};

function seatsForSponsor(seats: LoadedPartnerSeat[], eventSponsorId: string) {
  return seats.filter((seat) => seat.eventSponsorId === eventSponsorId);
}

function scholarshipsForOrg(
  scholarships: LoadedPartnerScholarship[],
  affiliateOrganizationId: string,
) {
  return scholarships.filter(
    (row) => row.affiliateOrganizationId === affiliateOrganizationId,
  );
}

function affiliateSnapshotFromLoaded(input: {
  eventId: string;
  org: LoadedPartnerOrg;
  sponsorsById: Map<string, LoadedPartnerSponsor>;
  seats: LoadedPartnerSeat[];
  scholarships: LoadedPartnerScholarship[];
  retiredGrants: PartnerPassScholarship[];
}): PartnerPassBudgetSnapshot & { orgName: string; orgQuota: number } {
  const orgScholarships = [
    ...scholarshipsForOrg(input.scholarships, input.org.id),
    ...input.retiredGrants,
  ];
  const orgMeta = parseCommunityPartnerNotes(input.org.notes);
  if (!orgMeta.isCommunityPartner) {
    const allotment = floorCount(input.org.quota);
    return {
      ...usageFromCounts({
        allotment,
        seats: [],
        used: countActivePartnerGrants({
          scholarships: orgScholarships,
          seats: [],
        }),
        linkStatus: "unlinked",
        overrideAllotment: null,
        tierTicketsIncluded: 0,
      }),
      orgName: input.org.name,
      orgQuota: allotment,
    };
  }

  const eventSponsor = orgMeta.eventSponsorId
    ? input.sponsorsById.get(orgMeta.eventSponsorId) ?? null
    : null;
  const linkStatus = resolveCommunityPartnerLink({
    eventId: input.eventId,
    eventSponsor,
    affiliateOrg: input.org,
  });
  if (linkStatus !== "linked" || !eventSponsor) {
    return {
      ...usageFromCounts({
        allotment: 0,
        seats: [],
        used: countActivePartnerGrants({
          scholarships: orgScholarships,
          seats: [],
        }),
        linkStatus: "invalid",
        overrideAllotment: null,
        tierTicketsIncluded: eventSponsor?.tier.ticketsIncluded ?? 0,
      }),
      orgName: input.org.name,
      orgQuota: floorCount(input.org.quota),
    };
  }

  const seats = seatsForSponsor(input.seats, eventSponsor.id);
  const allotment = resolvePartnerPassAllowance({
    orgQuota: input.org.quota,
    customBenefits: eventSponsor.customBenefits,
  });
  return {
    ...usageFromCounts({
      allotment,
      seats,
      used: countActivePartnerGrants({
        scholarships: orgScholarships,
        seats,
      }),
      linkStatus,
      overrideAllotment: readOverrideAllotment(eventSponsor.customBenefits),
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
    }),
    orgName: input.org.name,
    orgQuota: floorCount(input.org.quota),
  };
}

async function loadEventPartnerBudgetRows(
  client: PartnerPassBudgetClient,
  eventId: string,
) {
  const [orgs, sponsors, seats, scholarships] = await Promise.all([
    client.affiliateOrganization.findMany({
      where: { eventId },
      select: { id: true, eventId: true, notes: true, quota: true, name: true },
    }),
    client.eventSponsor.findMany({
      where: { eventId },
      select: {
        id: true,
        eventId: true,
        notes: true,
        customBenefits: true,
        tier: { select: { ticketsIncluded: true } },
      },
    }),
    client.sponsorCompTicket.findMany({
      where: { eventSponsor: { eventId } },
      select: {
        id: true,
        eventSponsorId: true,
        status: true,
        claimedByRegistrationId: true,
      },
    }),
    client.scholarshipApplication.findMany({
      where: activeScholarshipGrantWhere(eventId),
      select: { id: true, registrationId: true, affiliateOrganizationId: true },
    }),
  ]);
  const retiredIds = [
    ...new Set(orgs.flatMap((org) => parseRetiredPartnerGrantIds(org.notes))),
  ];
  const retiredRegistrations =
    retiredIds.length === 0
      ? []
      : await client.registration.findMany({
          where: {
            id: { in: retiredIds },
            eventId,
            status: { in: [...ACTIVE_SCHOLARSHIP_REGISTRATION_STATUSES] },
          },
          select: { id: true },
        });
  const activeRetired = new Set(retiredRegistrations.map((row) => row.id));
  return {
    orgs,
    sponsors,
    seats,
    scholarships,
    activeRetired,
    sponsorsById: new Map(sponsors.map((sponsor) => [sponsor.id, sponsor])),
    orgsById: new Map(orgs.map((org) => [org.id, org])),
  };
}

/** Collection read for organizer partner and scholarship lists. */
export async function readAffiliatePartnerPassBudgetsForEvent(
  client: PartnerPassBudgetClient,
  eventId: string,
): Promise<Map<string, PartnerPassBudgetSnapshot & { orgName: string; orgQuota: number }>> {
  const loaded = await loadEventPartnerBudgetRows(client, eventId);
  const map = new Map<
    string,
    PartnerPassBudgetSnapshot & { orgName: string; orgQuota: number }
  >();
  for (const org of loaded.orgs) {
    map.set(
      org.id,
      affiliateSnapshotFromLoaded({
        eventId,
        org,
        sponsorsById: loaded.sponsorsById,
        seats: loaded.seats,
        scholarships: loaded.scholarships,
        retiredGrants: parseRetiredPartnerGrantIds(org.notes)
          .filter((id) => loaded.activeRetired.has(id))
          .map((id) => ({ id: `retired:${id}`, registrationId: id })),
      }),
    );
  }
  return map;
}

/** Collection read for the organizer sponsorship dashboard. */
export async function readSponsorPassBudgetsForEvent(
  client: PartnerPassBudgetClient,
  eventId: string,
): Promise<Map<string, PartnerPassBudgetSnapshot>> {
  const loaded = await loadEventPartnerBudgetRows(client, eventId);
  const map = new Map<string, PartnerPassBudgetSnapshot>();
  for (const eventSponsor of loaded.sponsors) {
    const seats = seatsForSponsor(loaded.seats, eventSponsor.id);
    const sponsorMeta = parseCommunityPartnerNotes(eventSponsor.notes);
    if (!sponsorMeta.isCommunityPartner) {
      const allotment = resolveCompAllotment({
        tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
        customBenefits: eventSponsor.customBenefits,
      });
      map.set(eventSponsor.id, {
        ...computeCompAllotmentUsage(allotment, seats),
        linkStatus: "unlinked",
        tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
        overrideAllotment: readOverrideAllotment(eventSponsor.customBenefits),
      });
      continue;
    }
    const org = sponsorMeta.affiliateOrgId
      ? loaded.orgsById.get(sponsorMeta.affiliateOrgId) ?? null
      : null;
    const linkStatus = resolveCommunityPartnerLink({
      eventId,
      eventSponsor,
      affiliateOrg: org,
    });
    const scholarships =
      org && linkStatus === "linked"
        ? [
            ...scholarshipsForOrg(loaded.scholarships, org.id),
            ...parseRetiredPartnerGrantIds(org.notes)
              .filter((id) => loaded.activeRetired.has(id))
              .map((id) => ({ id: `retired:${id}`, registrationId: id })),
          ]
        : [];
    const allotment =
      linkStatus === "linked" && org
        ? resolvePartnerPassAllowance({
            orgQuota: org.quota,
            customBenefits: eventSponsor.customBenefits,
          })
        : 0;
    map.set(eventSponsor.id, usageFromCounts({
      allotment,
      seats,
      used:
        linkStatus === "linked"
          ? countActivePartnerGrants({ scholarships, seats })
          : countActivePartnerGrants({ scholarships: [], seats }),
      linkStatus,
      overrideAllotment: readOverrideAllotment(eventSponsor.customBenefits),
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
    }));
  }
  return map;
}
