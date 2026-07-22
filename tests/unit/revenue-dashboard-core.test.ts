/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildRevenueDashboard,
  buildRevenueCsv,
  paidOrderCashAsOfWhere,
  singleRegistrationCashAsOfWhere,
  streamHasPositiveTarget,
  ticketTypeStreamKey,
  type RevenueDashboardInput,
} from '../../src/lib/revenue-dashboard-core';

function baseInput(
  overrides: Partial<RevenueDashboardInput> = {}
): RevenueDashboardInput {
  return {
    sponsorship: { planCents: 77_000_000, actualCents: 30_000_000, targetCents: 80_000_000 },
    tickets: { planCents: 150_000_000, actualCents: 40_000_000, targetCents: 150_000_000 },
    ticketTypes: [
      {
        ticketTypeId: 'day1',
        label: 'Day 1 training',
        planCents: 50_000_000,
        actualCents: 15_000_000,
        targetCents: null,
      },
      {
        ticketTypeId: 'day2',
        label: 'Day 2 GA',
        planCents: 100_000_000,
        actualCents: 20_000_000,
        targetCents: 60_000_000,
      },
    ],
    expenses: { budgetedCents: 46_600_000, actualCents: 12_000_000 },
    ...overrides,
  };
}

describe('as-of cash date helpers (#262)', () => {
  const cutoff = new Date('2026-06-15T23:59:59.999Z');

  it('uses createdAt proxy for single registrations (no Registration.paidAt)', () => {
    expect(singleRegistrationCashAsOfWhere(undefined)).toEqual({});
    expect(singleRegistrationCashAsOfWhere(cutoff)).toEqual({
      createdAt: { lte: cutoff },
    });
    // Must not invent a paidAt filter on Registration — field does not exist.
    expect(singleRegistrationCashAsOfWhere(cutoff)).not.toHaveProperty('paidAt');
  });

  it('uses real paidAt for TicketOrder / GroupOrder cash cutoff', () => {
    expect(paidOrderCashAsOfWhere(undefined)).toEqual({});
    expect(paidOrderCashAsOfWhere(cutoff)).toEqual({
      paidAt: { lte: cutoff },
    });
    expect(paidOrderCashAsOfWhere(cutoff)).not.toHaveProperty('createdAt');
  });

  it('streamHasPositiveTarget treats null/0 as uncovered', () => {
    expect(streamHasPositiveTarget(null)).toBe(false);
    expect(streamHasPositiveTarget(0)).toBe(false);
    expect(streamHasPositiveTarget(1)).toBe(true);
  });
});

