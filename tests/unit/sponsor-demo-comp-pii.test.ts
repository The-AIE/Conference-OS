/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  currentUser: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  compTicketFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  sponsorForUser: vi.fn(),
  effectiveBenefits: vi.fn(),
  listBooths: vi.fn(),
  compUsage: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAuthOrDemoEventSponsor: mocks.access,
  getCurrentUser: mocks.currentUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: { findUnique: mocks.eventSponsorFindUnique },
    sponsorCompTicket: { findMany: mocks.compTicketFindMany },
    registration: { findMany: mocks.registrationFindMany },
    ticketType: { findMany: mocks.ticketTypeFindMany },
  },
}));

vi.mock("@/lib/services/sponsorship", () => ({
  sponsorForUser: mocks.sponsorForUser,
  getEffectiveBenefitsForEventSponsor: mocks.effectiveBenefits,
  resolveCompAllotment: vi.fn(() => 1),
}));

vi.mock("@/lib/services/sponsorship-read", () => ({
  activeBoothFor: vi.fn(() => null),
  listBoothsForSponsor: mocks.listBooths,
  getCompTicketUsage: mocks.compUsage,
}));

vi.mock("@/lib/booth-lead-capture", () => ({
  SPONSOR_LEADS_DEFAULT_PAGE_SIZE: 25,
  listLeadsForEventSponsor: vi.fn(async () => ({ leads: [], total: 0 })),
}));

vi.mock("@/lib/crm/enrichment", () => ({
  getLeadsEnrichmentForSponsor: vi.fn(async () => []),
}));

vi.mock("@/lib/success-checklists", () => ({
  buildSponsorSuccessChecklist: vi.fn(() => ({ items: [] })),
}));

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
}));

vi.mock(
  "../../src/app/(public)/sponsor/[eventSponsorId]/sponsor-dashboard",
  () => ({ default: vi.fn(() => null) }),
);

vi.mock(
  "../../src/app/(public)/sponsor/[eventSponsorId]/sponsor-leads-panel",
  () => ({ default: vi.fn(() => null) }),
);

import SponsorshipDetailPage from "../../src/app/(public)/sponsor/[eventSponsorId]/page";
import type { CompPassesPanel } from "@/lib/sponsor-comp-passes";

const EVENT_SPONSOR_ID = "event-sponsor-real";
const ATTENDEE_EMAIL = "real.attendee@example.com";
const ATTENDEE_NAME = "Real Attendee";

function pageProps() {
  return {
    params: Promise.resolve({ eventSponsorId: EVENT_SPONSOR_ID }),
    searchParams: Promise.resolve({}),
  };
}

type SponsorPageElement = ReactElement<{
  children: Array<ReactElement<{ passesPanel: CompPassesPanel }>>;
}>;

function passesFrom(page: SponsorPageElement): CompPassesPanel {
  return page.props.children[0].props.passesPanel;
}

describe("sponsor dashboard demo comp-pass privacy (#476)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({
      id: "owner-user",
      email: "owner@example.com",
      role: "sponsor",
    });
    mocks.sponsorForUser.mockResolvedValue({ id: "sponsor-real" });
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: EVENT_SPONSOR_ID,
      eventId: "event-demo",
      sponsorId: "sponsor-real",
      customBenefits: null,
      logoUrl: null,
      event: {
        id: "event-demo",
        name: "Demo-enabled event with real data",
        slug: "demo-event",
        startDate: new Date("2026-12-01T00:00:00Z"),
        endDate: new Date("2026-12-02T00:00:00Z"),
        demoMode: true,
        sponsorAddOns: [],
      },
      sponsor: { id: "sponsor-real", companyName: "Real Sponsor", logoUrl: null },
      tier: { ticketsIncluded: 1, benefitItems: [] },
      benefitStatuses: [],
      addOns: [],
      booths: [],
      virtualBooth: null,
    });
    mocks.listBooths.mockResolvedValue([]);
    mocks.effectiveBenefits.mockResolvedValue({ benefits: [], statuses: [] });
    mocks.compTicketFindMany.mockResolvedValue([
      {
        id: "comp-real",
        status: "CLAIMED",
        claimedByEmail: ATTENDEE_EMAIL,
        claimedByRegistrationId: "registration-real",
        ticketTypeId: "ticket-real",
      },
    ]);
    mocks.registrationFindMany.mockResolvedValue([
      { id: "registration-real", firstName: "Real", lastName: "Attendee" },
    ]);
    mocks.ticketTypeFindMany.mockResolvedValue([
      { id: "ticket-real", name: "Sponsor pass", isComped: true, price: 0 },
    ]);
    mocks.compUsage.mockResolvedValue({
      claimed: 1,
      open: 0,
      remaining: 0,
      used: 1,
      summaryLabel: "1 of 1 passes claimed",
      tierTicketsIncluded: 1,
      overrideAllotment: null,
    });
  });

  it("omits real claimed-attendee identity for a demo-session viewer", async () => {
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });

    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    const passes = passesFrom(page);

    expect(passes.summaryLabel).toBe("1 of 1 pass claimed");
    expect(passes.rows).toEqual([
      expect.objectContaining({
        id: "comp-real",
        status: "CLAIMED",
        claimedByEmail: null,
        claimedByRegistrationId: null,
        claimedAttendeeName: null,
      }),
    ]);
    expect(mocks.compTicketFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: {
          id: true,
          status: true,
          ticketTypeId: true,
        },
      }),
    );
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it("keeps claimed-attendee identity visible to the owning sponsor", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });

    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    const passes = passesFrom(page);

    expect(passes.rows[0]).toEqual(
      expect.objectContaining({
        claimedByEmail: ATTENDEE_EMAIL,
        claimedByRegistrationId: "registration-real",
        claimedAttendeeName: ATTENDEE_NAME,
      }),
    );
    expect(mocks.compTicketFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          claimedByEmail: true,
          claimedByRegistrationId: true,
        }),
      }),
    );
    expect(mocks.registrationFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["registration-real"] } },
      select: { id: true, firstName: true, lastName: true },
    });
  });
});
