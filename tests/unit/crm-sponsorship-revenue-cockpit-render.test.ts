/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SponsorshipRevenueCockpit from "../../src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-revenue-cockpit";
import type { SponsorshipRevenueCockpitDto } from "../../src/lib/crm/sponsorship-revenue-cockpit-read";

function cockpit(): SponsorshipRevenueCockpitDto {
  return {
    workspace: {
      event: {
        id: "event-1",
        slug: "summit",
        name: "Summit",
        mode: "admin",
        readOnly: false,
      },
      portfolio: {
        rows: [
          {
            id: "deal-1",
            kind: "EVENT_SPONSOR",
            companyName: "Northstar Cloud",
            primaryContact: {
              name: "Lena Ortiz",
              email: "lena@northstar.example",
            },
            tierName: "Gold",
            stage: "PROPOSAL",
            paid: false,
            amountCents: 25_000,
            expectedCloseAt: "2026-10-15T12:00:00.000Z",
            createdAt: "2026-08-20T12:00:00.000Z",
            href: "/organizer/events/summit/crm/pipeline/deals/deal-1",
            tags: { status: "available", value: [] },
            tasks: { status: "available", value: { openCount: 1 } },
            conversation: {
              status: "available",
              value: { openCaseCount: 1, latestCase: null, complete: true },
            },
          },
        ],
        hasMore: true,
        nextPortfolioCursor: "next-portfolio-cursor",
        cursor: null,
        pageSize: 50,
      },
      supportCandidates: {
        status: "available",
        value: {
          unlinked: [],
          hasMore: false,
          nextUnqualifiedCursor: null,
          cursor: null,
          unqualifiedPageSize: 25,
        },
      },
      supportCandidateScan: {
        status: "available",
        value: { truncated: false, nextCandidateCursor: null, scanned: 0 },
      },
      providerErrors: [],
      observedDbOperations: 9,
    },
    revenue: {
      status: "available",
      value: { actualCents: 30_000, planCents: 50_000, pctToPlan: 0.6 },
    },
    target: {
      status: "available",
      value: {
        targetCents: 20_000,
        gapCents: -10_000,
        pctToTarget: 1.5,
      },
    },
    providerErrors: [],
    observedDbOperations: 7,
  };
}

describe("CRM sponsorship revenue cockpit presentation", () => {
  it("renders existing sponsorship semantics, event-level target gap, stage rows, and bounded continuation", () => {
    const markup = renderToStaticMarkup(
      createElement(SponsorshipRevenueCockpit, { cockpit: cockpit() }),
    );

    expect(markup).toContain("Sponsorship revenue (actual)");
    expect(markup).toContain("$300");
    expect(markup).toContain("Paid LEVEL tiers plus paid add-ons");
    expect(markup).toContain("$500");
    expect(markup).toContain("Ahead by $100");
    expect(markup).toContain("150% to target");
    expect(markup).toContain("One event-level goal; never a per-deal quota");
    expect(markup).toContain("Northstar Cloud");
    expect(markup).toContain("PROPOSAL");
    expect(markup).toContain("$250");
    expect(markup).toContain("Payment not recorded");
    expect(markup).toContain("Expected close Oct 15, 2026");
    expect(markup).toContain("mode=revenue");
    expect(markup).toContain("portfolioCursor=next-portfolio-cursor");
    expect(markup).toContain("sm:flex-row");
    expect(markup).toContain("min-h-11");
    expect(markup).toContain("focus-visible:ring-2");
    expect(markup).not.toContain("Weighted probability");
    expect(markup).not.toContain("Deal target");
  });

  it("distinguishes provider failures, missing targets, and genuine zero targets from zero revenue", () => {
    const partial = cockpit();
    partial.revenue = { status: "unavailable" };
    partial.target = {
      status: "available",
      value: { targetCents: 0, gapCents: null, pctToTarget: null },
    };
    partial.providerErrors = [
      {
        provider: "revenue",
        code: "PROVIDER_UNAVAILABLE",
        message: "revenue data is temporarily unavailable",
      },
    ];
    const partialMarkup = renderToStaticMarkup(
      createElement(SponsorshipRevenueCockpit, { cockpit: partial }),
    );
    expect(partialMarkup).toContain(
      "Some revenue data is temporarily unavailable.",
    );
    expect(partialMarkup).toContain("Unavailable");
    expect(partialMarkup).toContain("$0");

    const missing = cockpit();
    missing.target = {
      status: "available",
      value: { targetCents: null, gapCents: null, pctToTarget: null },
    };
    const missingMarkup = renderToStaticMarkup(
      createElement(SponsorshipRevenueCockpit, { cockpit: missing }),
    );
    expect(missingMarkup).toContain("Not set");
  });

  it("keeps long deal identity inside the responsive stage row", () => {
    const long = cockpit();
    long.workspace.portfolio.rows[0].companyName = `Northstar-${"global-partnership".repeat(20)}`;

    const markup = renderToStaticMarkup(
      createElement(SponsorshipRevenueCockpit, { cockpit: long }),
    );

    expect(markup).toContain("break-words");
    expect(markup).toContain("sm:text-right");
    expect(markup).toContain("global-partnership");
  });
});
