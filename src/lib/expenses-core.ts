/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure expense/P&L math for the event budget tracker (issue #242).
 * No server imports — shared by the organizer UI, the service layer,
 * the reports registry, and unit tests. All money is integer cents.
 */

export interface ExpenseVendorSummary {
  id: string;
  name: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  website?: string | null;
  quoteAmountCents?: number | null;
  quoteReference?: string | null;
  quoteUrl?: string | null;
}

export interface ExpenseLine {
  id: string;
  categoryId: string;
  description: string;
  /** Legacy free-text vendor name; kept for back-compat. */
  vendor: string | null;
  /** Optional structured Vendor link (#362). */
  vendorId?: string | null;
  vendorRecord?: ExpenseVendorSummary | null;
  budgetedCents: number;
  /** null = not yet incurred (distinct from "came in at $0"). */
  actualCents: number | null;
  paid: boolean;
  incurredOn: Date | string | null;
  notes: string | null;
  displayOrder: number;
}

export interface ExpenseCategoryWithItems {
  id: string;
  name: string;
  description: string | null;
  displayOrder: number;
  items: ExpenseLine[];
}

export interface ExpenseSubtotal {
  budgetedCents: number;
  /** Sum of non-null actuals only. */
  actualCents: number;
  /** actual − budgeted, over lines with a non-null actual. Positive = over budget. */
  varianceCents: number;
  itemCount: number;
  /** Lines that have an actual recorded. */
  actualizedCount: number;
  unpaidCents: number;
}

export interface CategorySubtotal extends ExpenseSubtotal {
  categoryId: string;
  name: string;
}

export interface ExpenseSummary {
  categories: CategorySubtotal[];
  totals: ExpenseSubtotal;
}

function emptySubtotal(): ExpenseSubtotal {
  return {
    budgetedCents: 0,
    actualCents: 0,
    varianceCents: 0,
    itemCount: 0,
    actualizedCount: 0,
    unpaidCents: 0,
  };
}

function addLine(subtotal: ExpenseSubtotal, line: ExpenseLine): void {
  const budgeted = Math.max(0, Math.floor(line.budgetedCents));
  subtotal.budgetedCents += budgeted;
  subtotal.itemCount += 1;
  if (line.actualCents != null) {
    const actual = Math.max(0, Math.floor(line.actualCents));
    subtotal.actualCents += actual;
    subtotal.varianceCents += actual - budgeted;
    subtotal.actualizedCount += 1;
    if (!line.paid) subtotal.unpaidCents += actual;
  } else if (!line.paid) {
    // Not yet incurred: the budgeted amount is still an expected outflow.
    subtotal.unpaidCents += budgeted;
  }
}

/** Per-category subtotals plus grand totals for the expense spreadsheet. */
export function computeExpenseSummary(
  categories: ExpenseCategoryWithItems[]
): ExpenseSummary {
  const totals = emptySubtotal();
  const perCategory: CategorySubtotal[] = categories.map((category) => {
    const subtotal = emptySubtotal();
    for (const line of category.items) {
      addLine(subtotal, line);
      addLine(totals, line);
    }
    return { categoryId: category.id, name: category.name, ...subtotal };
  });
  // addLine double-counts nothing: totals accumulated in the same pass.
  return { categories: perCategory, totals };
}

// ─── P&L ──────────────────────────────────────────────────

export interface RevenueStream {
  /** Plan/forecast in cents (committed sponsorship $, ticket capacity $). */
  planCents: number;
  /** Actual in cents (paid sponsors, collected ticket revenue). */
  actualCents: number;
}

export interface PnlInput {
  sponsorship: RevenueStream;
  tickets: RevenueStream;
  expenses: { budgetedCents: number; actualCents: number };
}

export interface PnlStatement extends PnlInput {
  revenue: RevenueStream;
  /** Plan: revenue plan − budgeted expenses. Actual: actual revenue − actual expenses. */
  net: { planCents: number; actualCents: number };
  /** Net ÷ revenue, null when the revenue side is 0. */
  margin: { plan: number | null; actual: number | null };
}

/** Combined P&L: sponsorship + tickets − expenses, plan vs actual. */
export function computePnl(input: PnlInput): PnlStatement {
  const revenue = {
    planCents: input.sponsorship.planCents + input.tickets.planCents,
    actualCents: input.sponsorship.actualCents + input.tickets.actualCents,
  };
  const net = {
    planCents: revenue.planCents - input.expenses.budgetedCents,
    actualCents: revenue.actualCents - input.expenses.actualCents,
  };
  const margin = {
    plan: revenue.planCents > 0 ? net.planCents / revenue.planCents : null,
    actual: revenue.actualCents > 0 ? net.actualCents / revenue.actualCents : null,
  };
  return { ...input, revenue, net, margin };
}

// ─── Formatting + CSV ─────────────────────────────────────

export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(Math.round(cents) / 100);
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function isoDay(value: Date | string | null): string {
  if (!value) return "";
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/**
 * Spreadsheet-shaped CSV: one row per line item, a subtotal row per
 * category, and a grand-total row. Amounts in dollars for spreadsheet use.
 */
export function buildExpenseCsv(categories: ExpenseCategoryWithItems[]): string {
  const summary = computeExpenseSummary(categories);
  const dollars = (cents: number) => (cents / 100).toFixed(2);
  const rows: string[][] = [
    [
      "Category",
      "Description",
      "Vendor",
      "Budgeted",
      "Actual",
      "Variance",
      "Paid",
      "Date",
      "Notes",
    ],
  ];
  for (const category of categories) {
    for (const line of category.items) {
      rows.push([
        category.name,
        line.description,
        line.vendor ?? "",
        dollars(Math.max(0, Math.floor(line.budgetedCents))),
        line.actualCents == null
          ? ""
          : dollars(Math.max(0, Math.floor(line.actualCents))),
        line.actualCents == null
          ? ""
          : dollars(
              Math.max(0, Math.floor(line.actualCents)) -
                Math.max(0, Math.floor(line.budgetedCents))
            ),
        line.paid ? "Yes" : "No",
        isoDay(line.incurredOn),
        line.notes ?? "",
      ]);
    }
    const subtotal = summary.categories.find((c) => c.categoryId === category.id);
    if (subtotal && category.items.length > 0) {
      rows.push([
        category.name,
        "Subtotal",
        "",
        dollars(subtotal.budgetedCents),
        dollars(subtotal.actualCents),
        dollars(subtotal.varianceCents),
        "",
        "",
        "",
      ]);
    }
  }
  rows.push([
    "TOTAL",
    "",
    "",
    dollars(summary.totals.budgetedCents),
    dollars(summary.totals.actualCents),
    dollars(summary.totals.varianceCents),
    "",
    "",
    "",
  ]);
  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}
