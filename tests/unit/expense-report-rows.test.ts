/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  computeExpenseSummary,
  formatUsd,
  type ExpenseCategoryWithItems,
  type ExpenseLine,
} from "@/lib/expenses-core";
import { buildExpenseReportRows } from "@/lib/reports/expense-rows";

function line(overrides: Partial<ExpenseLine> = {}): ExpenseLine {
  return {
    id: "item-1",
    categoryId: "cat-1",
    description: "Line",
    vendor: null,
    budgetedCents: 0,
    actualCents: null,
    paid: false,
    incurredOn: null,
    notes: null,
    displayOrder: 0,
    ...overrides,
  };
}

function category(
  items: ExpenseLine[],
  overrides: Partial<ExpenseCategoryWithItems> = {}
): ExpenseCategoryWithItems {
  return {
    id: "cat-1",
    name: "Venue",
    description: null,
    displayOrder: 0,
    items,
    ...overrides,
  };
}

describe("buildExpenseReportRows", () => {
  const fixture: ExpenseCategoryWithItems[] = [
    category(
      [
        line({
          id: "a",
          budgetedCents: 10_000,
          actualCents: 12_000,
          paid: true,
          description: "Hall rental",
          vendor: "DCC",
          incurredOn: new Date("2027-02-01T00:00:00.000Z"),
        }),
        line({
          id: "b",
          budgetedCents: 5_000,
          description: "Internet",
        }),
      ],
      { id: "cat-1", name: "Venue" }
    ),
    category(
      [
        line({
          id: "c",
          categoryId: "cat-2",
          budgetedCents: 20_000,
          actualCents: 18_000,
          description: "Catering",
        }),
      ],
      { id: "cat-2", name: "F&B" }
    ),
  ];

  it("report runner totals match computeExpenseSummary for a fixture", () => {
    const summary = computeExpenseSummary(fixture);
    const rows = buildExpenseReportRows(fixture);

    const total = rows.find((row) => row.__rowId === "expenses-total");
    expect(total).toBeDefined();
    expect(total?.category).toBe("TOTAL");
    expect(total?.budgeted).toBe(formatUsd(summary.totals.budgetedCents));
    expect(total?.actual).toBe(formatUsd(summary.totals.actualCents));
    expect(total?.variance).toBe(formatUsd(summary.totals.varianceCents));

    expect(summary.totals.budgetedCents).toBe(35_000);
    expect(summary.totals.actualCents).toBe(30_000);
    expect(summary.totals.varianceCents).toBe(0);

    for (const cat of summary.categories) {
      const sub = rows.find((row) => row.__rowId === `${cat.categoryId}-subtotal`);
      expect(sub).toBeDefined();
      expect(sub?.budgeted).toBe(formatUsd(cat.budgetedCents));
      expect(sub?.actual).toBe(formatUsd(cat.actualCents));
      expect(sub?.variance).toBe(formatUsd(cat.varianceCents));
      expect(sub?.description).toBe("Subtotal");
    }
  });

  it("emits line rows, per-category subtotals, and a grand total", () => {
    const rows = buildExpenseReportRows(fixture);
    expect(rows.map((r) => r.__rowId)).toEqual([
      "a",
      "b",
      "cat-1-subtotal",
      "c",
      "cat-2-subtotal",
      "expenses-total",
    ]);
    expect(rows[0]).toMatchObject({
      category: "Venue",
      description: "Hall rental",
      vendor: "DCC",
      budgeted: formatUsd(10_000),
      actual: formatUsd(12_000),
      variance: formatUsd(2_000),
      paid: "Yes",
      date: "2027-02-01",
    });
    // Not-yet-incurred actual and variance stay blank.
    expect(rows[1].actual).toBe("");
    expect(rows[1].variance).toBe("");
    expect(rows[1].paid).toBe("No");
  });

  it("applies the same defensive clamps as computeExpenseSummary", () => {
    const bad = [
      category([line({ id: "neg", budgetedCents: -500, actualCents: 100.9 })]),
    ];
    const summary = computeExpenseSummary(bad);
    const rows = buildExpenseReportRows(bad);
    const total = rows.find((row) => row.__rowId === "expenses-total");
    expect(total?.budgeted).toBe(formatUsd(summary.totals.budgetedCents));
    expect(total?.actual).toBe(formatUsd(summary.totals.actualCents));
    expect(total?.variance).toBe(formatUsd(summary.totals.varianceCents));
    expect(summary.totals.budgetedCents).toBe(0);
    expect(summary.totals.actualCents).toBe(100);
    // Line display also clamped.
    expect(rows[0].budgeted).toBe(formatUsd(0));
    expect(rows[0].actual).toBe(formatUsd(100));
  });

  it("returns no rows when every category is empty", () => {
    expect(buildExpenseReportRows([category([])])).toEqual([]);
  });
});
