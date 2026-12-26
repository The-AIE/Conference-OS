/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Community partners see their own discount code in the partner
 * portal. Covers the pure helpers, the event-scoped server loader, the
 * organizer link mutation, and the partner-page authz boundary.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  discountCodeFindFirst: vi.fn(),
  discountCodeFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  getCompTicketUsageByEvent: vi.fn(),
  txEventSponsorFindUnique: vi.fn(),
  eventSponsorFindFirstOrThrow: vi.fn(),
  eventSponsorUpdate: vi.fn(),
  registrationCount: vi.fn(),
  sponsorCompTicketFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  requireEventPermission: vi.fn(),
  requireAuthOrDemoEventSponsor: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
  listCommunityPartners: vi.fn(),
  getCurrentUser: vi.fn(),
  sponsorAccessForUser: vi.fn(),
  revalidatePath: vi.fn(),
  transaction: vi.fn(),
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
    sponsor: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        clerkUserId: where.id === "sp_other" ? "u2" : "u1",
        contactEmail: where.id === "sp_other" ? "lead@other.org" : "lead@echo.org",
        contacts: [],
      }),
    },
    eventSponsor: {
      findFirst: mocks.eventSponsorFindFirst,
      findUnique: mocks.eventSponsorFindUnique,
      findMany: mocks.eventSponsorFindMany,
      findFirstOrThrow: mocks.eventSponsorFindFirstOrThrow,
      update: mocks.eventSponsorUpdate,
    },
    sponsorCompTicket: { findMany: mocks.sponsorCompTicketFindMany },
    registration: {
      count: mocks.registrationCount,
      findMany: mocks.registrationFindMany,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock("@/lib/auth", () => ({
  requireAuthOrDemoEventSponsor: mocks.requireAuthOrDemoEventSponsor,
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("@/lib/community-partners", () => ({
  listCommunityPartners: mocks.listCommunityPartners,
}));

vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: mocks.requireEventPermission,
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
  computeCompAllotmentUsage: vi.fn(() => ({
    claimed: 0,
    open: 0,
    remaining: 0,
    used: 0,
    summaryLabel: "",
  })),
  resolveCompAllotment: vi.fn(() => 0),
}));
vi.mock("@/lib/services/sponsorship-read", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/services/sponsorship-read")
  >();
  return {
    ...actual,
    getCompTicketUsageByEvent: mocks.getCompTicketUsageByEvent,
    activeBoothFor: vi.fn(() => null),
    listBoothsForSponsor: vi.fn(async () => []),
  };
});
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
vi.mock("../../src/app/(admin)/organizer/events/[slug]/community-partners/community-partners-manager", () => ({
  default: (props: unknown) => createElement("div", { ...props as object }),
}));

import {
  MASKED_DISCOUNT_CODE,
  PARTNER_DISCOUNT_CODE_KEY,
  discountCodeParamError,
  formatPartnerDiscount,
  mergePartnerDiscountCodeId,
  normalizeDiscountCodeParam,
  partnerCodePublishWarnings,
  partnerRegisterCta,
  readPartnerDiscountCodeId,
  type PartnerDiscountCodeView,
  shapePartnerDiscountCode,
  suggestPartnerDiscountCode,
} from "@/lib/partner-discount-code";
import { uniquePartnerPaths } from "@/lib/sponsor-public-path";
import {
  loadPartnerDiscountCodeView,
  setPartnerDiscountCode,
} from "@/lib/partner-discount-code-server";
import { setCompTicketAllotmentOverride } from "@/lib/event-sponsor-custom-benefits";
import { setPartnerDiscountCodeAction } from "../../src/app/(admin)/organizer/events/[slug]/community-partners/actions";
import CommunityPartnersPage from "../../src/app/(admin)/organizer/events/[slug]/community-partners/page";
import SponsorshipDetailPage from "../../src/app/(public)/sponsor/[eventSponsorId]/page";
import PartnerDiscountCodePanel from "../../src/app/(public)/sponsor/[eventSponsorId]/partner-discount-code-panel";

const NOW = new Date("2027-01-10T15:00:00Z");
const COMMUNITY_TIER = { name: "Community Partner", price: 0, kind: "LEVEL" };

const code25 = {
  code: "ECHO25",
  discountPercent: 25,
  discountAmount: null,
  maxUses: null,
  uses: 3,
  expiresAt: new Date("2027-04-17T03:59:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.txEventSponsorFindUnique.mockResolvedValue({
    id: "es_1",
    eventId: "event_1",
    customBenefits: null,
    tier: { ticketsIncluded: 0 },
    event: { slug: "ata-2027" },
    compTickets: [],
  });
  mocks.requireEventPermission.mockResolvedValue({ user: { id: "admin_1" } });
  mocks.eventFindUnique.mockImplementation(async (args: { where: { slug?: string; id?: string } }) =>
    args.where.slug
      ? { id: "event_1", slug: "ata-2027" }
      : { timezone: "America/New_York", ticketSaleOpen: false }
  );
  mocks.registrationCount.mockResolvedValue(0);
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: "admin", readOnly: false });
  mocks.listCommunityPartners.mockResolvedValue([]);
  mocks.eventSponsorFindMany.mockResolvedValue([]);
  mocks.getCompTicketUsageByEvent.mockResolvedValue(new Map());
  mocks.sponsorCompTicketFindMany.mockResolvedValue([]);
  mocks.registrationFindMany.mockResolvedValue([]);
  mocks.eventSponsorUpdate.mockResolvedValue({});
  // Interactive transaction: run the callback against the same mocked client.
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      eventSponsor: {
        findFirst: mocks.eventSponsorFindFirst,
        findUnique: mocks.txEventSponsorFindUnique,
        update: mocks.eventSponsorUpdate,
      },
      discountCode: { findFirst: mocks.discountCodeFindFirst },
      sponsorCompTicket: { findMany: mocks.sponsorCompTicketFindMany },
    })
  );
});

