/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure expense-report row assembly for the reports registry (issue #260).
 * Reuses computeExpenseSummary / formatUsd from expenses-core so export
 * totals cannot diverge from the Budget tab. No Prisma / server imports.
 */

import {
  computeExpenseSummary,
  formatUsd,
  type ExpenseCategoryWithItems,
} from "@/lib/expenses-core";
import type { ReportRow } from "./types";

/** Match expenses-core addLine: non-negative integer cents. */
function clampCents(cents: number): number {
  return Math.max(0, Math.floor(cents));
}

function isoDay(value: Date | string | null): string {
  if (!value) return "";
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/**
 * Spreadsheet-shaped report rows: one row per line item, a subtotal row
 * per non-empty category, and a grand-total row. Amounts are USD strings
 * from formatUsd; subtotals/totals come from computeExpenseSummary.
 */
export function buildExpenseReportRows(
  categories: ExpenseCategoryWithItems[]
): ReportRow[] {
  const summary = computeExpenseSummary(categories);
  const rows: ReportRow[] = [];

  for (const category of categories) {
    for (const item of category.items) {
      const budgeted = clampCents(item.budgetedCents);
      const actual =
        item.actualCents == null ? null : clampCents(item.actualCents);
      rows.push({
        __rowId: item.id,
        category: category.name,
        description: item.description,
        vendor: item.vendor ?? "",
        budgeted: formatUsd(budgeted),
        actual: actual == null ? "" : formatUsd(actual),
        variance: actual == null ? "" : formatUsd(actual - budgeted),
        paid: item.paid ? "Yes" : "No",
        date: isoDay(item.incurredOn),
        notes: item.notes ?? "",
      });
    }

    if (category.items.length > 0) {
      const subtotal = summary.categories.find(
        (c) => c.categoryId === category.id
      );
      if (subtotal) {
        rows.push({
          __rowId: `${category.id}-subtotal`,
          category: category.name,
          description: "Subtotal",
          vendor: "",
          budgeted: formatUsd(subtotal.budgetedCents),
          actual: formatUsd(subtotal.actualCents),
          variance: formatUsd(subtotal.varianceCents),
          paid: "",
          date: "",
          notes: "",
        });
      }
    }
  }

  if (rows.length > 0) {
    rows.push({
      __rowId: "expenses-total",
      category: "TOTAL",
      description: "",
      vendor: "",
      budgeted: formatUsd(summary.totals.budgetedCents),
      actual: formatUsd(summary.totals.actualCents),
      variance: formatUsd(summary.totals.varianceCents),
      paid: "",
      date: "",
      notes: "",
    });
  }

  return rows;
}