describe('buildRevenueDashboard', () => {
  it('derives per-stream actual/plan/target with % to target and plan', () => {
    const d = buildRevenueDashboard(baseInput());
    const sponsorship = d.streams.find((s) => s.key === 'sponsorship')!;
    expect(sponsorship.actualCents).toBe(30_000_000);
    expect(sponsorship.pctToTarget).toBeCloseTo(30_000_000 / 80_000_000, 6);
    expect(sponsorship.pctToPlan).toBeCloseTo(30_000_000 / 77_000_000, 6);
    expect(sponsorship.varianceToPlanCents).toBe(-47_000_000);
  });

  it('sums totals and rolls target only when a target exists', () => {
    const d = buildRevenueDashboard(baseInput());
    expect(d.totals.actualCents).toBe(70_000_000);
    expect(d.totals.planCents).toBe(227_000_000);
    expect(d.totals.targetCents).toBe(230_000_000);
    expect(d.totals.pctToTarget).toBeCloseTo(70_000_000 / 230_000_000, 6);
  });

  it('does not inflate %-to-goal when only one stream has a target', () => {
    // Sponsorship goal only: total actual still includes tickets, but % uses
    // covered streams only (sponsorship actual ÷ sponsorship target).
    const d = buildRevenueDashboard(
      baseInput({
        sponsorship: {
          planCents: 77_000_000,
          actualCents: 30_000_000,
          targetCents: 80_000_000,
        },
        tickets: {
          planCents: 150_000_000,
          actualCents: 40_000_000,
          targetCents: null,
        },
      })
    );
    expect(d.totals.actualCents).toBe(70_000_000);
    expect(d.totals.targetCents).toBe(80_000_000);
    // Old bug: 70M / 80M = 87.5% (tickets actual inflated the ratio).
    expect(d.totals.pctToTarget).toBeCloseTo(30_000_000 / 80_000_000, 6);
    expect(d.totals.pctToTarget).not.toBeCloseTo(70_000_000 / 80_000_000, 6);
  });

  it('covers only positive targets when the other stream is zeroed', () => {
    const d = buildRevenueDashboard(
      baseInput({
        sponsorship: {
          planCents: 10_000_000,
          actualCents: 5_000_000,
          targetCents: 10_000_000,
        },
        tickets: {
          planCents: 20_000_000,
          actualCents: 15_000_000,
          targetCents: 0,
        },
      })
    );
    expect(d.totals.targetCents).toBe(10_000_000);
    expect(d.totals.pctToTarget).toBeCloseTo(5_000_000 / 10_000_000, 6);
  });

  it('leaves total target null when no stream has a target', () => {
    const d = buildRevenueDashboard(
      baseInput({
        sponsorship: { planCents: 10, actualCents: 5, targetCents: null },
        tickets: { planCents: 20, actualCents: 8, targetCents: null },
      })
    );
    expect(d.totals.targetCents).toBeNull();
    expect(d.net.targetCents).toBeNull();
  });

  it('computes net after expenses for plan, actual, and target', () => {
    const d = buildRevenueDashboard(baseInput());
    expect(d.net.actualCents).toBe(70_000_000 - 12_000_000);
    expect(d.net.planCents).toBe(227_000_000 - 46_600_000);
    expect(d.net.targetCents).toBe(230_000_000 - 46_600_000);
  });

  it('keys the ticket breakdown by ticket-type and carries targets', () => {
    const d = buildRevenueDashboard(baseInput());
    const day2 = d.ticketBreakdown.find(
      (r) => r.key === ticketTypeStreamKey('day2')
    )!;
    expect(day2.label).toBe('Day 2 GA');
    expect(day2.targetCents).toBe(60_000_000);
    expect(day2.pctToTarget).toBeCloseTo(20_000_000 / 60_000_000, 6);
  });

  it('surfaces an "Other / invoiced" residual when event totals exceed per-type sums', () => {
    const d = buildRevenueDashboard(
      baseInput({
        tickets: { planCents: 160_000_000, actualCents: 45_000_000, targetCents: null },
      })
    );
    const other = d.ticketBreakdown.find((r) => r.key === 'tickets-other')!;
    // event plan 160M − per-type 150M = 10M; actual 45M − 35M = 10M
    expect(other.planCents).toBe(10_000_000);
    expect(other.actualCents).toBe(10_000_000);
    expect(other.label).toBe('Other / invoiced');
  });

  it('omits the residual row when per-type sums reconcile to the stream', () => {
    // Event totals equal the per-type sums (plan 150M, actual 35M).
    const d = buildRevenueDashboard(
      baseInput({
        tickets: { planCents: 150_000_000, actualCents: 35_000_000, targetCents: 150_000_000 },
      })
    );
    expect(d.ticketBreakdown.some((r) => r.key === 'tickets-other')).toBe(false);
  });

  it('never emits a negative residual when per-type exceeds the event total', () => {
    const d = buildRevenueDashboard(
      baseInput({
        tickets: { planCents: 100_000_000, actualCents: 10_000_000, targetCents: null },
      })
    );
    expect(d.ticketBreakdown.some((r) => r.key === 'tickets-other')).toBe(false);
  });

  it('returns null pctToTarget when a target is zero or unset', () => {
    const d = buildRevenueDashboard(
      baseInput({
        sponsorship: { planCents: 10, actualCents: 5, targetCents: 0 },
        tickets: { planCents: 10, actualCents: 5, targetCents: null },
      })
    );
    expect(d.streams[0].pctToTarget).toBeNull();
    expect(d.streams[1].pctToTarget).toBeNull();
    expect(d.totals.pctToTarget).toBeNull();
  });
});

describe('buildRevenueCsv', () => {
  it('emits header, streams, ticket breakdown, total, and net rows', () => {
    const csv = buildRevenueCsv(buildRevenueDashboard(baseInput()));
    const rows = csv.split('\n');
    expect(rows[0]).toBe('Stream,Actual,Plan,Target,% to Target,% to Plan');
    expect(csv).toContain('Sponsorship,300000.00,770000.00,800000.00');
    expect(csv).toContain('Tickets — Day 2 GA');
    expect(csv).toContain('Total revenue,700000.00,2270000.00,2300000.00');
    expect(rows[rows.length - 1]).toContain('Net after expenses');
  });
});
