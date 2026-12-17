/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions",
  () => ({ saveSponsorInvoiceAction: vi.fn() }),
);
import SponsorInvoiceEditor from "@/components/organizer/sponsor-invoice-editor";
import SponsorInvoiceIndicator from "@/components/organizer/sponsor-invoice-indicator";
it("pins invoice editor copy, saved values and accessible labels", () => {
  const html = renderToStaticMarkup(
    createElement(SponsorInvoiceEditor, {
      eventId: "event",
      slug: "summit",
      eventSponsorId: "deal",
      invoiceSentDate: "2026-12-17",
      invoiceReference: "REF 😀",
    }),
  );
  for (const copy of [
    "Invoice sent",
    "Invoice sent date",
    "Invoice reference (optional, up to 120 characters)",
    "Save invoice tracking",
    "Clear invoice tracking",
    "Records an invoice you sent outside ConferenceOS. Does not send an invoice or change payment status.",
  ])
    expect(html).toContain(copy);
  expect(html).toContain('value="2026-12-17"');
  expect(html).toContain('value="REF 😀"');
  expect(html).toContain('type="date"');
  expect(html).toContain('for="invoice-date-deal"');
});
it.each([false, true])("indicator follows paid=%s only", (paid) => {
  const html = renderToStaticMarkup(
    createElement(SponsorInvoiceIndicator, {
      paid,
      invoiceSentDate: "2026-12-17",
    }),
  );
  expect(html.includes("Invoiced")).toBe(!paid);
  expect(
    renderToStaticMarkup(
      createElement(SponsorInvoiceIndicator, { paid, invoiceSentDate: null }),
    ),
  ).toBe("");
});
it("read-only editor exposes no mutation controls", () => {
  const html = renderToStaticMarkup(
    createElement(SponsorInvoiceEditor, {
      eventId: "event",
      slug: "summit",
      eventSponsorId: "deal",
      invoiceSentDate: null,
      invoiceReference: null,
      readOnly: true,
    }),
  );
  expect(html).toContain("No invoice sent date recorded.");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<input");
});
