/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type * as CompTickets from "@/lib/sponsor-comp-tickets";
import type * as SponsorshipRead from "@/lib/services/sponsorship-read";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  report: vi.fn(),
  currentUser: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  compTicketFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  sponsorAccessForUser: vi.fn(),
  effectiveBenefits: vi.fn(),
  listBooths: vi.fn(),
  availability: vi.fn(),
  getCompTicketUsage: vi.fn(),
  sponsorFindFirst: vi.fn(),
}));

vi.mock("@/lib/sponsor-access", async original => ({
  ...await original<object>(), sponsorAccessForUser: mocks.sponsorAccessForUser,
}));
vi.mock("@/lib/sponsor-report-access", () => ({ sponsorReportAvailable: mocks.report }));
vi.mock("@/lib/auth", () => ({
  requireAuthOrDemoEventSponsor: mocks.access,
  requireAdminOrDemoEvent: vi.fn(),
  getCurrentUser: mocks.currentUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: { findUnique: mocks.eventSponsorFindUnique, findMany: vi.fn(async () => []) },
    sponsorCompTicket: { findMany: mocks.compTicketFindMany },
    registration: { findMany: mocks.registrationFindMany },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    sponsor: { findFirst: mocks.sponsorFindFirst },
  },
}));

vi.mock("@/lib/services/sponsorship", async () => {
  const { computeCompAllotmentUsage, resolveCompAllotment } = await vi.importActual<
    typeof CompTickets
  >("@/lib/sponsor-comp-tickets");

  return {
    computeCompAllotmentUsage,
    getEffectiveBenefitsForEventSponsor: mocks.effectiveBenefits,
    resolveCompAllotment,
  };
});

vi.mock("@/lib/services/sponsorship-read", async (importOriginal) => {
  const actual = await importOriginal<
    typeof SponsorshipRead
  >();

  return {
    ...actual,
    activeBoothFor: vi.fn(() => null),
    listBoothsForSponsor: mocks.listBooths,
    getCompTicketUsage: mocks.getCompTicketUsage,
  };
});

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
import PartnerPagePanel from "../../src/app/(public)/sponsor/[eventSponsorId]/partner-page-panel";
import type { CompPassesPanel } from "@/lib/sponsor-comp-passes";

const EVENT_SPONSOR_ID = "event-sponsor-real";
const ATTENDEE_EMAIL = "real.attendee@example.com";
const ATTENDEE_NAME = "Real Attendee";
const SPONSOR_CONTACT_NAME = "Private Sponsor Contact";
const SPONSOR_CONTACT_EMAIL = "private.sponsor@example.com";
const SPONSOR_CONTACT_PHONE = "+1-555-0109";
const SPONSOR_CLERK_USER_ID = "user_private_sponsor";
const STRIPE_PAYMENT_ID = "pi_private_sponsor_payment";
const CONTRACT_URL = "https://contracts.example/private-sponsor.pdf";
const SPONSOR_NOTES = "Private organizer notes for this sponsor";
const PIPELINE_AMOUNT_CENTS = 9876543;
const OTHER_SPONSOR_PURCHASE_ID = "purchase-other-sponsor-private";
const OWN_SPONSOR_PURCHASE_ID = "purchase-own-sponsor";
const DRAFT_BOOTH_HEADLINE = "Confidential launch draft";
const OVERRIDE_ALLOTMENT = 8675309;

function pageProps() {
  return {
    params: Promise.resolve({ eventSponsorId: EVENT_SPONSOR_ID }),
    searchParams: Promise.resolve({}),
  };
}

vi.mock("@/lib/services/sponsor-pass-availability", () => ({
  sponsorPassAvailability: mocks.availability,
}));

type DashboardProps = {
  ticketTypes: unknown[];
  // #876: the profile panel is followed by the company contacts panel.
  companyProfile: ReactElement<{
    children: [ReactElement<{ company: object }>, ReactElement<Record<string, unknown>>];
  }> | null;
  eventSponsor: Record<string, unknown>;
  passesPanel: CompPassesPanel;
  addOns: Array<Record<string, unknown>>;
  compUsage: Record<string, unknown>;
  reportAvailable: boolean;
};

