/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  EXPENSE_SEED,
  seededBudgetTotalCents,
} from '../../scripts/seed-expenses';

// The catalog is a labeled fictional Example Conf sample. Amounts are
// sample structure, not a sourced estimate.

const allItems = EXPENSE_SEED.flatMap((c) =>
  c.items.map((item) => ({ ...item, category: c.name }))
);

describe('expense seed catalog', () => {
  it('has the seven sample categories in order', () => {
    expect(EXPENSE_SEED.map((c) => c.name)).toEqual([
      'Venue / Space',
      'Signage',
      'Food & Beverage',
      'Marketing',
      'Speaker Travel Stipends',
      'Team / Owner',
      'Insurance / Rentals',
    ]);
  });

  it('seeds the labeled sample amounts, in cents', () => {
    const byDescription = Object.fromEntries(
      allItems.map((item) => [item.description, item.budgetedCents])
    );
    expect(byDescription['Example Hall rental']).toBe(1_000_000);
    expect(byDescription['Onsite signage']).toBe(200_000);
    expect(byDescription['Day 2 lunch']).toBe(500_000);
    expect(byDescription['Speaker dinner']).toBe(100_000);
    expect(byDescription['Social ad placement']).toBe(150_000);
    expect(byDescription['Onsite check-in']).toBe(80_000);
    expect(byDescription['Recording']).toBe(40_000);
    expect(byDescription['Event team']).toBe(120_000);
  });

  it('leaves day 1 lunch at $0 and says an organizer sets the real amount', () => {
    const cut = allItems.find((i) => i.description === 'Day 1 lunch');
    expect(cut).toBeDefined();
    expect(cut?.budgetedCents).toBe(0);
    expect(cut?.notes).toMatch(/\$0/);
    expect(cut?.notes).toMatch(/organizer sets the real amount/);
  });

  it('totals the sample budgets to $21,900', () => {
    expect(seededBudgetTotalCents()).toBe(2_190_000);
  });

  it('uses only the labeled sample amounts or an explicit $0', () => {
    const stated = new Set([
      1_000_000, 200_000, 500_000, 100_000, 150_000, 80_000, 40_000, 120_000,
    ]);
    for (const item of allItems) {
      expect(
        item.budgetedCents === 0 || stated.has(item.budgetedCents),
        `${item.category} / ${item.description} has an unexpected amount`
      ).toBe(true);
    }
  });

  it('has unique descriptions per category (idempotency key)', () => {
    for (const categoryEntry of EXPENSE_SEED) {
      const names = categoryEntry.items.map((i) => i.description);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('names fictional sample vendors', () => {
    const vendors = new Set(allItems.map((i) => i.vendor).filter(Boolean));
    expect(vendors).toEqual(
      new Set([
        'Example Hall',
        'Example Catering',
        'Example Check-in',
        'Example Staffing',
        'Example Insurance',
        'Example Rentals',
      ])
    );
  });
});
