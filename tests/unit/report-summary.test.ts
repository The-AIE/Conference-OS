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

  it("summarizes revenue realization potential vs committed vs collected", () => {
    expect(
      summarizeReportRows("revenue-realization", [
        {
          __rowId: "ticket:1",
          stream: "Ticket",
          __potentialCents: 100_000,
          __committedCents: 40_000,
          __collectedCents: 35_000,
        },
        {
          __rowId: "total",
          stream: "Total",
          __potentialCents: 100_000,
          __committedCents: 40_000,
          __collectedCents: 35_000,
        },
      ])
    ).toEqual([
      { label: "Inventory lines", value: 1 },
      { label: "Potential", value: "$1,000" },
      { label: "Committed", value: "$400" },
      { label: "Collected", value: "$350" },
    ]);
  });

  it("summarizes revenue summary net collected", () => {
    expect(
      summarizeReportRows("revenue-summary", [
        {
          __rowId: "gross:1",
          section: "Gross",
          __faceValueCents: 50_000,
          __collectedCents: 45_000,
          __forgoneCents: 0,
        },
        {
          __rowId: "net",
          section: "Net",
          __faceValueCents: 50_000,
          __collectedCents: 40_000,
          __forgoneCents: 10_000,
        },
      ])
    ).toEqual([
      { label: "Rows", value: 2 },
      { label: "Face value (gross)", value: "$500" },
      { label: "Net collected", value: "$400" },
      { label: "Forgone (lower bound)", value: "$100" },
    ]);
  });

  it("summarizes registration velocity cumulative and projection", () => {
    expect(
      summarizeReportRows("registration-velocity", [
        {
          __rowId: "2026-01-06",
          registrations: 10,
          __cumulative: 10,
          __capacity: 100,
          projectedSellout: "—",
        },
        {
          __rowId: "2026-01-13",
          registrations: 15,
          __cumulative: 25,
          __capacity: 100,
          projectedSellout: "2026-03-10",
        },
      ])
    ).toEqual([
      { label: "Periods", value: 2 },
      { label: "Registrations (sum)", value: 25 },
      { label: "Cumulative", value: 25 },
      { label: "Capacity", value: 100 },
      { label: "Projected sellout", value: "2026-03-10" },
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

  it("summarizes no-show counts by ticket class", () => {
    expect(
      summarizeReportRows("no-shows", [
        { __rowId: "ga", registered: 100, noShows: 20 },
        { __rowId: "vip", registered: 50, noShows: 5 },
      ])
    ).toEqual([
      { label: "Matching registered", value: 150 },
      { label: "No-shows", value: 25 },
      { label: "No-show rate", value: "17%" },
    ]);
  });

  it("summarizes check-in flow buckets", () => {
    expect(
      summarizeReportRows("check-in-flow", [
        { __rowId: "a", checkIns: 12 },
        { __rowId: "b", checkIns: 8 },
      ])
    ).toEqual([
      { label: "Time buckets", value: 2 },
      { label: "Total check-ins", value: 20 },
    ]);
  });

  it("summarizes special-needs roster by category", () => {
    expect(
      summarizeReportRows("special-needs-roster", [
        { __rowId: "1", category: "Dietary" },
        { __rowId: "2", category: "Dietary" },
        { __rowId: "3", category: "Accessibility" },
        { __rowId: "4", category: "T-shirt" },
      ])
    ).toEqual([
      { label: "Matching answers", value: 4 },
      { label: "Dietary", value: 2 },
      { label: "Accessibility", value: 1 },
      { label: "T-shirt", value: 1 },
    ]);
  });
});