describe("customBenefits link helpers", () => {
  it("reads the linked id and ignores malformed values", () => {
    expect(readPartnerDiscountCodeId({ partnerDiscountCodeId: "dc_1" })).toBe("dc_1");
    expect(readPartnerDiscountCodeId({ partnerDiscountCodeId: 42 })).toBeNull();
    expect(readPartnerDiscountCodeId(["dc_1"])).toBeNull();
    expect(readPartnerDiscountCodeId(null)).toBeNull();
  });

  it("sets and clears the link while preserving other customBenefits keys", () => {
    const linked = mergePartnerDiscountCodeId({ compTicketAllotment: 5 }, "dc_1");
    expect(linked).toEqual({ compTicketAllotment: 5, partnerDiscountCodeId: "dc_1" });
    expect(mergePartnerDiscountCodeId(linked, null)).toEqual({ compTicketAllotment: 5 });
    expect(mergePartnerDiscountCodeId({ partnerDiscountCodeId: "dc_1" }, null)).toBeNull();
  });
});

describe("shapePartnerDiscountCode", () => {
  const opts = { ticketSalesOpen: false, now: NOW, timeZone: "America/New_York" };

  it("shows code, discount, validity window and redemptions before ticket sales open", () => {
    const view = shapePartnerDiscountCode(code25, opts);
    expect(view).toEqual({
      code: "ECHO25",
      isMasked: false,
      discountLabel: "25% off",
      validFromLabel: "When ticket sales open",
      validUntilLabel: "Apr 16, 2027",
      isActive: false,
      isExpired: false,
      isExhausted: false,
      isBeforeSales: true,
      uses: 3,
      maxUses: null,
      redemptionLabel: "3 redeemed",
    });
  });

  it("falls back to 'When ticket sales open' and 'No expiry'", () => {
    const view = shapePartnerDiscountCode({ ...code25, expiresAt: null }, opts)!;
    expect(view.validFromLabel).toBe("When ticket sales open");
    expect(view.validUntilLabel).toBe("No expiry");
    expect(view.isBeforeSales).toBe(true);
  });

  it("an open sale with no dated start reads 'Now' and is active", () => {
    const view = shapePartnerDiscountCode(code25, { ...opts, ticketSalesOpen: true })!;
    expect(view.validFromLabel).toBe("Now");
    expect(view.isBeforeSales).toBe(false);
    expect(view.isActive).toBe(true);
  });

  it("is active when the event sale switch is open even if a ticket start is later", () => {
    const view = shapePartnerDiscountCode(code25, {
      ...opts,
      ticketSalesOpen: true,
    })!;
    expect(view.validFromLabel).toBe("Now");
    expect(view.isBeforeSales).toBe(false);
    expect(view.isActive).toBe(true);
  });

  it("offers the partner page link only for an active, unmasked code", () => {
    const active = shapePartnerDiscountCode(code25, { ...opts, ticketSalesOpen: true })!;
    const path = "/events/ata-2027/partners/echo";
    const html = renderToStaticMarkup(
      createElement(PartnerDiscountCodePanel, { discount: active, partnerPagePath: path })
    );
    expect(html).toContain(path);
    expect(html).toContain("Copy partner page link");

    const beforeSales = shapePartnerDiscountCode(code25, opts)!;
    expect(
      renderToStaticMarkup(
        createElement(PartnerDiscountCodePanel, { discount: beforeSales, partnerPagePath: path })
      )
    ).not.toContain(path);

    const masked = shapePartnerDiscountCode(
      { ...code25, code: MASKED_DISCOUNT_CODE },
      { ...opts, ticketSalesOpen: true }
    )!;
    expect(
      renderToStaticMarkup(
        createElement(PartnerDiscountCodePanel, { discount: masked, partnerPagePath: path })
      )
    ).not.toContain(path);
  });

  it("shares a registration link, not a partner page claim, when the page does not apply the code", () => {
    const active = shapePartnerDiscountCode(code25, { ...opts, ticketSalesOpen: true })!;
    const link = "/events/ata-2027/register?code=ECHO25";
    const html = renderToStaticMarkup(
      createElement(PartnerDiscountCodePanel, { discount: active, registerLinkPath: link })
    );
    expect(html).toContain(link);
    expect(html).toContain("Copy registration link");
    expect(html).not.toContain("partner page gets the discount");
  });

  it("describes a closed event sale switch without claiming ticket-type enforcement", () => {
    const view = shapePartnerDiscountCode(code25, opts)!;
    const html = renderToStaticMarkup(createElement(PartnerDiscountCodePanel, { discount: view }));
    expect(html).toContain("Available when ticket sales open");
    expect(html).not.toContain("Ready before tickets go on sale");
  });

  it("flags expired and fully redeemed codes but still shows them", () => {
    const expired = shapePartnerDiscountCode(
      { ...code25, expiresAt: new Date("2027-01-01T00:00:00Z") },
      { ...opts, ticketSalesOpen: true }
    )!;
    expect(expired.isExpired).toBe(true);
    expect(expired.isActive).toBe(false);

    const exhausted = shapePartnerDiscountCode(
      { ...code25, maxUses: 3, uses: 3 },
      { ...opts, ticketSalesOpen: true }
    )!;
    expect(exhausted.isExhausted).toBe(true);
    expect(exhausted.isActive).toBe(false);
    expect(exhausted.redemptionLabel).toBe("3 of 3 redeemed");
  });

  it("formats amount discounts in cents, percent wins when both are set", () => {
    expect(formatPartnerDiscount({ discountPercent: null, discountAmount: 5000 })).toBe("$50.00 off");
    expect(formatPartnerDiscount({ discountPercent: 25, discountAmount: 5000 })).toBe("25% off");
  });

  it("returns null for a code with no discount at all", () => {
    expect(
      shapePartnerDiscountCode({ ...code25, discountPercent: null, discountAmount: null }, opts)
    ).toBeNull();
  });
});

