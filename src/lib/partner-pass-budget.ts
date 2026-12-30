/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * One ticket budget for a community partner: AffiliateOrganization.quota, any
 * restrictive EventSponsor.compTicketAllotment override, approved scholarships,
 * and non-revoked sponsor comps. Unrelated sponsor tiers keep ticketsIncluded.
 */

import type { Prisma } from "@prisma/client";
import { partnerLinkMarker } from "@/lib/community-partner-link";
import { parseCommunityPartnerNotes } from "@/lib/community-partners-core";
import {
  computeCompAllotmentUsage,
  readCompAllotmentOverride,
  resolveCompAllotment,
  type CompSeatCountInput,
} from "@/lib/sponsor-comp-tickets";

export class PartnerPassBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartnerPassBudgetError";
  }
}

export const PARTNER_LINK_INVALID_MESSAGE =
  "Community partner organization link is invalid for this event.";

export type PartnerPassSeat = CompSeatCountInput & {
  id?: string;
  claimedByRegistrationId?: string | null;
};

export type PartnerPassScholarship = {
  id: string;
  registrationId?: string | null;
};

export type PartnerLinkStatus = "unlinked" | "linked" | "invalid";

export type PartnerPassBudgetSnapshot = {
  allotment: number;
  used: number;
  remaining: number;
  claimed: number;
  open: number;
  revoked: number;
  canAllocate: (count: number) => boolean;
  summaryLabel: string;
  linkStatus: PartnerLinkStatus;
  overrideAllotment: number | null;
  tierTicketsIncluded: number;
};

export type PartnerPassBudgetClient = Pick<
  Prisma.TransactionClient,
  | "eventSponsor"
  | "affiliateOrganization"
  | "scholarshipApplication"
  | "sponsorCompTicket"
  | "registration"
>;

export const ACTIVE_SCHOLARSHIP_REGISTRATION_STATUSES = [
  "PENDING",
  "GROUP_RESERVED",
  "CONFIRMED",
  "CHECKED_IN",
  "DISPUTED",
] as const;

export function scholarshipGrantOccupiesSlot(input: {
  status: string;
  registrationId?: string | null;
  registrationStatus?: string | null;
}): boolean {
  if (input.registrationStatus) {
    return (ACTIVE_SCHOLARSHIP_REGISTRATION_STATUSES as readonly string[]).includes(
      input.registrationStatus,
    );
  }
  return input.status === "APPROVED" && !input.registrationId;
}

/** A scholarship grant occupies a slot while approved or while its ticket is still live. */
export function activeScholarshipGrantWhere(
  eventId: string,
  affiliateOrganizationId?: string,
): Prisma.ScholarshipApplicationWhereInput {
  return {
    eventId,
    ...(affiliateOrganizationId ? { affiliateOrganizationId } : {}),
    OR: [
      { status: "APPROVED", registrationId: null },
      {
        registration: {
          status: { in: [...ACTIVE_SCHOLARSHIP_REGISTRATION_STATUSES] },
        },
      },
    ],
  };
}

export function floorCount(value: number): number {
  return Math.max(0, Math.floor(value));
}

/** Restrictive override wins when it is lower than the partner quota. */
export function resolvePartnerPassAllowance(input: {
  orgQuota: number;
  customBenefits?: unknown;
  honorOverride?: boolean;
}): number {
  const quota = floorCount(input.orgQuota);
  if (input.honorOverride === false) return quota;
  const override = readCompAllotmentOverride(input.customBenefits);
  if (override == null) return quota;
  return Math.min(quota, override);
}

/**
 * Count each active grant once. A claimed sponsor seat and an approved
 * scholarship that share a registration occupy one slot. Revoked seats drop out.
 */
export function countActivePartnerGrants(input: {
  scholarships: PartnerPassScholarship[];
  seats: PartnerPassSeat[];
}): number {
  const keys = new Set<string>();
  for (const scholarship of input.scholarships) {
    keys.add(
      scholarship.registrationId
        ? `reg:${scholarship.registrationId}`
        : `sch:${scholarship.id}`,
    );
  }
  for (const seat of input.seats) {
    if (seat.status === "REVOKED") continue;
    if (seat.claimedByRegistrationId) {
      keys.add(`reg:${seat.claimedByRegistrationId}`);
    } else if (seat.id) {
      keys.add(`seat:${seat.id}`);
    } else {
      keys.add(`seat:${keys.size}:${seat.status}`);
    }
  }
  return keys.size;
}

