/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";

const mocks = vi.hoisted(() => ({
  affiliateFindMany: vi.fn(),
  affiliateFindFirst: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  scholarshipFindMany: vi.fn(),
  scholarshipCount: vi.fn(),
  sponsorCompTicketFindMany: vi.fn(),
  affiliateUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    affiliateOrganization: {
      findMany: mocks.affiliateFindMany,
      findFirst: mocks.affiliateFindFirst,
      update: mocks.affiliateUpdate,
    },
    eventSponsor: {
      findMany: mocks.eventSponsorFindMany,
      findFirst: mocks.eventSponsorFindFirst,
      findUnique: mocks.eventSponsorFindUnique,
    },
    scholarshipApplication: {
      findMany: mocks.scholarshipFindMany,
      count: mocks.scholarshipCount,
    },
    sponsorCompTicket: { findMany: mocks.sponsorCompTicketFindMany },
  },
}));

vi.mock("@/lib/org-partner-contacts", () => ({
  ALL_CONTACTS_INCLUDE: { contacts: true },
  primaryFromPartner: () => ({ name: "Pat", email: "pat@example.com" }),
}));

import {
  listCommunityPartners,
  retireCommunityPartnerLinkForSponsor,
} from "@/lib/community-partners";
import {
  assertCanApproveScholarshipGrant,
  assertCanConsumeSponsorPasses,
  readAffiliatePartnerPassBudget,
  readSponsorPassBudget,
} from "@/lib/partner-pass-budget";
import { getCompTicketUsage } from "@/lib/services/sponsorship-read";
import { prisma } from "@/lib/db";

const notes = encodeCommunityPartnerNotes({
  affiliateOrgId: "org-1",
  eventSponsorId: "es-1",
});

function linkedSponsor(overrides?: {
  seats?: Array<{ id: string; status: string; claimedByRegistrationId?: string | null }>;
  customBenefits?: unknown;
  notes?: string;
}) {
  return {
    id: "es-1",
    eventId: "event-1",
    notes: overrides?.notes ?? notes,
    customBenefits: overrides?.customBenefits ?? null,
    tier: { ticketsIncluded: 0 },
    event: { slug: "example-conf" },
    compTickets: overrides?.seats ?? [],
    sponsorId: "sp-1",
    logoUrl: null,
    sponsor: { logoUrl: null, website: null },
  };
}

function linkedOrg(quota = 2) {
  return {
    id: "org-1",
    eventId: "event-1",
    name: "River Guild",
    notes,
    quota,
    contactName: "Pat",
    contactEmail: "pat@example.com",
    contacts: [],
  };
}

