/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SponsorshipPortfolio from "../../src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-portfolio";
import type { SponsorshipWorkspaceDto } from "../../src/lib/crm/sponsorship-workspace-read";

function workspace(): SponsorshipWorkspaceDto {
  return {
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
          companyName: `Northstar-${"continuation".repeat(20)}`,
          primaryContact: {
            name: "Lena Ortiz",
            email: `${"partnerships".repeat(12)}@northstar.example`,
          },
          tierName: "Gold",
          stage: "PROPOSAL",
          paid: false,
          amountCents: 25_000,
          expectedCloseAt: "2026-10-15T12:00:00.000Z",
          createdAt: "2026-08-20T12:00:00.000Z",
          href: "/organizer/events/summit/crm/pipeline/deals/deal-1",
          tags: { status: "unavailable" },
          tasks: { status: "unavailable" },
          conversation: { status: "unavailable" },
        },
      ],
      hasMore: true,
      nextPortfolioCursor: "next-portfolio",
      cursor: null,
      pageSize: 50,
    },
    supportCandidates: {
      status: "available",
      value: {
        unlinked: [
          {
            id: "case-1",
            number: 1201,
            priority: "HIGH",
            subject: `Ambiguous-${"sponsor-inquiry".repeat(20)}`,
            fromEmail: "partner@northstar.example",
            fromName: null,
            updatedAt: "2026-08-29T12:00:00.000Z",
            href: "/organizer/events/summit/support/cases/case-1",
            resolution: "ambiguous_current_event_deals",
          },
        ],
        hasMore: true,
        nextUnqualifiedCursor: "next-unlinked",
        cursor: null,
        unqualifiedPageSize: 25,
      },
    },
    supportCandidateScan: { status: "unavailable" },
    providerErrors: [
      {
        provider: "tags",
        code: "PROVIDER_UNAVAILABLE",
        message: "tags are temporarily unavailable",
      },
      {
        provider: "tasks",
        code: "PROVIDER_UNAVAILABLE",
        message: "tasks are temporarily unavailable",
      },
      {
        provider: "support",
        code: "PROVIDER_UNAVAILABLE",
        message: "support candidates are temporarily unavailable",
      },
    ],
    observedDbOperations: 9,
  };
}

describe("CRM sponsorship portfolio presentation (#1697)", () => {
  it("retains deal context through partial providers, ambiguous cases, and long content", () => {
    const markup = renderToStaticMarkup(
      createElement(SponsorshipPortfolio, { workspace: workspace() }),
    );

    expect(markup).toContain("Some workspace data is temporarily unavailable");
    expect(markup).toContain("Sponsor inquiries needing a link");
    expect(markup).toContain("ambiguous current event deals");
    expect(markup).toContain("Tasks unavailable");
    expect(markup).toContain("Sponsor cases unavailable");
    expect(markup).toContain("Tags unavailable");
    expect(markup).toContain("break-words");
    expect(markup).toContain("overflow-wrap:anywhere");
    expect(markup).toContain("unqualifiedCursor=next-unlinked");
    expect(markup).toContain("portfolioCursor=next-portfolio");
  });

  it("renders the explicit empty portfolio state without inventing a deal", () => {
    const empty = workspace();
    empty.portfolio.rows = [];
    empty.portfolio.hasMore = false;
    empty.portfolio.nextPortfolioCursor = null;
    empty.supportCandidates = {
      status: "available",
      value: {
        unlinked: [],
        hasMore: false,
        nextUnqualifiedCursor: null,
        cursor: null,
        unqualifiedPageSize: 25,
      },
    };

    const markup = renderToStaticMarkup(
      createElement(SponsorshipPortfolio, { workspace: empty }),
    );
    expect(markup).toContain("No event sponsorship deals yet.");
    expect(markup).not.toContain("Sponsor inquiries needing a link");
  });
});