describe("loadPartnerDiscountCodeView (event-scoped)", () => {
  it("returns null without querying when nothing is linked", async () => {
    const view = await loadPartnerDiscountCodeView({ eventId: "event_1", customBenefits: null });
    expect(view).toBeNull();
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it("looks the code up by id AND the sponsor's own event", async () => {
    mocks.discountCodeFindFirst.mockResolvedValue(code25);
    const view = await loadPartnerDiscountCodeView(
      { eventId: "event_1", customBenefits: { partnerDiscountCodeId: "dc_1" } },
      { now: NOW }
    );
    expect(mocks.discountCodeFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "dc_1", eventId: "event_1" } })
    );
    expect(view?.code).toBe("ECHO25");
    expect(view?.isBeforeSales).toBe(true);
  });

  it("counts occupying registrations and becomes exhausted at the checkout cap", async () => {
    mocks.discountCodeFindFirst.mockResolvedValue({ ...code25, maxUses: 2, uses: 0 });
    mocks.registrationCount.mockResolvedValue(2);

    const view = await loadPartnerDiscountCodeView(
      { eventId: "event_1", customBenefits: { partnerDiscountCodeId: "dc_1" } },
      { now: NOW }
    );

    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: expect.objectContaining({ discountCodeId: "dc_1" }),
    });
    expect(view?.redemptionLabel).toBe("2 of 2 redeemed");
    expect(view?.isExhausted).toBe(true);
  });

  it("renders nothing for a stale link (code deleted or in another event)", async () => {
    mocks.discountCodeFindFirst.mockResolvedValue(null);
    const view = await loadPartnerDiscountCodeView({
      eventId: "event_1",
      customBenefits: { partnerDiscountCodeId: "dc_other_event" },
    });
    expect(view).toBeNull();
  });
});

describe("setPartnerDiscountCode (organizer link)", () => {
  it("links a code of the same event to a community partner, preserving other keys", async () => {
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({ id: "es_1", customBenefits: { compTicketAllotment: 4 }, tier: COMMUNITY_TIER })
      .mockResolvedValueOnce(null);
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });

    await setPartnerDiscountCode("event_1", "es_1", "dc_1");

    expect(mocks.eventSponsorFindFirst.mock.calls[0][0].where).toEqual({ id: "es_1", eventId: "event_1" });
    expect(mocks.discountCodeFindFirst.mock.calls[0][0].where).toEqual({
      id: "dc_1",
      eventId: "event_1",
      isScholarship: false,
    });
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith({
      where: { id: "es_1" },
      data: { customBenefits: { compTicketAllotment: 4, [PARTNER_DISCOUNT_CODE_KEY]: "dc_1" } },
    });
  });

  it("rejects a sponsor that is not on the Community Partner tier", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValueOnce({
      id: "es_gold",
      customBenefits: null,
      tier: { name: "Gold", price: 1000000, kind: "LEVEL" },
    });
    await expect(setPartnerDiscountCode("event_1", "es_gold", "dc_1")).rejects.toThrow(
      "Community partner not found for this event."
    );
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("rejects a code from another event", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValueOnce({ id: "es_1", customBenefits: null, tier: COMMUNITY_TIER });
    mocks.discountCodeFindFirst.mockResolvedValue(null);
    await expect(setPartnerDiscountCode("event_1", "es_1", "dc_elsewhere")).rejects.toThrow(
      "Discount code not found for this event."
    );
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("rejects a code already linked to a different partner", async () => {
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({ id: "es_1", customBenefits: null, tier: COMMUNITY_TIER })
      .mockResolvedValueOnce({ id: "es_2" });
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });
    await expect(setPartnerDiscountCode("event_1", "es_1", "dc_1")).rejects.toThrow(
      "That discount code is already linked to another partner."
    );
    expect(mocks.eventSponsorFindFirst.mock.calls[1][0].where).toEqual({
      eventId: "event_1",
      id: { not: "es_1" },
      customBenefits: { path: [PARTNER_DISCOUNT_CODE_KEY], equals: "dc_1" },
    });
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("runs the check and the write in one Serializable transaction", async () => {
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({ id: "es_1", customBenefits: null, tier: COMMUNITY_TIER })
      .mockResolvedValueOnce(null);
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });
    await setPartnerDiscountCode("event_1", "es_1", "dc_1");
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  const conflict = () =>
    new Prisma.PrismaClientKnownRequestError("write conflict", {
      code: "P2034",
      clientVersion: "test",
    });

  it("retries a concurrent-link conflict and then reports the winner's link", async () => {
    // Attempt 1 loses the race; attempt 2 re-reads and sees es_2 holds the code.
    mocks.transaction.mockRejectedValueOnce(conflict());
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({ id: "es_1", customBenefits: null, tier: COMMUNITY_TIER })
      .mockResolvedValueOnce({ id: "es_2" });
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });

    await expect(setPartnerDiscountCode("event_1", "es_1", "dc_1")).rejects.toThrow(
      "That discount code is already linked to another partner."
    );
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("reports a conflict that survives every retry as a validation error", async () => {
    mocks.transaction.mockRejectedValue(conflict());
    await expect(setPartnerDiscountCode("event_1", "es_1", "dc_1")).rejects.toThrow(
      "Partner discount codes changed at the same time. Reload and try again."
    );
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
  });

  it("clearing the only key writes DbNull", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValueOnce({
      id: "es_1",
      customBenefits: { partnerDiscountCodeId: "dc_1" },
      tier: COMMUNITY_TIER,
    });
    await setPartnerDiscountCode("event_1", "es_1", null);
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith({
      where: { id: "es_1" },
      data: { customBenefits: Prisma.DbNull },
    });
  });
});