describe("community partner reciprocal quota (#822)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.affiliateFindMany.mockResolvedValue([linkedOrg(2)]);
    mocks.affiliateFindFirst.mockResolvedValue(linkedOrg(2));
    mocks.eventSponsorFindMany.mockResolvedValue([linkedSponsor()]);
    mocks.eventSponsorFindFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "es-1" ? linkedSponsor() : null,
    );
    mocks.eventSponsorFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "es-1" ? linkedSponsor() : null,
    );
    mocks.scholarshipFindMany.mockResolvedValue([]);
    mocks.scholarshipCount.mockResolvedValue(0);
    mocks.sponsorCompTicketFindMany.mockResolvedValue([]);
  });

  it("lets the dashboard and writer share remaining capacity at the exact quota", async () => {
    mocks.scholarshipFindMany.mockResolvedValue([
      { id: "sch-1", registrationId: "reg-1", affiliateOrganizationId: "org-1" },
    ]);
    mocks.eventSponsorFindUnique.mockResolvedValue(
      linkedSponsor({ seats: [{ id: "seat-1", status: "ALLOCATED" }] }),
    );
    mocks.eventSponsorFindFirst.mockResolvedValue(
      linkedSponsor({ seats: [{ id: "seat-1", status: "ALLOCATED" }] }),
    );
    mocks.eventSponsorFindMany.mockResolvedValue([
      linkedSponsor({ seats: [{ id: "seat-1", status: "ALLOCATED" }] }),
    ]);
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "seat-1", eventSponsorId: "es-1", status: "ALLOCATED" },
    ]);

    const [partner] = await listCommunityPartners("event-1");
    const writer = await readSponsorPassBudget(prisma, "es-1");
    const dashboard = await getCompTicketUsage("es-1");

    expect(partner.used).toBe(2);
    expect(partner.remaining).toBe(0);
    expect(writer.remaining).toBe(partner.remaining);
    expect(dashboard.remaining).toBe(writer.remaining);
    expect(dashboard.used).toBe(writer.used);
    await expect(
      assertCanConsumeSponsorPasses(prisma, {
        eventId: "event-1",
        eventSponsorId: "es-1",
        count: 1,
      }),
    ).rejects.toThrow("Allotment exceeded: 0 of 2 remaining; requested 1.");
    await expect(
      assertCanApproveScholarshipGrant(prisma, {
        eventId: "event-1",
        affiliateOrganizationId: "org-1",
      }),
    ).rejects.toThrow("River Guild has used its full quota (2)");
  });

  it("releases a revoked pass back into the shared remaining budget", async () => {
    mocks.scholarshipFindMany.mockResolvedValue([{ id: "sch-1", registrationId: "reg-1" }]);
    const seats = [
      { id: "seat-live", status: "SENT" },
      { id: "seat-revoked", status: "REVOKED" },
    ];
    mocks.eventSponsorFindUnique.mockResolvedValue(linkedSponsor({ seats }));
    mocks.eventSponsorFindFirst.mockResolvedValue(linkedSponsor({ seats }));
    mocks.eventSponsorFindMany.mockResolvedValue([linkedSponsor({ seats })]);
    mocks.sponsorCompTicketFindMany.mockResolvedValue(seats);

    const budget = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(budget.used).toBe(2);
    expect(budget.remaining).toBe(0);

    const released = [{ id: "seat-live", status: "REVOKED" }, { id: "seat-revoked", status: "REVOKED" }];
    mocks.eventSponsorFindUnique.mockResolvedValue(linkedSponsor({ seats: released }));
    mocks.eventSponsorFindFirst.mockResolvedValue(linkedSponsor({ seats: released }));
    mocks.sponsorCompTicketFindMany.mockResolvedValue(released);
    const after = await readSponsorPassBudget(prisma, "es-1");
    expect(after.used).toBe(1);
    expect(after.remaining).toBe(1);
  });

  it("applies a restrictive allotment override to both reads and writes", async () => {
    const sponsor = linkedSponsor({ customBenefits: { compTicketAllotment: 1 } });
    mocks.eventSponsorFindUnique.mockResolvedValue(sponsor);
    mocks.eventSponsorFindFirst.mockResolvedValue(sponsor);
    mocks.eventSponsorFindMany.mockResolvedValue([sponsor]);
    mocks.scholarshipFindMany.mockResolvedValue([{ id: "sch-1", registrationId: "reg-1" }]);

    const dashboard = await getCompTicketUsage("es-1");
    const affiliate = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(dashboard.allotment).toBe(1);
    expect(affiliate.allotment).toBe(1);
    expect(dashboard.remaining).toBe(0);
    await expect(
      assertCanApproveScholarshipGrant(prisma, {
        eventId: "event-1",
        affiliateOrganizationId: "org-1",
      }),
    ).rejects.toThrow("River Guild has used its full quota (1)");
  });

  it("rejects issuance when the organization link is one-way", async () => {
    const sponsor = linkedSponsor({
      notes: encodeCommunityPartnerNotes({ eventSponsorId: "es-1" }),
    });
    mocks.eventSponsorFindUnique.mockResolvedValue(sponsor);
    mocks.eventSponsorFindFirst.mockResolvedValue(sponsor);

    await expect(
      assertCanConsumeSponsorPasses(prisma, {
        eventId: "event-1",
        eventSponsorId: "es-1",
        count: 1,
      }),
    ).rejects.toThrow("Community partner organization link is invalid for this event.");
  });

  it("shows the published tier allotment when a demo read ignores partner overrides", async () => {
    const sponsor = linkedSponsor({ customBenefits: { compTicketAllotment: 1 } });
    mocks.eventSponsorFindUnique.mockResolvedValue(sponsor);
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "seat-1", status: "ALLOCATED" },
    ]);
    mocks.scholarshipFindMany.mockResolvedValue([
      { id: "sch-1", registrationId: "reg-1", affiliateOrganizationId: "org-1" },
    ]);

    const usage = await getCompTicketUsage("es-1", undefined, { honorOverride: false });
    expect(usage.allotment).toBe(0);
    expect(usage.used).toBe(1);
    expect(mocks.scholarshipFindMany).not.toHaveBeenCalled();
    expect(mocks.affiliateFindFirst).not.toHaveBeenCalled();
  });

  it("keeps an unrelated Gold tier on ticketsIncluded and ignores scholarships", async () => {
    const gold = {
      id: "es-gold",
      eventId: "event-1",
      notes: "Paid Gold sponsor",
      customBenefits: null,
      tier: { ticketsIncluded: 3 },
      event: { slug: "example-conf" },
      compTickets: [{ id: "gold-1", status: "CLAIMED" }],
    };
    mocks.eventSponsorFindUnique.mockResolvedValue(gold);
    mocks.eventSponsorFindFirst.mockResolvedValue(gold);
    mocks.scholarshipFindMany.mockResolvedValue([{ id: "sch-other", registrationId: "reg-x" }]);
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "gold-1", status: "CLAIMED" },
    ]);

    const usage = await getCompTicketUsage("es-gold");
    expect(usage.allotment).toBe(3);
    expect(usage.used).toBe(1);
    expect(usage.remaining).toBe(2);
    expect(mocks.scholarshipFindMany).not.toHaveBeenCalled();
    await expect(
      assertCanConsumeSponsorPasses(prisma, {
        eventId: "event-1",
        eventSponsorId: "es-gold",
        count: 2,
      }),
    ).resolves.toMatchObject({ remaining: 2, allotment: 3 });
  });

  it("keeps approved scholarship usage visible when the sponsor link is invalid", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(
      linkedSponsor({
        notes: encodeCommunityPartnerNotes({ eventSponsorId: "es-1" }),
      }),
    );
    mocks.scholarshipFindMany.mockResolvedValue([
      { id: "sch-1", registrationId: "reg-1", affiliateOrganizationId: "org-1" },
    ]);

    const budget = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(budget.linkStatus).toBe("invalid");
    expect(budget.used).toBe(1);
    expect(budget.canAllocate(1)).toBe(false);
  });

  it("counts a live scholarship registration after the application leaves APPROVED", async () => {
    const applications = [
      {
        id: "sch-denied",
        status: "DENIED",
        registrationId: "reg-live",
        registrationStatus: "CONFIRMED",
        affiliateOrganizationId: "org-1",
      },
    ];
    mocks.scholarshipFindMany.mockImplementation(async ({ where }: {
      where: {
        status?: string;
        OR?: Array<{ status?: string; registration?: { status: { in: string[] } } }>;
      };
    }) => applications.filter((application) => {
      if (where.status && application.status !== where.status) return false;
      const liveStatuses = where.OR?.[1]?.registration?.status.in;
      if (where.OR && application.status !== "APPROVED") {
        return Boolean(liveStatuses?.includes(application.registrationStatus));
      }
      return true;
    }).map(({ id, registrationId, affiliateOrganizationId }) => ({
      id,
      registrationId,
      affiliateOrganizationId,
    })));

    const live = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(live.used).toBe(1);
    expect(live.remaining).toBe(1);

    applications[0].registrationStatus = "CANCELLED";
    const cancelled = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(cancelled.used).toBe(0);
    expect(cancelled.remaining).toBe(2);
  });

  it("keeps a claimed pass on the partner budget without creating a scholarship record", async () => {
    const { preserveClaimedPartnerRegistrations } = await import("@/lib/community-partner-retirement");
    const scholarshipCreate = vi.fn();
    const affiliateUpdate = vi.fn().mockResolvedValue({});
    const tx = {
      sponsorCompTicket: {
        findMany: vi.fn().mockResolvedValue([{ claimedByRegistrationId: "reg-pass" }]),
      },
      scholarshipApplication: {
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn(),
        create: scholarshipCreate,
      },
      registration: {
        findFirst: vi.fn().mockResolvedValue({ status: "CONFIRMED" }),
      },
      affiliateOrganization: {
        findMany: vi.fn(),
        findFirst: vi.fn().mockResolvedValue({ id: "org-1", notes }),
        update: affiliateUpdate,
      },
    };

    await expect(
      preserveClaimedPartnerRegistrations(tx as never, "event-1", "es-1", "org-1"),
    ).resolves.toBe(1);
    expect(scholarshipCreate).not.toHaveBeenCalled();
    expect(affiliateUpdate).not.toHaveBeenCalled();

    mocks.affiliateFindFirst.mockResolvedValue({
      ...linkedOrg(2),
      notes: "[cos:retiredPartnerGrants reg=reg-other]",
    });
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: "es-1", notes },
    ]);
    mocks.sponsorCompTicketFindMany.mockResolvedValue([]);
    const notesOnly = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(notesOnly.used).toBe(0);
    expect(notesOnly.remaining).toBe(2);

    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "seat-1", status: "CLAIMED", claimedByRegistrationId: "reg-pass" },
    ]);
    const issued = await readAffiliatePartnerPassBudget(prisma, {
      eventId: "event-1",
      affiliateOrganizationId: "org-1",
    });
    expect(issued.used).toBe(1);
    expect(issued.remaining).toBe(1);
  });

  it("retires only the partner that points at the removed sponsor", async () => {
    const linkedElsewhere = encodeCommunityPartnerNotes({
      affiliateOrgId: "org-2",
      eventSponsorId: "es-2",
    });
    mocks.affiliateFindMany.mockResolvedValue([
      { id: "org-1", notes },
      { id: "org-2", notes: linkedElsewhere },
    ]);
    mocks.affiliateUpdate.mockResolvedValue({});

    await retireCommunityPartnerLinkForSponsor(prisma, "event-1", "es-1");

    expect(mocks.affiliateUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.affiliateUpdate).toHaveBeenCalledWith({
      where: { id: "org-1" },
      data: { notes: "[cos:retiredCommunityPartner]" },
    });
  });
});
