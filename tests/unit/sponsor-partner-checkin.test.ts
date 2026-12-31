/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Partner portal: partner portal shows which issued passes were claimed and checked
 * in at the venue. Drives the real sponsor page with mocked auth/Prisma to
 * pin the data boundary: registrations are read only for this sponsor's own
 * passes within its event, and only name + status reach the client.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  discountCodeFindFirst: vi.fn(),
  discountCodeFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorUpdate: vi.fn(),
  sponsorCompTicketFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  requireAdmin: vi.fn(),
  requireAuthOrDemoEventSponsor: vi.fn(),
  getCurrentUser: vi.fn(),
  sponsorAccessForUser: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("@/lib/sponsor-access", async original => ({
  ...await original<object>(), sponsorAccessForUser: mocks.sponsorAccessForUser,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    discountCode: {
      findFirst: mocks.discountCodeFindFirst,
      findMany: mocks.discountCodeFindMany,
    },
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    eventSponsor: {
      findFirst: mocks.eventSponsorFindFirst,
      findUnique: mocks.eventSponsorFindUnique,
      findMany: vi.fn(async () => []),
      update: mocks.eventSponsorUpdate,
    },
    sponsorCompTicket: { findMany: mocks.sponsorCompTicketFindMany },
    registration: { findMany: mocks.registrationFindMany },
  },
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
  requireAuthOrDemoEventSponsor: mocks.requireAuthOrDemoEventSponsor,
  requireAdminOrDemoEvent: vi.fn(),
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}));

vi.mock("@/lib/services/sponsorship", () => ({
  getEffectiveBenefitsForEventSponsor: vi.fn(async () => ({
    benefits: [],
    statuses: [],
  })),
  resolveCompAllotment: vi.fn(() => 0),
}));
vi.mock("@/lib/services/sponsorship-read", () => ({
  activeBoothFor: vi.fn(() => null),
  getCompTicketUsage: vi.fn(async () => ({
    claimed: 0,
    open: 0,
    remaining: 0,
    used: 0,
    summaryLabel: "",
    tierTicketsIncluded: 0,
    overrideAllotment: null,
  })),
  listBoothsForSponsor: vi.fn(async () => []),
}));
vi.mock("@/lib/success-checklists", () => ({
  buildSponsorSuccessChecklist: vi.fn(() => null),
}));
vi.mock("@/lib/booth-lead-capture", () => ({
  listLeadsForEventSponsor: vi.fn(async () => ({ leads: [], total: 0 })),
  SPONSOR_LEADS_DEFAULT_PAGE_SIZE: 50,
}));
vi.mock("@/lib/crm/enrichment", () => ({
  getLeadsEnrichmentForSponsor: vi.fn(async () => []),
}));
// Client components are irrelevant to the server boundary under test.
vi.mock("../../src/app/(public)/sponsor/[eventSponsorId]/sponsor-dashboard", () => ({
  default: () => null,
}));
vi.mock("../../src/app/(public)/sponsor/[eventSponsorId]/sponsor-leads-panel", () => ({
  default: () => null,
}));

