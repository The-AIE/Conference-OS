/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { applyReportFilters } from "@/lib/reports/request";
import { summarizeReportRows } from "@/lib/reports/summary";

describe("filtered report summaries", () => {
  it("summarizes the filtered rows instead of the original result", () => {
    const rows = [
      {
        __rowId: "1",
        status: "CONFIRMED",
        checkedIn: "Yes",
        __isVendor: "No",
      },
      {
        __rowId: "2",
        status: "PENDING",
        checkedIn: "No",
        __isVendor: "Yes",
      },
    ];
    const filtered = applyReportFilters(rows, { checkedIn: "Yes" });

    expect(summarizeReportRows("attendees", filtered)).toEqual([
      { label: "Matching registrations", value: 1 },
      { label: "Confirmed / checked in", value: 1 },
      { label: "Checked in", value: 1 },
      { label: "Vendors", value: 0 },
    ]);
  });

  it("labels ticket math as gross face value", () => {
    expect(
      summarizeReportRows("ticket-sales", [
        {
          __rowId: "ticket-1",
          sold: 2,
          __grossFaceValueCents: 50_000,
        },
      ])
    ).toEqual([
      { label: "Ticket types", value: 1 },
      { label: "Tickets sold", value: 2 },
      { label: "Gross face value", value: "$500" },
    ]);
  });

  it("summarizes paid and outstanding invoice value", () => {
    expect(
      summarizeReportRows("invoices", [
        { __rowId: "1", status: "OUTSTANDING", __amountCents: 50_000 },
        { __rowId: "2", status: "PAID", __amountCents: 25_000 },
      ])
    ).toEqual([
      { label: "Matching invoices", value: 2 },
      { label: "Paid", value: 1 },
      { label: "Outstanding", value: 1 },
      { label: "Total value", value: "$750" },
    ]);
  });

  it("summarizes attributed registrations and recorded revenue", () => {
    expect(
      summarizeReportRows("marketing-attribution", [
        {
          __rowId: "newsletter",
          registrations: 40,
          __revenueCents: 199_960,
        },
        { __rowId: "linkedin", registrations: 2, __revenueCents: 10_000 },
      ]),
    ).toEqual([
      { label: "Attribution groups", value: 2 },
      { label: "Sold registrations", value: 42 },
      { label: "Recorded ticket revenue", value: "$2,099.60" },
    ]);
  });

  it("summarizes sponsor commitments collected vs outstanding", () => {
    expect(
      summarizeReportRows("sponsor-commitments", [
        {
          __rowId: "1",
          paid: "Yes",
          __committedCents: 100_000,
          __paidToDateCents: 100_000,
          __balanceCents: 0,
        },
        {
          __rowId: "2",
          paid: "No",
          __committedCents: 50_000,
          __paidToDateCents: 0,
          __balanceCents: 50_000,
        },
      ])
    ).toEqual([
      { label: "Matching sponsors", value: 2 },
      { label: "Total committed", value: "$1,500" },
      { label: "Total collected", value: "$1,000" },
      { label: "Collection rate", value: "67%" },
      { label: "Balance outstanding", value: "$500" },
    ]);
  });

  it("summarizes benefit fulfillment delivered vs outstanding", () => {
    expect(
      summarizeReportRows("sponsor-benefit-fulfillment", [
        { __rowId: "1", delivered: "Yes" },
        { __rowId: "2", delivered: "No" },
        { __rowId: "3", delivered: "Yes" },
      ])
    ).toEqual([
      { label: "Matching benefit rows", value: 3 },
      { label: "Delivered", value: 2 },
      { label: "Outstanding", value: 1 },
    ]);
  });
});