export function resolveCommunityPartnerLink(input: {
  eventId: string;
  eventSponsor: {
    id: string;
    eventId: string;
    notes: string | null | undefined;
    affiliateOrganizationId?: string | null;
  } | null;
  affiliateOrg: {
    id: string;
    eventId: string;
    notes: string | null | undefined;
    eventSponsor?: { id: string } | null;
  } | null;
}): PartnerLinkStatus {
  const sponsorMeta = partnerLinkMarker(input.eventSponsor?.notes);
  const orgMeta = partnerLinkMarker(input.affiliateOrg?.notes);
  if (!sponsorMeta || !orgMeta) return "invalid";
  const sponsorMarked = Boolean(input.eventSponsor && sponsorMeta.isCommunityPartner);
  const orgMarked = Boolean(input.affiliateOrg && orgMeta.isCommunityPartner);

  if (!sponsorMarked && !orgMarked) return "unlinked";
  if (!input.eventSponsor || !input.affiliateOrg) return "invalid";
  if (input.eventSponsor.eventId !== input.eventId) return "invalid";
  if (input.affiliateOrg.eventId !== input.eventId) return "invalid";
  if (!sponsorMarked || !orgMarked) return "invalid";

  // A typed link alone does not activate legacy pass workflows. When
  // reciprocal markers exist they must agree with both ends of #869.
  const typedOrg = input.eventSponsor.affiliateOrganizationId ?? null;
  const typedOwner = input.affiliateOrg.eventSponsor?.id ?? null;
  if (typedOrg !== null && typedOrg !== input.affiliateOrg.id) return "invalid";
  if (typedOwner !== (typedOrg === null ? null : input.eventSponsor.id)) return "invalid";

  const sponsorPointsToOrg = sponsorMeta.affiliateOrgId === input.affiliateOrg.id;
  const orgPointsToSponsor = orgMeta.eventSponsorId === input.eventSponsor.id;
  const sponsorSelf =
    sponsorMeta.eventSponsorId == null ||
    sponsorMeta.eventSponsorId === input.eventSponsor.id;
  const orgSelf =
    orgMeta.affiliateOrgId == null ||
    orgMeta.affiliateOrgId === input.affiliateOrg.id;

  if (sponsorPointsToOrg && orgPointsToSponsor && sponsorSelf && orgSelf) {
    return "linked";
  }
  return "invalid";
}

export function usageFromCounts(input: {
  allotment: number;
  seats: PartnerPassSeat[];
  used: number;
  linkStatus: PartnerLinkStatus;
  overrideAllotment: number | null;
  tierTicketsIncluded: number;
}): PartnerPassBudgetSnapshot {
  const seatUsage = computeCompAllotmentUsage(input.allotment, input.seats);
  const remaining = Math.max(0, input.allotment - input.used);
  return {
    allotment: input.allotment,
    used: input.used,
    remaining,
    claimed: seatUsage.claimed,
    open: seatUsage.open,
    revoked: seatUsage.revoked,
    canAllocate: (count: number) => {
      const n = Math.floor(count);
      return input.linkStatus !== "invalid" && n > 0 && n <= remaining;
    },
    summaryLabel:
      input.allotment === 0 && input.used === 0
        ? "No comp allotment"
        : `${seatUsage.claimed} claimed · ${remaining} of ${input.allotment} remaining`,
    linkStatus: input.linkStatus,
    overrideAllotment: input.overrideAllotment,
    tierTicketsIncluded: input.tierTicketsIncluded,
  };
}

export function readOverrideAllotment(customBenefits: unknown): number | null {
  return readCompAllotmentOverride(customBenefits);
}

async function loadSponsorCompSeats(
  client: PartnerPassBudgetClient,
  eventSponsorId: string,
): Promise<PartnerPassSeat[]> {
  return client.sponsorCompTicket.findMany({
    where: { eventSponsorId },
    select: { id: true, status: true, claimedByRegistrationId: true },
  });
}

async function loadActiveScholarshipGrants(
  client: PartnerPassBudgetClient,
  eventId: string,
  affiliateOrganizationId: string,
): Promise<PartnerPassScholarship[]> {
  return client.scholarshipApplication.findMany({
    where: activeScholarshipGrantWhere(eventId, affiliateOrganizationId),
    select: { id: true, registrationId: true },
  });
}

