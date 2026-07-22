/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildExpenseCsv,
  computeExpenseSummary,
  computePnl,
  formatUsd,
  type ExpenseCategoryWithItems,
  type ExpenseLine,
} from '../../src/lib/expenses-core';

function line(overrides: Partial<ExpenseLine> = {}): ExpenseLine {
  return {
    id: 'item-1',
    categoryId: 'cat-1',
    description: 'Line',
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
    id: 'cat-1',
    name: 'Venue',
    description: null,
    displayOrder: 0,
    items,
    ...overrides,
  };
}

describe('computeExpenseSummary', () => {
  it('rolls up per-category subtotals and grand totals', () => {
    const categories = [
      category(
        [
          line({ id: 'a', budgetedCents: 10_000, actualCents: 12_000, paid: true }),
          line({ id: 'b', budgetedCents: 5_000 }),
        ],
        { id: 'cat-1', name: 'Venue' }
      ),
      category(
        [line({ id: 'c', categoryId: 'cat-2', budgetedCents: 20_000, actualCents: 18_000 })],
        { id: 'cat-2', name: 'F&B' }
      ),
    ];
    const summary = computeExpenseSummary(categories);

    expect(summary.categories).toHaveLength(2);
    const venue = summary.categories[0];
    expect(venue.budgetedCents).toBe(15_000);
    expect(venue.actualCents).toBe(12_000);
    // Variance counts only the actualized line: 12k − 10k.
    expect(venue.varianceCents).toBe(2_000);
    expect(venue.actualizedCount).toBe(1);
    expect(venue.itemCount).toBe(2);

    expect(summary.totals.budgetedCents).toBe(35_000);
    expect(summary.totals.actualCents).toBe(30_000);
    expect(summary.totals.varianceCents).toBe(0);
  });

  it('distinguishes a $0 actual from "not yet incurred"', () => {
    const summary = computeExpenseSummary([
      category([
        line({ id: 'a', budgetedCents: 10_000, actualCents: 0 }),
        line({ id: 'b', budgetedCents: 10_000, actualCents: null }),
      ]),
    ]);
    expect(summary.totals.actualizedCount).toBe(1);
    // Came in at $0 → variance −10k on that line only.
    expect(summary.totals.varianceCents).toBe(-10_000);
  });

  it('tracks unpaid as unpaid actuals plus unincurred budgets', () => {
    const summary = computeExpenseSummary([
      category([
        line({ id: 'a', budgetedCents: 10_000, actualCents: 8_000, paid: false }),
        line({ id: 'b', budgetedCents: 6_000, actualCents: 6_000, paid: true }),
        line({ id: 'c', budgetedCents: 4_000, actualCents: null, paid: false }),
      ]),
    ]);
    expect(summary.totals.unpaidCents).toBe(12_000);
  });

  it('clamps negative and fractional inputs defensively', () => {
    const summary = computeExpenseSummary([
      category([line({ id: 'a', budgetedCents: -500, actualCents: 100.9 })]),
    ]);
    expect(summary.totals.budgetedCents).toBe(0);
    expect(summary.totals.actualCents).toBe(100);
  });
});

describe('computePnl', () => {
  it('combines sponsorship + tickets − expenses, plan vs actual', () => {
    const pnl = computePnl({
      sponsorship: { planCents: 77_000_000, actualCents: 30_000_000 },
      tickets: { planCents: 150_000_000, actualCents: 40_000_000 },
      expenses: { budgetedCents: 46_600_000, actualCents: 12_000_000 },
    });
    expect(pnl.revenue.planCents).toBe(227_000_000);
    expect(pnl.revenue.actualCents).toBe(70_000_000);
    expect(pnl.net.planCents).toBe(180_400_000);
    expect(pnl.net.actualCents).toBe(58_000_000);
    expect(pnl.margin.plan).toBeCloseTo(180_400_000 / 227_000_000, 6);
    expect(pnl.margin.actual).toBeCloseTo(58_000_000 / 70_000_000, 6);
  });

  it('returns null margins when revenue is zero', () => {
    const pnl = computePnl({
      sponsorship: { planCents: 0, actualCents: 0 },
      tickets: { planCents: 0, actualCents: 0 },
      expenses: { budgetedCents: 1_000, actualCents: 500 },
    });
    expect(pnl.margin.plan).toBeNull();
    expect(pnl.margin.actual).toBeNull();
    expect(pnl.net.planCents).toBe(-1_000);
  });
});

describe('buildExpenseCsv', () => {
  const categories = [
    category(
      [
        line({
          id: 'a',
          description: 'DCC staging, "all-in"',
          vendor: 'Durham, Convention Center',
          budgetedCents: 5_000_000,
          actualCents: 5_250_000,
          paid: true,
          incurredOn: '2027-02-01T00:00:00.000Z',
        }),
        line({ id: 'b', description: 'Internet', budgetedCents: 100_000 }),
      ],
      { name: 'Venue' }
    ),
  ];

  it('emits header, line rows, subtotal, and total rows in dollars', () => {
    const csv = buildExpenseCsv(categories);
    const rows = csv.split('\n');
    expect(rows[0]).toBe(
      'Category,Description,Vendor,Budgeted,Actual,Variance,Paid,Date,Notes'
    );
    expect(rows[1]).toContain('50000.00');
    expect(rows[1]).toContain('52500.00');
    expect(rows[1]).toContain('2500.00');
    expect(rows[1]).toContain('Yes');
    expect(rows[1]).toContain('2027-02-01');
    // Not-yet-incurred actual and variance stay blank.
    expect(rows[2]).toBe('Venue,Internet,,1000.00,,,No,,');
    expect(rows[3]).toContain('Subtotal');
    expect(rows[rows.length - 1]).toContain('TOTAL');
    expect(rows[rows.length - 1]).toContain('51000.00');
  });

  it('escapes commas and quotes for spreadsheet safety', () => {
    const csv = buildExpenseCsv(categories);
    expect(csv).toContain('"DCC staging, ""all-in"""');
    expect(csv).toContain('"Durham, Convention Center"');
  });
});

describe('formatUsd', () => {
  it('formats whole-dollar USD from cents', () => {
    expect(formatUsd(46_609_700)).toBe('$466,097');
    expect(formatUsd(-5_000)).toBe('-$50');
  });
});