type SponsorPageElement = ReactElement<{
  children: Array<ReactElement<DashboardProps>>;
}>;

function dashboardPropsFrom(page: SponsorPageElement): DashboardProps {
  return page.props.children[0].props;
}

function passesFrom(page: SponsorPageElement): CompPassesPanel {
  return dashboardPropsFrom(page).passesPanel;
}

describe("sponsor dashboard demo comp-pass privacy (#476)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.report.mockResolvedValue(false);
    mocks.currentUser.mockResolvedValue({
      id: "owner-user",
      email: "owner@example.com",
      role: "sponsor",
    });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "event-sponsor-real", sponsorId: "sponsor-real", eventId: "event-demo" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue({
      id: EVENT_SPONSOR_ID,
      eventId: "event-demo",
      sponsorId: "sponsor-real",
      deliverables: [],
      customBenefits: { compTicketAllotment: OVERRIDE_ALLOTMENT },
      logoUrl: null,
      event: {
        id: "event-demo",
        name: "Demo-enabled event with real data",
        slug: "demo-event",
        timezone: "UTC",
        startDate: new Date("2026-12-01T00:00:00Z"),
        endDate: new Date("2026-12-02T00:00:00Z"),
        demoMode: true,
        sponsorAddOns: [
          {
            id: "addon-real",
            eventId: "event-demo",
            name: "Reception",
            description: "Reception sponsor",
            price: 250000,
            inventory: 3,
            displayOrder: 0,
            isActive: true,
            _count: { purchases: 2 },
            purchases: [
              {
                id: "purchase-own-sponsor",
                eventSponsorId: EVENT_SPONSOR_ID,
                addOnId: "addon-real",
                paid: true,
                createdAt: new Date("2026-01-01T00:00:00Z"),
              },
              {
                id: OTHER_SPONSOR_PURCHASE_ID,
                eventSponsorId: "event-sponsor-other",
                addOnId: "addon-real",
                paid: false,
                createdAt: new Date("2026-01-02T00:00:00Z"),
              },
            ],
          },
        ],
      },
      sponsor: {
        id: "sponsor-real",
        companyName: "Real Sponsor",
        logoUrl: null,
        contactName: SPONSOR_CONTACT_NAME,
        contactEmail: SPONSOR_CONTACT_EMAIL,
        contactPhone: SPONSOR_CONTACT_PHONE,
        clerkUserId: SPONSOR_CLERK_USER_ID,
      },
      paid: true,
      stripePaymentId: STRIPE_PAYMENT_ID,
      contractUrl: CONTRACT_URL,
      notes: SPONSOR_NOTES,
      pipelineAmountCents: PIPELINE_AMOUNT_CENTS,
      tier: {
        id: "tier-real",
        name: "Gold",
        ticketsIncluded: 1,
        boothIncluded: false,
        boothSizeOptions: [],
        benefitItems: [],
      },
      benefitStatuses: [],
      compTickets: [{ status: "CLAIMED" }],
      addOns: [
        {
          id: OWN_SPONSOR_PURCHASE_ID,
          addOnId: "addon-real",
          paid: true,
          addOn: {
            name: "Reception",
            description: "Reception sponsor",
            price: 250000,
          },
        },
      ],
      booths: [],
      virtualBooth: {
        headline: DRAFT_BOOTH_HEADLINE,
        body: "Unpublished booth copy",
        videoUrl: "https://video.example/private-draft",
        isPublished: false,
        offers: [],
        assets: [],
      },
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
      {
        id: "registration-real",
        firstName: "Real",
        lastName: "Attendee",
        status: "CONFIRMED",
        checkInAt: null,
      },
    ]);
    mocks.availability.mockResolvedValue(null);
    mocks.ticketTypeFindMany.mockResolvedValue([
      { id: "ticket-real", name: "Sponsor pass", isComped: true, price: 0 },
    ]);
    mocks.getCompTicketUsage.mockResolvedValue({
      allotment: OVERRIDE_ALLOTMENT,
      used: 1,
      claimed: 1,
      open: 0,
      revoked: 0,
      remaining: OVERRIDE_ALLOTMENT - 1,
      canAllocate: () => true,
      summaryLabel: `1 claimed · ${OVERRIDE_ALLOTMENT - 1} of ${OVERRIDE_ALLOTMENT} remaining`,
      eventSponsorId: EVENT_SPONSOR_ID,
      eventId: "event-demo",
      eventSlug: "demo-event",
      tierTicketsIncluded: 1,
      overrideAllotment: OVERRIDE_ALLOTMENT,
    });
  });

  it("omits real claimed-attendee identity for a demo-session viewer", async () => {
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });

    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    const passes = passesFrom(page);

    expect(passes.summaryLabel).toBe("Issued 1 · Claimed 1 · Checked in 0");
    expect(passes.rows).toEqual([
      expect.objectContaining({
        id: "comp-real",
        partnerStatus: "claimed",
        attendeeName: null,
      }),
    ]);
    expect(passes.rows[0]).not.toHaveProperty("claimedByRegistrationId");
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
    expect(mocks.getCompTicketUsage).not.toHaveBeenCalled();
  });

  it("serializes only the demo-safe dashboard projection", async () => {
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });

    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    const props = dashboardPropsFrom(page);
    const serialized = JSON.stringify(props);

    for (const privateValue of [
      SPONSOR_CONTACT_NAME,
      SPONSOR_CONTACT_EMAIL,
      SPONSOR_CONTACT_PHONE,
      SPONSOR_CLERK_USER_ID,
      STRIPE_PAYMENT_ID,
      CONTRACT_URL,
      SPONSOR_NOTES,
      String(PIPELINE_AMOUNT_CENTS),
      OTHER_SPONSOR_PURCHASE_ID,
      DRAFT_BOOTH_HEADLINE,
      String(OVERRIDE_ALLOTMENT),
      ATTENDEE_EMAIL,
      ATTENDEE_NAME,
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
    expect(props.eventSponsor).not.toHaveProperty("paid");
    expect(props.eventSponsor).toEqual(
      expect.objectContaining({
        addOns: [
          expect.not.objectContaining({ paid: expect.anything() }),
        ],
        virtualBooth: null,
      }),
    );
    expect(mocks.availability).not.toHaveBeenCalled();
    expect(props.ticketTypes).toEqual([]);
    expect(props.compUsage).not.toHaveProperty("overrideAllotment");
    expect(props.compUsage).toEqual({
      allotment: 1,
      claimed: 1,
      open: 0,
      remaining: 0,
      summaryLabel: "1 claimed · 0 of 1 remaining",
      tierTicketsIncluded: 1,
    });
    expect(props.reportAvailable).toBe(false);
    expect(mocks.report).not.toHaveBeenCalled();
    expect(props.addOns).toEqual([
      expect.objectContaining({ id: "addon-real", purchaseCount: 2 }),
    ]);
    const query = mocks.eventSponsorFindUnique.mock.calls[0]?.[0];
    expect(query).toEqual(
      expect.objectContaining({
        select: expect.objectContaining({
          sponsor: { select: { companyName: true, logoUrl: true } },
          event: expect.objectContaining({
            select: expect.objectContaining({
              sponsorAddOns: expect.objectContaining({
                select: expect.objectContaining({
                  _count: { select: { purchases: true } },
                }),
              }),
            }),
          }),
        }),
      }),
    );
    expect(query.select.reps).toBe(false);
    expect(query.select.deliverables).toBe(false);
    expect(props.companyProfile).toBeNull();
    expect(query.select).not.toHaveProperty("contractUrl");
    expect(query.select).not.toHaveProperty("stripePaymentId");
    expect(query.select).not.toHaveProperty("notes");
    expect(query.select).not.toHaveProperty("pipelineAmountCents");
    expect(
      query.select.event.select.sponsorAddOns.select,
    ).not.toHaveProperty("purchases");
  });

  it("rejects an unrelated sponsorship URL before any dashboard queries", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "other-event", sponsorId: "sponsor-real", eventId: "other" }]);
    await expect(SponsorshipDetailPage(pageProps())).rejects.toThrow("NEXT_REDIRECT:/sponsor");
    expect(mocks.eventSponsorFindUnique).not.toHaveBeenCalled();
    expect(mocks.listBooths).not.toHaveBeenCalled();
    expect(mocks.compTicketFindMany).not.toHaveBeenCalled();
  });

  it("reads current deadlines inside the authorized deal and rechecks access on reload", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    const row = await mocks.eventSponsorFindUnique();
    mocks.eventSponsorFindUnique.mockClear();
    const item = { id: "a", name: "Logo", status: "PENDING", dueAt: null };
    const getPanel = async (status: string) => {
      mocks.eventSponsorFindUnique.mockResolvedValue({ ...row, deliverables: [{ ...item, status }] });
      const page = await SponsorshipDetailPage(pageProps());
      return page.props.children[1].props.children[0].props;
    };
    expect(await getPanel("PENDING")).toMatchObject({ items: [item], timeZone: "UTC" });
    const query = mocks.eventSponsorFindUnique.mock.calls[0][0];
    expect(query.where).toEqual({ id: EVENT_SPONSOR_ID, eventId: row.eventId, sponsorId: row.sponsorId });
    expect(query.select.deliverables.where).toMatchObject({
      eventId: row.eventId, eventSponsorId: EVENT_SPONSOR_ID,
    });
    expect(await getPanel("RECEIVED")).toMatchObject({ items: [{ ...item, status: "RECEIVED" }] });
    mocks.sponsorAccessForUser.mockResolvedValue([]);
    await expect(SponsorshipDetailPage(pageProps())).rejects.toThrow("NEXT_REDIRECT:/sponsor");
    expect(mocks.eventSponsorFindUnique).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("projects only current report eligibility (%s) for the authorized sponsor", async allowed => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    const es = await mocks.eventSponsorFindUnique();
    mocks.eventSponsorFindUnique.mockResolvedValue({ ...es, event: { ...es.event, demoMode: false } });
    mocks.report.mockResolvedValue(allowed);
    const page = await SponsorshipDetailPage(pageProps()) as SponsorPageElement;
    expect(mocks.report).toHaveBeenCalledWith(expect.anything(),
      { id: EVENT_SPONSOR_ID, eventId: "event-demo", sponsorId: "sponsor-real" });
    expect(dashboardPropsFrom(page).reportAvailable).toBe(allowed);
  });

  it("keeps site admin access without a sponsor assignment", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "site-admin" });
    mocks.currentUser.mockResolvedValue({ id: "site-admin", role: "admin" });
    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    expect(dashboardPropsFrom(page).companyProfile).toBeNull();
    expect(dashboardPropsFrom(page).eventSponsor.id).toBe(EVENT_SPONSOR_ID);
    expect(mocks.sponsorAccessForUser).not.toHaveBeenCalled();
  });

  it("only sends the four company fields to a current membership editor", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    const row = await mocks.eventSponsorFindUnique();
    mocks.eventSponsorFindUnique.mockResolvedValue({ ...row, reps: [] });
    const legacy = await SponsorshipDetailPage(pageProps()) as SponsorPageElement;
    expect(dashboardPropsFrom(legacy).companyProfile).toBeNull();
    // Contact names and addresses are not even read without current membership.
    expect(mocks.sponsorFindFirst).not.toHaveBeenCalled();
    const query = mocks.eventSponsorFindUnique.mock.calls.at(-1)?.[0];
    expect(query.select.reps.where).toEqual({
      clerkUserId: "owner-user", isSponsorAdmin: true, removedAt: null,
      eventSponsor: { event: { demoMode: false } },
    });
    const company = { companyName: "Garden", website: null, logoUrl: null, description: "Tools" };
    mocks.eventSponsorFindUnique.mockResolvedValue({
      ...row, reps: [{ id: "admin" }], sponsor: { ...row.sponsor, ...company },
    });
    const contact = {
      id: "contact-1", name: SPONSOR_CONTACT_NAME, email: SPONSOR_CONTACT_EMAIL, role: "OTHER",
      isPrimary: true, createdAt: new Date(0),
    };
    mocks.sponsorFindFirst.mockResolvedValue({
      contactName: "Legacy", contactEmail: "legacy@example.com", contacts: [contact],
    });
    const admin = await SponsorshipDetailPage(pageProps()) as SponsorPageElement;
    const [profile, contacts] = dashboardPropsFrom(admin).companyProfile?.props.children ?? [];
    expect(profile?.props.company).toEqual(company);
    expect(contacts?.props).toEqual({
      eventSponsorId: EVENT_SPONSOR_ID, contacts: [contact],
      embeddedName: "Legacy", embeddedEmail: "legacy@example.com",
    });
    // The contact read repeats the membership filter instead of trusting the earlier query.
    expect(mocks.sponsorFindFirst.mock.calls[0][0].where).toEqual({
      id: row.sponsorId,
      events: { some: { id: EVENT_SPONSOR_ID, reps: { some: query.select.reps.where } } },
    });
    // A membership removed between the two reads returns no row and renders no contacts.
    mocks.sponsorFindFirst.mockResolvedValue(null);
    const raced = await SponsorshipDetailPage(pageProps()) as SponsorPageElement;
    expect(dashboardPropsFrom(raced).companyProfile?.props.children[1]).toBeNull();
  });

  it("sends only permitted choices and their remaining counts to the owner", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    mocks.ticketTypeFindMany.mockResolvedValue([
      { id: "ticket-real", name: "Sponsor pass", isComped: true, price: 0 },
      { id: "hidden", name: "Private", isComped: false, price: 999 },
    ]);
    mocks.availability.mockResolvedValue(new Map([["ticket-real", 2]]));
    const props = dashboardPropsFrom(await SponsorshipDetailPage(pageProps()) as SponsorPageElement);
    expect(mocks.availability).toHaveBeenCalledWith(expect.anything(),
      { eventId: "event-demo", eventSponsorId: EVENT_SPONSOR_ID }, OVERRIDE_ALLOTMENT - 1);
    expect(props.ticketTypes).toEqual([{ id: "ticket-real", name: "Sponsor pass", isComped: true, remaining: 2 }]);
  });

  it("restores only the open assignment and its delivery version on a fresh dashboard read", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    const es = await mocks.eventSponsorFindUnique();
    mocks.eventSponsorFindUnique.mockResolvedValue({ ...es, event: { ...es.event, demoMode: false } });
    const open = {
      id: "seat", status: "ALLOCATED", ticketTypeId: "ticket-real", claimedByRegistrationId: null,
      updatedAt: new Date(123), assigneeEmail: "guest@example.test", assigneeName: "Secret name",
      lastSentAt: null, claimTokenExpiresAt: null, claimToken: "private-link", claimTokenHash: "private-hash",
    };
    const load = async () => passesFrom(await SponsorshipDetailPage(pageProps()) as SponsorPageElement).rows;
    mocks.compTicketFindMany.mockResolvedValue([open]);
    expect(await load()).toEqual([{
      id: "seat", ticketTypeName: "Sponsor pass", partnerStatus: "unclaimed", attendeeName: null,
      checkInAt: null, checkInLabel: null, canRevoke: true,
      assignment: { version: 123, recipient: "guest@example.test", delivery: "unconfirmed", expired: false },
    }]);
    const query = mocks.compTicketFindMany.mock.calls[0][0];
    expect(query.where).toEqual({ eventSponsorId: EVENT_SPONSOR_ID, eventId: es.eventId });
    for (const key of ["claimedByEmail", "claimToken", "claimTokenHash", "assigneeName"]) {
      expect(query.select).not.toHaveProperty(key);
    }
    mocks.compTicketFindMany.mockResolvedValue([{ ...open, status: "SENT", updatedAt: new Date(124), lastSentAt: new Date(123) }]);
    expect(await load()).toMatchObject([{ assignment: { delivery: "sent", version: 124 } }]);
    mocks.compTicketFindMany.mockResolvedValue([{ ...open, assigneeEmail: null, claimTokenExpiresAt: new Date(1) }]);
    expect(await load()).toMatchObject([{ assignment: { delivery: "open", expired: true, recipient: null } }]);
    mocks.compTicketFindMany.mockResolvedValue([{ ...open, status: "CLAIMED", claimedByEmail: ATTENDEE_EMAIL }]);
    const claimed = await load();
    expect(claimed[0]).toMatchObject({ canRevoke: false });
    expect(claimed[0]).not.toHaveProperty("assignment");
    expect(JSON.stringify(claimed)).not.toContain("guest@example.test");
    mocks.compTicketFindMany.mockResolvedValue([open]);
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });
    expect((await load())[0]).not.toHaveProperty("assignment");
    expect(mocks.compTicketFindMany.mock.calls.at(-1)![0].select).not.toHaveProperty("assigneeEmail");
  });

  it("mounts the authorized partner editor only for an explicit non-read-only membership", async () => {
    const row = await mocks.eventSponsorFindUnique();
    mocks.eventSponsorFindUnique.mockResolvedValue({
      ...row, reps: [{ id: "active-admin" }], event: { ...row.event, demoMode: false },
    });
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    const panel = async () => {
      const page = await SponsorshipDetailPage(pageProps());
      return page.props.children[1].props.children.find(
        (child: ReactElement | null) => child?.type === PartnerPagePanel,
      );
    };
    expect((await panel())?.props).toEqual({ actorId: "owner-user", eventSponsorId: EVENT_SPONSOR_ID });
    mocks.access.mockResolvedValue({ mode: "user", readOnly: true, userId: "owner-user" });
    expect(await panel()).toBeUndefined();
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });
    mocks.eventSponsorFindUnique.mockResolvedValue({ ...row, reps: [] });
    expect(await panel()).toBeUndefined();
    mocks.access.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });
    expect(await panel()).toBeUndefined();
  });

  it("shows only the claimed attendee name to the owning sponsor", async () => {
    mocks.access.mockResolvedValue({ mode: "user", readOnly: false, userId: "owner-user" });

    const page = (await SponsorshipDetailPage(pageProps())) as SponsorPageElement;
    const passes = passesFrom(page);

    expect(passes.rows[0]).toEqual(
      expect.objectContaining({
        attendeeName: ATTENDEE_NAME,
        partnerStatus: "claimed",
      }),
    );
    expect(passes.rows[0]).not.toHaveProperty("claimedByRegistrationId");
    expect(mocks.compTicketFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ claimedByRegistrationId: true }),
      }),
    );
    expect(mocks.compTicketFindMany.mock.calls[0][0].select).not.toHaveProperty(
      "claimedByEmail",
    );
    expect(mocks.registrationFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["registration-real"] }, eventId: "event-demo" },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        status: true,
        checkInAt: true,
      },
    });
    const props = dashboardPropsFrom(page);
    expect(props.eventSponsor).toEqual(
      expect.objectContaining({
        id: EVENT_SPONSOR_ID,
        paid: true,
        sponsor: expect.objectContaining({ companyName: "Real Sponsor" }),
        tier: expect.objectContaining({ name: "Gold" }),
        addOns: [expect.objectContaining({ paid: true })],
        virtualBooth: expect.objectContaining({
          headline: DRAFT_BOOTH_HEADLINE,
          isPublished: false,
        }),
      }),
    );
    expect(props.compUsage).toEqual(
      expect.objectContaining({
        allotment: OVERRIDE_ALLOTMENT,
        remaining: OVERRIDE_ALLOTMENT - 1,
        summaryLabel: `1 claimed · ${OVERRIDE_ALLOTMENT - 1} of ${OVERRIDE_ALLOTMENT} remaining`,
        tierTicketsIncluded: 1,
        overrideAllotment: OVERRIDE_ALLOTMENT,
      }),
    );
  });
});