/** Claimed seats issued by a sponsor whose notes still name this affiliate. */
export async function loadAffiliateIssuedClaimedSeats(
  client: PartnerPassBudgetClient,
  eventId: string,
  affiliateOrganizationId: string,
): Promise<PartnerPassSeat[]> {
  const sponsors = await client.eventSponsor.findMany({
    where: { eventId },
    select: { id: true, notes: true },
  });
  const sponsorIds = sponsors
    .filter(
      (sponsor) =>
        parseCommunityPartnerNotes(sponsor.notes).affiliateOrgId === affiliateOrganizationId,
    )
    .map((sponsor) => sponsor.id);
  if (sponsorIds.length === 0) return [];
  return client.sponsorCompTicket.findMany({
    where: {
      eventSponsorId: { in: sponsorIds },
      status: "CLAIMED",
      claimedByRegistrationId: { not: null },
    },
    select: { id: true, status: true, claimedByRegistrationId: true },
  });
}

export async function readSponsorPassBudget(
  client: PartnerPassBudgetClient,
  eventSponsorId: string,
  options?: { honorOverride?: boolean },
): Promise<PartnerPassBudgetSnapshot & { eventId: string; eventSlug: string; eventSponsorId: string }> {
  const eventSponsor = await client.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: {
      id: true,
      eventId: true,
      notes: true,
      affiliateOrganizationId: true,
      affiliateOrganization: { select: { notes: true } },
      customBenefits: true,
      tier: { select: { ticketsIncluded: true } },
      event: { select: { slug: true } },
    },
  });
  if (!eventSponsor) throw new Error("Sponsorship not found.");
  const seats = await loadSponsorCompSeats(client, eventSponsor.id);

  const honorOverride = options?.honorOverride !== false;
  const overrideAllotment = honorOverride
    ? readOverrideAllotment(eventSponsor.customBenefits)
    : null;
  const sponsorMeta = parseCommunityPartnerNotes(eventSponsor.notes);

  // A typed relationship alone keeps the ordinary tier. A marker on
  // either end requires reciprocal validation before using any allowance.
  const partnerMarked = parseCommunityPartnerNotes(eventSponsor.affiliateOrganization?.notes).isCommunityPartner;
  if ((!sponsorMeta.isCommunityPartner && !partnerMarked) || !honorOverride) {
    const allotment = resolveCompAllotment({
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
      customBenefits: honorOverride ? eventSponsor.customBenefits : null,
    });
    const usage = computeCompAllotmentUsage(allotment, seats);
    return {
      ...usage,
      linkStatus: "unlinked",
      eventSponsorId: eventSponsor.id,
      eventId: eventSponsor.eventId,
      eventSlug: eventSponsor.event.slug,
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
      overrideAllotment,
    };
  }

  const orgId = sponsorMeta.affiliateOrgId ?? eventSponsor.affiliateOrganizationId;
  const org = orgId
    ? await client.affiliateOrganization.findFirst({
        where: { id: orgId, eventId: eventSponsor.eventId },
        select: { id: true, eventId: true, notes: true, quota: true, name: true, eventSponsor: { select: { id: true } } },
      })
    : null;
  const linkStatus = resolveCommunityPartnerLink({
    eventId: eventSponsor.eventId,
    eventSponsor,
    affiliateOrg: org,
  });
  const scholarships =
    org && linkStatus === "linked"
      ? await loadActiveScholarshipGrants(client, eventSponsor.eventId, org.id)
      : [];
  const allotment =
    linkStatus === "linked" && org
      ? resolvePartnerPassAllowance({
          orgQuota: org.quota,
          customBenefits: eventSponsor.customBenefits,
          honorOverride,
        })
      : 0;
  const used =
    linkStatus === "linked"
      ? countActivePartnerGrants({
          scholarships,
          seats,
        })
      : countActivePartnerGrants({
          scholarships: [],
          seats,
        });

  return {
    ...usageFromCounts({
      allotment,
      seats,
      used,
      linkStatus,
      overrideAllotment,
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
    }),
    eventSponsorId: eventSponsor.id,
    eventId: eventSponsor.eventId,
    eventSlug: eventSponsor.event.slug,
  };
}