import SponsorshipDetailPage from "../../src/app/(public)/sponsor/[eventSponsorId]/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u1" });
  mocks.getCurrentUser.mockResolvedValue({ id: "u1", email: "lead@echo.org", role: "sponsor" });
  mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_echo", sponsorId: "sp_echo", eventId: "event_1" }]);
  mocks.eventFindUnique.mockResolvedValue({ timezone: "America/New_York", ticketSaleOpen: true });
  mocks.ticketTypeFindMany.mockResolvedValue([{ id: "tt_comm", name: "Community Pass", isComped: true, price: 0 }]);
  mocks.eventSponsorFindUnique.mockResolvedValue({
    id: "es_echo",
    eventId: "event_1",
    sponsorId: "sp_echo",
    customBenefits: null,
    logoUrl: null,
    event: {
      id: "event_1",
      name: "All Things AI 2027",
      slug: "ata-2027",
      startDate: new Date("2027-04-15T12:00:00Z"),
      endDate: new Date("2027-04-16T22:00:00Z"),
      timezone: "America/New_York",
      demoMode: false,
      sponsorAddOns: [],
    },
    sponsor: { companyName: "echo", logoUrl: null },
    tier: { name: "Community Partner", price: 0, kind: "LEVEL", ticketsIncluded: 4, benefitItems: [] },
    benefitStatuses: [],
    addOns: [],
    booths: [],
    virtualBooth: null,
  });
  mocks.sponsorCompTicketFindMany.mockResolvedValue([
    { id: "ct_1", status: "SENT", claimedByRegistrationId: null, ticketTypeId: "tt_comm" },
    { id: "ct_2", status: "CLAIMED", claimedByRegistrationId: "reg_ada", ticketTypeId: "tt_comm" },
    { id: "ct_3", status: "CLAIMED", claimedByRegistrationId: "reg_grace", ticketTypeId: "tt_comm" },
    { id: "ct_4", status: "REVOKED", claimedByRegistrationId: null, ticketTypeId: "tt_comm" },
  ]);
  mocks.registrationFindMany.mockResolvedValue([
    { id: "reg_ada", firstName: "Ada", lastName: "Lovelace", status: "CONFIRMED", checkInAt: null },
    // Written by kiosk / offline reconciliation: status + checkInAt.
    {
      id: "reg_grace",
      firstName: "Grace",
      lastName: "Hopper",
      status: "CHECKED_IN",
      checkInAt: new Date("2027-04-16T13:42:00Z"),
    },
  ]);
});
async function renderProps() {
  const element = (await SponsorshipDetailPage({
    params: Promise.resolve({ eventSponsorId: "es_echo" }),
    searchParams: Promise.resolve({}),
  })) as { props: { children: Array<{ props: Record<string, unknown> }> } };
  return element.props.children[0].props;
}

describe("partner portal: claimed / checked-in passes", () => {
  it("reads passes for this sponsor only and never selects the attendee-entered email", async () => {
    await renderProps();
    const args = mocks.sponsorCompTicketFindMany.mock.calls[0][0];
    expect(args.where).toEqual({ eventSponsorId: "es_echo", eventId: "event_1" });
    expect(args.select).not.toHaveProperty("claimedByEmail");
  });

  it("reads registrations only for this sponsor's claimed passes, within its own event, name + status fields only", async () => {
    await renderProps();
    const args = mocks.registrationFindMany.mock.calls[0][0];
    expect(args.where).toEqual({ id: { in: ["reg_ada", "reg_grace"] }, eventId: "event_1" });
    expect(Object.keys(args.select).sort()).toEqual(
      ["checkInAt", "firstName", "id", "lastName", "status"].sort()
    );
  });

  it("passes per-ticket status and the summary line to the dashboard", async () => {
    const props = await renderProps();
    const panel = props.passesPanel as {
      summaryLabel: string;
      rows: Array<{ id: string; partnerStatus: string; attendeeName: string | null; checkInLabel: string | null }>;
    };
    expect(panel.summaryLabel).toBe("Issued 3 · Claimed 2 · Checked in 1");
    expect(panel.rows.map((r) => [r.id, r.partnerStatus, r.attendeeName, r.checkInLabel])).toEqual([
      ["ct_1", "unclaimed", null, null],
      ["ct_2", "claimed", "Ada Lovelace", null],
      ["ct_3", "checked_in", "Grace Hopper", "Apr 16, 9:42 AM EDT"],
    ]);
  });

  it("a later undo of the check-in shows the pass as claimed again", async () => {
    mocks.registrationFindMany.mockResolvedValue([
      { id: "reg_ada", firstName: "Ada", lastName: "Lovelace", status: "CONFIRMED", checkInAt: null },
      { id: "reg_grace", firstName: "Grace", lastName: "Hopper", status: "CONFIRMED", checkInAt: null },
    ]);
    const props = await renderProps();
    const panel = props.passesPanel as { summaryLabel: string };
    expect(panel.summaryLabel).toBe("Issued 3 · Claimed 2 · Checked in 0");
  });

  it("does not load attendee data for a different partner's user", async () => {
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_other", sponsorId: "sp_other", eventId: "event_1" }]);
    await expect(renderProps()).rejects.toThrow("REDIRECT:/sponsor");
    expect(mocks.eventSponsorFindUnique).not.toHaveBeenCalled();
    expect(mocks.sponsorCompTicketFindMany).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });
});