describe("shared customBenefits writer", () => {
  it("rejects foreign and missing sponsors identically before reading usage", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(null);

    const responseFor = async (eventSponsorId: string) => {
      try {
        await setCompTicketAllotmentOverride("event_1", eventSponsorId, 1);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : "Something went wrong",
        };
      }
    };

    const foreign = await responseFor("es_foreign");
    const missing = await responseFor("es_missing");

    expect(foreign).toEqual({
      success: false,
      error: "Sponsorship not found for this event.",
    });
    expect(missing).toEqual(foreign);
    expect(mocks.txEventSponsorFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a Community Partner tier sponsor without partner notes when the allotment is below issued passes", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: "es_1",
      customBenefits: null,
      notes: null,
      tier: COMMUNITY_TIER,
    });
    mocks.txEventSponsorFindUnique.mockResolvedValue({
      id: "es_1",
      eventId: "event_1",
      notes: null,
      customBenefits: null,
      tier: { ticketsIncluded: 4 },
      event: { slug: "ata-2027" },
    });
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "seat-1", status: "CLAIMED" },
      { id: "seat-2", status: "SENT" },
    ]);

    await expect(
      setCompTicketAllotmentOverride("event_1", "es_1", 0),
    ).rejects.toThrow("Cannot set allotment to 0: 2 pass(es) already allocated.");
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("rejects a non-partner allotment below passes already issued", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: "es_1",
      customBenefits: null,
      tier: { name: "Gold", price: 5000, kind: "LEVEL" },
    });
    mocks.txEventSponsorFindUnique.mockResolvedValue({
      id: "es_1",
      eventId: "event_1",
      notes: null,
      customBenefits: null,
      tier: { ticketsIncluded: 4 },
      event: { slug: "ata-2027" },
    });
    mocks.sponsorCompTicketFindMany.mockResolvedValue([
      { id: "seat-1", status: "CLAIMED" },
      { id: "seat-2", status: "SENT" },
    ]);

    await expect(
      setCompTicketAllotmentOverride("event_1", "es_1", 1),
    ).rejects.toThrow("Cannot set allotment to 1: 2 pass(es) already allocated.");
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("reads usage on the transaction client when the root pool is occupied", async () => {
    let transactionOpen = false;
    mocks.transaction.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
      transactionOpen = true;
      try {
        return await fn({
          eventSponsor: {
            findFirst: mocks.eventSponsorFindFirst,
            findUnique: mocks.txEventSponsorFindUnique,
            update: mocks.eventSponsorUpdate,
          },
          sponsorCompTicket: {
            findMany: async () => [
              { status: "CLAIMED" },
              { status: "SENT" },
            ],
          },
        });
      } finally {
        transactionOpen = false;
      }
    });
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: "es_1",
      customBenefits: null,
      notes: "[cos:communityPartner affiliateOrgId=org_1 eventSponsorId=es_1]",
      tier: COMMUNITY_TIER,
    });
    mocks.txEventSponsorFindUnique.mockResolvedValue({
      id: "es_1",
      eventId: "event_1",
      customBenefits: null,
      tier: { ticketsIncluded: 4 },
      event: { slug: "ata-2027" },
      compTickets: [{ status: "CLAIMED" }, { status: "SENT" }],
    });
    mocks.eventSponsorFindUnique.mockImplementation(async () => {
      if (transactionOpen) {
        throw new Error("root client queried while transaction holds the only connection");
      }
      return null;
    });
    mocks.eventSponsorFindFirstOrThrow.mockResolvedValue({ id: "es_1" });

    await expect(
      setCompTicketAllotmentOverride("event_1", "es_1", 0),
    ).resolves.toEqual({ id: "es_1" });
    expect(mocks.txEventSponsorFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventSponsorFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith({
      where: { id: "es_1" },
      data: { customBenefits: { compTicketAllotment: 0 } },
    });
  });

  async function runWriters(order: "allotment-first" | "discount-first") {
    let customBenefits: Record<string, unknown> | null = null;
    mocks.eventSponsorFindFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      if ("customBenefits" in args.where) return null;
      return { id: "es_1", customBenefits, tier: COMMUNITY_TIER };
    });
    mocks.eventSponsorUpdate.mockImplementation(async (args: { data: { customBenefits: unknown } }) => {
      customBenefits = args.data.customBenefits as Record<string, unknown> | null;
      return { id: "es_1" };
    });
    mocks.eventSponsorFindFirstOrThrow.mockImplementation(async () => ({ id: "es_1", customBenefits }));
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });

    const setAllotment = () => setCompTicketAllotmentOverride("event_1", "es_1", 4);
    const setDiscount = () => setPartnerDiscountCode("event_1", "es_1", "dc_1");
    if (order === "allotment-first") {
      await setAllotment();
      await setDiscount();
    } else {
      await setDiscount();
      await setAllotment();
    }
    return customBenefits;
  }

  it.each(["allotment-first", "discount-first"] as const)(
    "preserves both keys when writers run %s",
    async (order) => {
      await expect(runWriters(order)).resolves.toEqual({
        compTicketAllotment: 4,
        partnerDiscountCodeId: "dc_1",
      });
    }
  );
});

