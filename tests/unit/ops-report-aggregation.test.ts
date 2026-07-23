/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  buildCheckInFlowRows,
  buildNoShowRows,
  buildSpecialNeedsRows,
  categorizeSpecialNeedsQuestion,
  floorToQuarter,
  formatSpecialNeedsAnswer,
  localCheckInBucket,
  ticketKind,
} from "@/lib/reports/ops-aggregation";

describe("ticketKind / buildNoShowRows", () => {
  it("classifies ticket kinds like headcount", () => {
    expect(ticketKind({ isVendor: true, isVirtual: false })).toBe("Vendor");
    expect(ticketKind({ isVendor: false, isVirtual: true })).toBe("Virtual");
    expect(ticketKind({ isVendor: null, isVirtual: false })).toBe("Attendee");
    // Vendor wins when both flags are set.
    expect(ticketKind({ isVendor: true, isVirtual: true })).toBe("Vendor");
  });

  it("builds no-show rates and respects kind filter", () => {
    const tickets = [
      { id: "ga", name: "General", isVendor: false, isVirtual: false },
      { id: "vip", name: "VIP", isVendor: false, isVirtual: false },
      { id: "booth", name: "Booth Staff", isVendor: true, isVirtual: false },
      { id: "stream", name: "Livestream", isVendor: false, isVirtual: true },
    ];
    const registered = new Map([
      ["ga", 100],
      ["vip", 50],
      ["booth", 10],
      ["stream", 200],
    ]);
    const noShows = new Map([
      ["ga", 20],
      ["vip", 5],
      ["booth", 1],
      ["stream", 40],
    ]);

    const all = buildNoShowRows(tickets, registered, noShows);
    expect(all).toHaveLength(4);
    expect(all.find((row) => row.__rowId === "ga")).toMatchObject({
      class: "General",
      kind: "Attendee",
      registered: 100,
      noShows: 20,
      noShowRate: "20%",
    });
    expect(all.find((row) => row.__rowId === "vip")).toMatchObject({
      noShowRate: "10%",
    });

    // Zero registered → 0% rate, no division blow-up.
    const empty = buildNoShowRows(
      [{ id: "x", name: "X", isVendor: false, isVirtual: false }],
      new Map(),
      new Map()
    );
    expect(empty[0]).toMatchObject({
      registered: 0,
      noShows: 0,
      noShowRate: "0%",
    });

    const vendorsOnly = buildNoShowRows(
      tickets,
      registered,
      noShows,
      "Vendor"
    );
    expect(vendorsOnly).toHaveLength(1);
    expect(vendorsOnly[0].__rowId).toBe("booth");
  });
});

describe("check-in flow bucketing", () => {
  it("floors minutes to 15-minute boundaries", () => {
    expect(floorToQuarter(0)).toBe(0);
    expect(floorToQuarter(14)).toBe(0);
    expect(floorToQuarter(15)).toBe(15);
    expect(floorToQuarter(29)).toBe(15);
    expect(floorToQuarter(59)).toBe(45);
  });

  it("labels local buckets in the event timezone", () => {
    // 2026-03-15 14:07 UTC → 10:07 America/New_York (EDT, UTC-4)
    const at = new Date("2026-03-15T14:07:00.000Z");
    const { day, bucket, sortKey } = localCheckInBucket(
      at,
      "America/New_York"
    );
    expect(day).toBe("2026-03-15");
    expect(bucket).toBe("10:00–10:15");
    expect(sortKey).toBe("2026-03-15T10:00");
  });

  it("aggregates check-ins with cumulative totals and day filter", () => {
    const rows = buildCheckInFlowRows(
      [
        // 09:05 ET
        { id: "a", checkInAt: new Date("2026-03-15T13:05:00.000Z") },
        // 09:12 ET — same bucket
        { id: "b", checkInAt: new Date("2026-03-15T13:12:00.000Z") },
        // 09:20 ET — next bucket
        { id: "c", checkInAt: new Date("2026-03-15T13:20:00.000Z") },
        // next calendar day ET
        { id: "d", checkInAt: new Date("2026-03-16T14:00:00.000Z") },
      ],
      "America/New_York"
    );

    expect(rows).toEqual([
      {
        __rowId: "2026-03-15T09:00",
        day: "2026-03-15",
        bucket: "09:00–09:15",
        checkIns: 2,
        cumulative: 2,
      },
      {
        __rowId: "2026-03-15T09:15",
        day: "2026-03-15",
        bucket: "09:15–09:30",
        checkIns: 1,
        cumulative: 3,
      },
      {
        __rowId: "2026-03-16T10:00",
        day: "2026-03-16",
        bucket: "10:00–10:15",
        checkIns: 1,
        cumulative: 4,
      },
    ]);

    const dayOnly = buildCheckInFlowRows(
      [
        { id: "a", checkInAt: new Date("2026-03-15T13:05:00.000Z") },
        { id: "d", checkInAt: new Date("2026-03-16T14:00:00.000Z") },
      ],
      "America/New_York",
      "2026-03-15"
    );
    expect(dayOnly).toHaveLength(1);
    expect(dayOnly[0].day).toBe("2026-03-15");
    expect(dayOnly[0].checkIns).toBe(1);
  });
});

describe("special-needs categorization and rows", () => {
  it("classifies question labels by keyword", () => {
    expect(categorizeSpecialNeedsQuestion("Dietary preferences")).toBe(
      "Dietary"
    );
    expect(categorizeSpecialNeedsQuestion("Food allergies")).toBe("Dietary");
    expect(categorizeSpecialNeedsQuestion("ADA / accessibility needs")).toBe(
      "Accessibility"
    );
    expect(categorizeSpecialNeedsQuestion("Wheelchair access")).toBe(
      "Accessibility"
    );
    expect(categorizeSpecialNeedsQuestion("T-shirt size")).toBe("T-shirt");
    expect(categorizeSpecialNeedsQuestion("Shirt size for swag")).toBe(
      "T-shirt"
    );
    expect(categorizeSpecialNeedsQuestion("How did you hear about us?")).toBe(
      null
    );
  });

  it("formats answers and drops empty / unmatched rows", () => {
    expect(formatSpecialNeedsAnswer(["nuts", "shellfish"])).toBe(
      "nuts; shellfish"
    );
    expect(formatSpecialNeedsAnswer("  vegan  ")).toBe("vegan");
    expect(formatSpecialNeedsAnswer(null)).toBe("");
    expect(formatSpecialNeedsAnswer("   ")).toBe("");

    const rows = buildSpecialNeedsRows(
      [
        {
          id: "1",
          value: "Vegetarian",
          questionLabel: "Dietary needs",
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@example.com",
          ticketTypeName: "GA",
        },
        {
          id: "2",
          value: "",
          questionLabel: "Dietary needs",
          firstName: "Empty",
          lastName: "Answer",
          email: "empty@example.com",
          ticketTypeName: "GA",
        },
        {
          id: "3",
          value: "L",
          questionLabel: "T-shirt size",
          firstName: "Grace",
          lastName: "Hopper",
          email: "grace@example.com",
          ticketTypeName: "VIP",
        },
        {
          id: "4",
          value: "yes",
          questionLabel: "Newsletter opt-in",
          firstName: "Skip",
          lastName: "Me",
          email: "skip@example.com",
          ticketTypeName: "GA",
        },
      ],
      "Dietary"
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      __rowId: "1",
      firstName: "Ada",
      category: "Dietary",
      answer: "Vegetarian",
      ticketType: "GA",
    });
  });
});
