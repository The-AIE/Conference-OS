/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import SponsorshipDealDetail from "../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/sponsorship-deal-detail";
import type { SponsorDealDetailDto } from "../../src/lib/crm/sponsorship-deal-detail-read";

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../src/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions', () => ({ saveSponsorInvoiceAction: vi.fn() }));
function workspace(): SponsorDealDetailDto {
  return {
    event: {
      id: "event-1",
      slug: "summit",
      name: "Summit",
      mode: "admin",
      readOnly: false,
    },
    deal: {
      id: "deal-1",
      kind: "EVENT_SPONSOR",
      sponsorId: "sponsor-1",
      companyName: "Northstar Cloud",
      website: "https://northstar.example",
      tierName: "Gold",
      stage: "PROPOSAL",
      amountCents: 25_000,
      invoiceSentDate: null,
      invoiceReference: null,
      expectedCloseAt: "2026-10-15T12:00:00.000Z",
      notes: "Review the proposal.",
      createdAt: "2026-08-20T12:00:00.000Z",
    },
    dealContacts: {
      status: "available",
      value: {
        contacts: [
          {
            id: "crm-contact-1",
            name: "Omar Rahman",
            email: "omar@northstar.example",
            role: "DEAL_LINKED",
            scope: "deal",
            isPrimary: false,
            jobTitle: "Partnerships",
          },
        ],
        truncated: false,
      },
    },
    nextTask: {
      status: "available",
      value: {
        id: "task-1",
        title: "Review proposal",
        dueAt: "2026-09-04T12:00:00.000Z",
        createdAt: "2026-08-20T12:00:00.000Z",
      },
    },
    fulfillment: {
      status: "available",
      value: {
        items: [
          {
            id: "deliverable-1",
            name: "Logo pack",
            description: null,
            kind: "ASSET",
            status: "PENDING",
            dueAt: "2026-09-10T12:00:00.000Z",
            supportCaseHref:
              "/organizer/events/summit/support/cases/case-chaser",
          },
        ],
        truncated: false,
      },
    },
    linkedCases: {
      status: "available",
      value: {
        cases: [
          {
            id: "case-1",
            number: 1038,
            priority: "HIGH",
            subject: "Proposal next steps",
            fromEmail: "lena@northstar.example",
            fromName: "Lena Ortiz",
            updatedAt: "2026-08-29T12:00:00.000Z",
            href: "/organizer/events/summit/support/cases/case-1",
          },
        ],
        hasMore: true,
        nextCaseCursor: "next-case-cursor",
        cursor: "current-case-cursor",
        casePageSize: 25,
      },
    },
    selectedConversation: {
      status: "available",
      value: {
        supportCase: {
          id: "case-1",
          number: 1038,
          priority: "HIGH",
          subject: "Proposal next steps",
          fromEmail: "lena@northstar.example",
          fromName: "Lena Ortiz",
          updatedAt: "2026-08-29T12:00:00.000Z",
          href: "/organizer/events/summit/support/cases/case-1",
        },
        messages: [
          {
            id: "message-1",
            direction: "INBOUND",
            fromEmail: "lena@northstar.example",
            toEmails: ["sponsors@example.test"],
            subject: "Proposal next steps",
            bodyText: "Can we confirm the next step?",
            createdAt: "2026-08-29T12:00:00.000Z",
          },
        ],
        hasMore: true,
        nextMessageCursor: "next-message-cursor",
        cursor: null,
        messagePageSize: 50,
      },
    },
    providerErrors: [],
    observedDbOperations: { dealContext: 4, conversation: 3, total: 7 },
  };
}

describe("CRM sponsorship deal detail presentation", () => {
  it("renders deal identity, canonical support deep links, and bounded continuation links", () => {
    const markup = renderToStaticMarkup(
      createElement(SponsorshipDealDetail, { workspace: workspace() }),
    );

    expect(markup).toContain("Northstar Cloud");
    expect(markup).toContain("Pipeline amount");
    expect(markup).toContain(
      'href="/organizer/events/summit/support/cases/case-1"',
    );
    expect(markup).toContain(
      'href="/organizer/events/summit/support/cases/case-chaser"',
    );
    expect(markup).toContain("selectedCaseId=case-1");
    expect(markup).toContain("caseCursor=next-case-cursor");
    expect(markup).toContain("messageCursor=next-message-cursor");
    expect(markup).toContain(
      "/organizer/events/summit/crm/pipeline/deals/deal-1?",
    );
    expect(markup).toContain("Can we confirm the next step?");
    expect(markup).toContain("sm:flex-row");
    expect(markup).toContain("focus-visible:ring-2");
  });

  it("renders only section-scoped unavailable and denied states while retaining the deal", () => {
    const partial = workspace();
    partial.dealContacts = { status: "unavailable" };
    partial.nextTask = { status: "unavailable" };
    partial.linkedCases = { status: "unavailable" };
    partial.selectedConversation = {
      status: "denied",
      reason: "NOT_IN_EXPOSED_CASE_PAGE",
    };
    partial.providerErrors = [
      {
        provider: "people",
        code: "PROVIDER_UNAVAILABLE",
        message: "people data is temporarily unavailable",
      },
      {
        provider: "support",
        code: "PROVIDER_UNAVAILABLE",
        message: "support data is temporarily unavailable",
      },
    ];

    const markup = renderToStaticMarkup(
      createElement(SponsorshipDealDetail, { workspace: partial }),
    );

    expect(markup).toContain("Northstar Cloud");
    expect(markup).toContain("Deal-linked people are unavailable.");
    expect(markup).toContain("CRM tasks are unavailable.");
    expect(markup).toContain("Linked sponsor cases are unavailable.");
    expect(markup).toContain(
      "That case is not available in this deal&#x27;s current case page.",
    );
    expect(markup).not.toContain("No linked sponsor cases on this page.");
  });

  it("wraps long notes, contacts, subjects, and message bodies on narrow screens", () => {
    const long = workspace();
    long.deal.companyName = `Northstar-${"global-partnership".repeat(20)}`;
    long.deal.website = `https://northstar.example/${"unbroken-path".repeat(20)}`;
    long.deal.notes = `Contract notes ${"continuation".repeat(80)}`;
    if (long.dealContacts.status === "available") {
      long.dealContacts.value.contacts[0].email = `${"partnerships".repeat(20)}@northstar.example`;
    }
    if (long.selectedConversation.status === "available") {
      long.selectedConversation.value.messages[0].subject = `Subject ${"follow-up".repeat(60)}`;
      long.selectedConversation.value.messages[0].bodyText = `Body ${"unbroken".repeat(100)}`;
    }

    const markup = renderToStaticMarkup(
      createElement(SponsorshipDealDetail, { workspace: long }),
    );

    expect(markup).toContain("break-words");
    expect(markup).toContain("break-all");
    expect(markup).toContain("overflow-wrap:anywhere");
    expect(markup).toContain("global-partnership");
  });
});

it('renders invoice tracking on the sponsor deal page', () => {
  const data = workspace();
  data.deal.invoiceSentDate = '2026-12-17'; data.deal.invoiceReference = 'Deal reference';
  const html = renderToStaticMarkup(createElement(SponsorshipDealDetail, { workspace: data }));
  expect(html).toContain('Invoice sent date'); expect(html).toContain('value="Deal reference"');
});