describe("organizer community partners demo surface", () => {
  it("does not query or render real code strings for demo viewers", async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: "demo", readOnly: true });
    mocks.listCommunityPartners.mockResolvedValue([
      { id: "org_1", eventSponsorId: "es_1", discountCodeId: "dc_secret" },
    ]);
    mocks.discountCodeFindMany.mockResolvedValue([
      { id: "dc_secret", code: "SECRET25", discountPercent: 25, discountAmount: null },
    ]);

    const element = await CommunityPartnersPage({ params: Promise.resolve({ slug: "ata-2027" }) });
    const props = (element as { props: { discountCodes: Array<{ code: string }> } }).props;
    expect(mocks.discountCodeFindMany).not.toHaveBeenCalled();
    expect(props.discountCodes).toEqual([
      expect.objectContaining({ id: "dc_secret", code: MASKED_DISCOUNT_CODE }),
    ]);
    expect(JSON.stringify(props)).not.toContain("SECRET25");
  });

  it("gives demo viewers no per-partner code views, even with a linked listing", async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: "demo", readOnly: true });
    mocks.listCommunityPartners.mockResolvedValue([
      { id: "org_1", eventSponsorId: "es_1", name: "Echo", discountCodeId: "dc_secret" },
    ]);
    mocks.eventSponsorFindMany.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      "customBenefits" in args.select
        ? [{ id: "es_1", customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: "dc_secret" } }]
        : [{ id: "es_1", sponsor: { companyName: "Echo" } }]
    );

    const element = await CommunityPartnersPage({ params: Promise.resolve({ slug: "ata-2027" }) });
    const props = (element as { props: { codes: Record<string, unknown>; pagePaths: Record<string, string> } }).props;
    expect(props.codes).toEqual({});
    expect(props.pagePaths).toEqual({ es_1: "/events/ata-2027/partners/echo" });
    expect(mocks.discountCodeFindMany).not.toHaveBeenCalled();
    const selects = mocks.eventSponsorFindMany.mock.calls.map(
      (call) => (call[0] as { select: Record<string, unknown> }).select
    );
    expect(selects.some((select) => "customBenefits" in select)).toBe(false);
  });

  it("shows demo viewers pass counts at the level default only, with no override or live usage", async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: "demo", readOnly: true });
    mocks.listCommunityPartners.mockResolvedValue([
      { id: "org_1", eventSponsorId: "es_1", name: "Echo", discountCodeId: null },
    ]);
    mocks.getCompTicketUsageByEvent.mockResolvedValue(
      new Map([
        ["es_1", { allotment: 7, claimed: 5, used: 3, remaining: 2, tierTicketsIncluded: 2, overrideAllotment: 7 }],
      ])
    );

    const element = await CommunityPartnersPage({ params: Promise.resolve({ slug: "ata-2027" }) });
    const props = (element as { props: { passes: Record<string, unknown>; publishCode: Record<string, boolean> } }).props;
    expect(props.passes.es_1).toEqual({
      allotment: 2,
      claimed: 0,
      used: 0,
      remaining: 2,
      tierTicketsIncluded: 2,
      overrideAllotment: null,
    });
    expect(props.publishCode).toEqual({});
  });

  it("gives an organizer live pass usage, the override, and the publish setting with warnings", async () => {
    mocks.listCommunityPartners.mockResolvedValue([
      { id: "org_1", eventSponsorId: "es_1", name: "Echo", discountCodeId: "dc_echo" },
    ]);
    mocks.eventSponsorFindMany.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      "customBenefits" in args.select
        ? [{ id: "es_1", customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: "dc_echo", publishedPartnerDiscountCodeId: "dc_echo" }, publishCodeOnPartnerPage: true }]
        : [{ id: "es_1", sponsor: { companyName: "Echo" } }]
    );
    mocks.discountCodeFindMany.mockImplementation(async (args: { where: { id?: unknown } }) =>
      args.where.id
        ? [{ id: "dc_echo", ...code25, discountPercent: 60, maxUses: 10, _count: { registrations: 3 } }]
        : []
    );
    const usage = { allotment: 7, claimed: 5, used: 3, remaining: 2, tierTicketsIncluded: 2, overrideAllotment: 7 };
    mocks.getCompTicketUsageByEvent.mockResolvedValue(new Map([["es_1", usage]]));

    const element = await CommunityPartnersPage({ params: Promise.resolve({ slug: "ata-2027" }) });
    const props = (element as {
      props: {
        passes: Record<string, unknown>;
        publishCode: Record<string, boolean>;
        publishWarnings: Record<string, string[]>;
      };
    }).props;
    expect(props.passes.es_1).toEqual(usage);
    expect(props.publishCode).toEqual({ es_1: true });
    expect(props.publishWarnings.es_1).toHaveLength(3);
  });

  it("gives an organizer each partner's code view with usage", async () => {
    mocks.listCommunityPartners.mockResolvedValue([
      { id: "org_1", eventSponsorId: "es_1", name: "Echo", discountCodeId: "dc_echo" },
    ]);
    mocks.eventSponsorFindMany.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      "customBenefits" in args.select
        ? [{ id: "es_1", customBenefits: { [PARTNER_DISCOUNT_CODE_KEY]: "dc_echo" } }]
        : [{ id: "es_1", sponsor: { companyName: "Echo" } }]
    );
    mocks.discountCodeFindMany.mockImplementation(async (args: { where: { id?: unknown } }) =>
      args.where.id
        ? [{ id: "dc_echo", ...code25, _count: { registrations: 3 } }]
        : [{ id: "dc_echo", code: "ECHO25", discountPercent: 25, discountAmount: null }]
    );

    const element = await CommunityPartnersPage({ params: Promise.resolve({ slug: "ata-2027" }) });
    const props = (element as { props: { codes: Record<string, { code: string; redemptionLabel: string }> } }).props;
    expect(props.codes.es_1).toMatchObject({ code: "ECHO25", redemptionLabel: "3 redeemed" });
  });
});