export async function readAffiliatePartnerPassBudget(
  client: PartnerPassBudgetClient,
  input: { eventId: string; affiliateOrganizationId: string; honorOverride?: boolean },
): Promise<PartnerPassBudgetSnapshot & { orgName: string; orgQuota: number }> {
  const org = await client.affiliateOrganization.findFirst({
    where: { id: input.affiliateOrganizationId, eventId: input.eventId },
    select: { id: true, eventId: true, notes: true, quota: true, name: true, eventSponsor: { select: { id: true, notes: true } } },
  });
  if (!org) {
    throw new PartnerPassBudgetError("Affiliate organization not found for this event.");
  }

  const orgMeta = parseCommunityPartnerNotes(org.notes);
  if (!orgMeta.isCommunityPartner && !parseCommunityPartnerNotes(org.eventSponsor?.notes).isCommunityPartner) {
    const scholarships = await loadActiveScholarshipGrants(client, input.eventId, org.id);
    const seats = await loadAffiliateIssuedClaimedSeats(client, input.eventId, org.id);
    const allotment = floorCount(org.quota);
    const used = countActivePartnerGrants({ scholarships, seats });
    return {
      ...usageFromCounts({
        allotment,
        seats,
        used,
        linkStatus: "unlinked",
        overrideAllotment: null,
        tierTicketsIncluded: 0,
      }),
      orgName: org.name,
      orgQuota: allotment,
    };
  }

  const eventSponsor = orgMeta.eventSponsorId
    ? await client.eventSponsor.findFirst({
        where: { id: orgMeta.eventSponsorId, eventId: input.eventId },
        select: {
          id: true,
          eventId: true,
          notes: true,
          affiliateOrganizationId: true,
          customBenefits: true,
          tier: { select: { ticketsIncluded: true } },
        },
      })
    : null;
  const linkStatus = resolveCommunityPartnerLink({
    eventId: input.eventId,
    eventSponsor,
    affiliateOrg: org,
  });
  if (linkStatus !== "linked" || !eventSponsor) {
    const scholarships = await loadActiveScholarshipGrants(client, input.eventId, org.id);
    const seats = await loadAffiliateIssuedClaimedSeats(client, input.eventId, org.id);
    return {
      ...usageFromCounts({
        allotment: 0,
        seats,
        used: countActivePartnerGrants({ scholarships, seats }),
        linkStatus: "invalid",
        overrideAllotment: null,
        tierTicketsIncluded: eventSponsor?.tier.ticketsIncluded ?? 0,
      }),
      orgName: org.name,
      orgQuota: floorCount(org.quota),
    };
  }

  const seats = await loadSponsorCompSeats(client, eventSponsor.id);
  const scholarships = await loadActiveScholarshipGrants(client, input.eventId, org.id);
  const honorOverride = input.honorOverride !== false;
  const allotment = resolvePartnerPassAllowance({
    orgQuota: org.quota,
    customBenefits: eventSponsor.customBenefits,
    honorOverride,
  });
  const used = countActivePartnerGrants({
    scholarships,
    seats,
  });
  return {
    ...usageFromCounts({
      allotment,
      seats,
      used,
      linkStatus,
      overrideAllotment: honorOverride
        ? readOverrideAllotment(eventSponsor.customBenefits)
        : null,
      tierTicketsIncluded: eventSponsor.tier.ticketsIncluded,
    }),
    orgName: org.name,
    orgQuota: floorCount(org.quota),
  };
}

export async function assertCanConsumeSponsorPasses(
  client: PartnerPassBudgetClient,
  input: { eventId: string; eventSponsorId: string; count: number },
): Promise<PartnerPassBudgetSnapshot> {
  const usage = await readSponsorPassBudget(client, input.eventSponsorId);
  if (usage.eventId !== input.eventId) {
    throw new Error("Sponsorship not found for this event.");
  }
  if (usage.linkStatus === "invalid") {
    throw new PartnerPassBudgetError(PARTNER_LINK_INVALID_MESSAGE);
  }
  if (!usage.canAllocate(input.count)) {
    throw new Error(
      `Allotment exceeded: ${usage.remaining} of ${usage.allotment} remaining; requested ${input.count}.`,
    );
  }
  return usage;
}

export async function assertCanApproveScholarshipGrant(
  client: PartnerPassBudgetClient,
  input: { eventId: string; affiliateOrganizationId: string },
): Promise<void> {
  const usage = await readAffiliatePartnerPassBudget(client, input);
  if (usage.linkStatus === "invalid") {
    throw new PartnerPassBudgetError(PARTNER_LINK_INVALID_MESSAGE);
  }
  if (usage.remaining < 1) {
    throw new PartnerPassBudgetError(
      `${usage.orgName} has used its full quota (${usage.allotment})`,
    );
  }
}