describe("setPartnerDiscountCodeAction (organizer server action)", () => {
  it("requires event management permission and scopes to the slug's event", async () => {
    mocks.eventSponsorFindFirst
      .mockResolvedValueOnce({ id: "es_1", customBenefits: null, tier: COMMUNITY_TIER })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ sponsor: { companyName: "Echo" } });
    mocks.discountCodeFindFirst.mockResolvedValue({ id: "dc_1" });

    const result = await setPartnerDiscountCodeAction("ata-2027", "es_1", "dc_1");

    expect(result).toEqual({ success: true, id: "es_1" });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "ata-2027",
    });
    expect(mocks.eventSponsorFindFirst.mock.calls[0][0].where).toEqual({ id: "es_1", eventId: "event_1" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/sponsor/es_1");
  });

  it("does nothing when the caller lacks event management permission", async () => {
    mocks.requireEventPermission.mockRejectedValue(new Error("Unauthorized"));
    const result = await setPartnerDiscountCodeAction("ata-2027", "es_1", "dc_1");
    expect(result.success).toBe(false);
    expect(result.error).toBe("Failed to update the partner discount code");
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it("surfaces validation errors without writing", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValueOnce(null);
    const result = await setPartnerDiscountCodeAction("ata-2027", "es_x", "dc_1");
    expect(result).toEqual({
      success: false,
      error: "Community partner not found for this event.",
    });
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });
});

describe("partner portal page authz boundary (requireAuthOrDemoEventSponsor)", () => {
  function eventSponsorRow(id: string, sponsorId: string, codeId: string | null, publish = true) {
    return {
      id,
      eventId: "event_1",
      sponsorId,
      customBenefits: codeId
        ? {
            partnerDiscountCodeId: codeId,
            ...(publish ? { publishedPartnerDiscountCodeId: codeId } : {}),
          }
        : null,
      publishCodeOnPartnerPage: publish,
      pipelineStage: "COMMITTED",
      paid: false,
      logoUrl: null,
      event: {
        id: "event_1",
        name: "All Things AI 2027",
        slug: "ata-2027",
        status: "PUBLISHED",
        startDate: new Date("2027-04-15T12:00:00Z"),
        endDate: new Date("2027-04-16T22:00:00Z"),
        externalTicketUrl: null,
        timezone: "America/New_York",
        demoMode: false,
        sponsorAddOns: [],
      },
      sponsor: { companyName: "echo", logoUrl: null },
      tier: { ...COMMUNITY_TIER, ticketsIncluded: 0, benefitItems: [] },
      compTickets: [],
      benefitStatuses: [],
      addOns: [],
      booths: [],
      virtualBooth: null,
    };
  }

  async function render(eventSponsorId: string) {
    const element = (await SponsorshipDetailPage({
      params: Promise.resolve({ eventSponsorId }),
      searchParams: Promise.resolve({}),
    })) as { props: { children: Array<{ props: Record<string, unknown> }> } };
    return element.props.children[0].props;
  }

  it("shows the owning partner exactly their own linked code", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u1" });
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", email: "lead@echo.org", role: "sponsor" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_echo", sponsorId: "sp_echo", eventId: "event_1" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", "dc_echo"));
    mocks.discountCodeFindFirst.mockResolvedValue(code25);

    const props = await render("es_echo");

    expect(mocks.requireAuthOrDemoEventSponsor).toHaveBeenCalledWith("es_echo", "/sponsor/es_echo");
    expect(mocks.discountCodeFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.discountCodeFindFirst.mock.calls[0][0].where).toEqual({ id: "dc_echo", eventId: "event_1" });
    expect((props.partnerDiscount as { code: string }).code).toBe("ECHO25");
    expect(props.partnerPagePath).toBe("/events/ata-2027/partners/es_echo");
    expect(props.registerLinkPath).toBeNull();
  });

  it("shares a registration link instead of the partner page when the page does not apply the code", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u1" });
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", email: "lead@echo.org", role: "sponsor" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_echo", sponsorId: "sp_echo", eventId: "event_1" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", "dc_echo", false));
    mocks.discountCodeFindFirst.mockResolvedValue(code25);

    const props = await render("es_echo");
    expect(props.partnerPagePath).toBeNull();
    expect(props.registerLinkPath).toBe("/events/ata-2027/register?code=ECHO25");
  });

  it("links the owning partner to their name-slug partner page when it is unique", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u1" });
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", email: "lead@echo.org", role: "sponsor" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_echo", sponsorId: "sp_echo", eventId: "event_1" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", "dc_echo"));
    mocks.discountCodeFindFirst.mockResolvedValue(code25);
    mocks.eventSponsorFindMany.mockResolvedValue([
      { id: "es_echo", sponsor: { companyName: "Echo" } },
      { id: "es_other", sponsor: { companyName: "Other" } },
    ]);

    const props = await render("es_echo");
    expect(mocks.eventSponsorFindMany.mock.calls[0][0].where).toEqual({ eventId: "event_1" });
    expect(props.partnerPagePath).toBe("/events/ata-2027/partners/echo");
    expect(props.boothPath).toBe("/events/ata-2027/sponsors/echo");
  });

  it("redirects a signed-in user from a different partner before any code is read", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u2" });
    mocks.getCurrentUser.mockResolvedValue({ id: "u2", email: "lead@other.org", role: "sponsor" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_other", sponsorId: "sp_other", eventId: "event_1" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", "dc_echo"));

    await expect(render("es_echo")).rejects.toThrow("REDIRECT:/sponsor");
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it("redirects an anonymous visitor to sign-in when the gate passes no user", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: null });
    mocks.getCurrentUser.mockResolvedValue(null);

    await expect(render("es_echo")).rejects.toThrow(/REDIRECT:.*sign-in/);
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it("lets an admin view any partner's page (organizer support)", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "admin" });
    mocks.getCurrentUser.mockResolvedValue({ id: "admin", email: "ops@ata.org", role: "admin" });
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", "dc_echo"));
    mocks.discountCodeFindFirst.mockResolvedValue(code25);

    const props = await render("es_echo");
    expect(mocks.sponsorAccessForUser).not.toHaveBeenCalled();
    expect((props.partnerDiscount as { code: string }).code).toBe("ECHO25");
  });

  it("shows no code panel when the partner has nothing linked", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "user", readOnly: false, userId: "u1" });
    mocks.getCurrentUser.mockResolvedValue({ id: "u1", email: "lead@echo.org", role: "sponsor" });
    mocks.sponsorAccessForUser.mockResolvedValue([{ id: "es_echo", sponsorId: "sp_echo", eventId: "event_1" }]);
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_echo", "sp_echo", null));

    const props = await render("es_echo");
    expect(props.partnerDiscount).toBeNull();
    expect(props.partnerPagePath).toBeNull();
    expect(props.registerLinkPath).toBeNull();
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it("demo preview masks the code and never passes the real string to the panel", async () => {
    mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({ mode: "demo", readOnly: true, userId: null });
    mocks.eventSponsorFindUnique.mockResolvedValue(eventSponsorRow("es_demo", "sp_demo", "dc_demo"));
    mocks.discountCodeFindFirst.mockResolvedValue({ ...code25, code: "DEMO25" });

    const props = await render("es_demo");
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.discountCodeFindFirst.mock.calls[0][0].where).toEqual({ id: "dc_demo", eventId: "event_1" });
    expect((props.partnerDiscount as { code: string }).code).toBe(MASKED_DISCOUNT_CODE);
    expect(JSON.stringify(props.partnerDiscount)).not.toContain("DEMO25");
    expect(props.partnerPagePath).toBeNull();
    expect(props.registerLinkPath).toBeNull();
    expect(props.boothPath).toBe("/events/ata-2027/sponsors/es_demo");
    expect(mocks.eventSponsorFindMany).not.toHaveBeenCalled();
  });
});

describe("partnerRegisterCta", () => {
  const view = (overrides: Partial<PartnerDiscountCodeView> = {}) =>
    ({
      ...shapePartnerDiscountCode(
        { ...code25, maxUses: null },
        { now: NOW, ticketSalesOpen: true, timeZone: "America/New_York" }
      ),
      ...overrides,
    }) as PartnerDiscountCodeView;
  const base = { eventSlug: "ata-2027", registrationOpen: true, publishCode: true };

  it("puts an active code in the link only when publishing is on", () => {
    expect(partnerRegisterCta({ ...base, code: view() })).toEqual({
      href: "/events/ata-2027/register?code=ECHO25",
      label: "Register with 25% off",
      carriesCode: true,
    });
    expect(partnerRegisterCta({ ...base, publishCode: false, code: view() })).toEqual({
      href: "/events/ata-2027/register",
      label: "Register",
      carriesCode: false,
    });
  });

  it("falls back to plain Register for inactive, masked, or missing codes", () => {
    for (const code of [view({ isActive: false }), view({ isMasked: true }), null]) {
      expect(partnerRegisterCta({ ...base, code })).toMatchObject({ carriesCode: false, label: "Register" });
    }
  });

  it("offers no button when registration is not open here", () => {
    expect(partnerRegisterCta({ ...base, registrationOpen: false, code: view() })).toBeNull();
  });
});

describe("partnerCodePublishWarnings", () => {
  it("always warns that the code becomes public", () => {
    const warnings = partnerCodePublishWarnings({ discountPercent: 25, maxUses: null });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Anyone who opens the partner page");
  });

  it("adds a line for capped codes and for high discounts", () => {
    const warnings = partnerCodePublishWarnings({ discountPercent: 50, maxUses: 1 });
    expect(warnings).toHaveLength(3);
    expect(warnings[1]).toContain("capped at 1 use.");
    expect(warnings[2]).toContain("50% off");
    expect(partnerCodePublishWarnings({ discountPercent: 49, maxUses: null })).toHaveLength(1);
  });
});

describe("suggestPartnerDiscountCode", () => {
  it("builds ORGNAME25 from partner names", () => {
    const cases: Array<[string, string]> = [
      ["CED", "CED25"],
      ["The Loading Dock", "LOADINGDOCK25"],
      ["Carolina Women+ in Tech", "CAROLINAWOMENINTECH25"],
      ["RIoT", "RIOT25"],
      ["  Café Société  ", "CAFESOCIETE25"],
    ];
    for (const [name, code] of cases) {
      expect(suggestPartnerDiscountCode(name)).toBe(code);
    }
  });

  it("uses the given percent and caps the name part at 40 characters", () => {
    expect(suggestPartnerDiscountCode("A".repeat(60), 30)).toBe(`${"A".repeat(40)}30`);
  });

  it("returns null when the name has no letters or digits", () => {
    expect(suggestPartnerDiscountCode("+++")).toBeNull();
    expect(suggestPartnerDiscountCode("   ")).toBeNull();
  });
});

describe("normalizeDiscountCodeParam (?code= on /register)", () => {
  it("trims and uppercases a plausible code", () => {
    expect(normalizeDiscountCodeParam(" ced25 ")).toBe("CED25");
    expect(normalizeDiscountCodeParam(["riot25", "other"])).toBe("RIOT25");
    expect(normalizeDiscountCodeParam("early-bird_2")).toBe("EARLY-BIRD_2");
  });

  it("ignores anything that is not a code shape", () => {
    expect(normalizeDiscountCodeParam(null)).toBeNull();
    expect(normalizeDiscountCodeParam(undefined)).toBeNull();
    expect(normalizeDiscountCodeParam("")).toBeNull();
    expect(normalizeDiscountCodeParam("<script>")).toBeNull();
    expect(normalizeDiscountCodeParam("CED 25")).toBeNull();
    expect(normalizeDiscountCodeParam("A".repeat(65))).toBeNull();
  });
});

describe("discountCodeParamError (malformed ?code= on /register)", () => {
  it("reports a code-shaped param that is not a valid code", () => {
    const message = "The discount code in your link didn't work. Type your code below and apply it.";
    expect(discountCodeParamError("CED 25")).toBe(message);
    expect(discountCodeParamError(["<script>"])).toBe(message);
    expect(discountCodeParamError("A".repeat(65))).toBe(message);
  });

  it("says nothing when there is no code or the code looks valid", () => {
    expect(discountCodeParamError(null)).toBeNull();
    expect(discountCodeParamError(undefined)).toBeNull();
    expect(discountCodeParamError("   ")).toBeNull();
    expect(discountCodeParamError("ced25")).toBeNull();
  });
});

describe("uniquePartnerPaths", () => {
  it("uses the name slug only when no other event sponsor shares it", () => {
    const paths = uniquePartnerPaths("ata-2027", [
      { id: "es_ced", companyName: "CED" },
      { id: "es_a1", companyName: "Acme Inc." },
      { id: "es_a2", companyName: "Acme-Inc" },
    ]);
    expect(paths.get("es_ced")).toBe("/events/ata-2027/partners/ced");
    // Two names that slugify alike fall back to their ids, so neither link
    // can open the other organization's page or code.
    expect(paths.get("es_a1")).toBe("/events/ata-2027/partners/es_a1");
    expect(paths.get("es_a2")).toBe("/events/ata-2027/partners/es_a2");
  });

  it("never uses a name slug that the page would resolve as another sponsor's id", () => {
    const victimId = "cmx9p4vgk0005g2jsb4bc3upc";
    const paths = uniquePartnerPaths("ata-2027", [
      { id: victimId, companyName: "Echo" },
      // A unique name whose slug is exactly the other sponsor's id.
      { id: "cattacker00000000000000001", companyName: victimId.toUpperCase() },
      // CUID-shaped but matching no id: the resolver would still try it as an id first.
      { id: "es_shape", companyName: "Cabcdefghijklmnopqrstuvwxyz" },
      { id: "es_plain", companyName: "Plain Org" },
    ]);
    expect(paths.get("cattacker00000000000000001")).toBe(
      "/events/ata-2027/partners/cattacker00000000000000001"
    );
    expect(paths.get("es_shape")).toBe("/events/ata-2027/partners/es_shape");
    expect(paths.get(victimId)).toBe("/events/ata-2027/partners/echo");
    expect(paths.get("es_plain")).toBe("/events/ata-2027/partners/plain-org");
    const segments = [...paths.values()].map((path) => path.split("/").pop());
    expect(segments.filter((segment) => segment === victimId)).toEqual([]);
  });
});
