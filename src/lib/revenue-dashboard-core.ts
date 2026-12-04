/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Calculate revenue dashboard actuals, forecast plan, and organizer targets with integer cents in
 * pure shared code. Apply paidAt cash cutoffs to orders and the documented createdAt proxy to
 * individual registrations, which have no paid timestamp.
 */

export const SPONSORSHIP_STREAM_KEY = "sponsorship";
export const TICKETS_STREAM_KEY = "tickets";
const OTHER_TICKETS_STREAM_KEY = "tickets-other";

export function ticketTypeStreamKey(ticketTypeId: string): string {
  return `ticket-type:${ticketTypeId}`;
}

/**
 * Build the as-of filter for paid individual registrations using createdAt as a cash-date proxy:
 * Registration has no paidAt or confirmedAt. Rows are created at Checkout start, so the timestamp
 * approximates payment completion rather than proving it. Revenue queries also require
 * stripePaymentId and paidAmountCents. Use real paidAt via paidOrderCashAsOfWhere for orders.
 */
export function singleRegistrationCashAsOfWhere(
  asOf?: Date
): { createdAt: { lte: Date } } | Record<string, never> {
  if (!asOf) return {};
  return { createdAt: { lte: asOf } };
}

/**
 * Prisma where fragment for as-of on entities that store a real paidAt
 * (TicketOrder, GroupOrder, TicketInvoice).
 */
export function paidOrderCashAsOfWhere(
  asOf?: Date
): { paidAt: { lte: Date } } | Record<string, never> {
  if (!asOf) return {};
  return { paidAt: { lte: asOf } };
}

/** True when a stream has a positive organizer goal (covers goal % math). */
export function streamHasPositiveTarget(
  targetCents: number | null | undefined
): boolean {
  return targetCents != null && targetCents > 0;
}

export interface StreamSource {
  key: string;
  label: string;
  planCents: number;
  actualCents: number;
  /** null = no goal set for this stream. */
  targetCents: number | null;
}

export interface StreamSeries extends StreamSource {
  /** actual ÷ target; null when no target or target is 0. */
  pctToTarget: number | null;
  /** actual ÷ plan; null when plan is 0. */
  pctToPlan: number | null;
  varianceToPlanCents: number;
}

export interface RevenueDashboardInput {
  sponsorship: Omit<StreamSource, "key" | "label">;
  /** Event-level ticket totals (source of truth for the tickets stream). */
  tickets: Omit<StreamSource, "key" | "label">;
  /** Per-ticket-type breakdown rows (Day 1 training, Day 2 GA, ...). */
  ticketTypes: Array<{
    ticketTypeId: string;
    label: string;
    planCents: number;
    actualCents: number;
    targetCents: number | null;
  }>;
  expenses: { budgetedCents: number; actualCents: number };
}

export interface RevenueDashboard {
  /** Top-level streams: sponsorship + tickets. */
  streams: StreamSeries[];
  /** Ticket-type breakdown incl. a residual "Other / invoiced" row when
   * event-level ticket actuals exceed the per-type sum. */
  ticketBreakdown: StreamSeries[];
  totals: StreamSeries;
  net: {
    planCents: number;
    actualCents: number;
    /** Total target − budgeted expenses; null when no targets are set. */
    targetCents: number | null;
  };
}

function deriveSeries(source: StreamSource): StreamSeries {
  const target = source.targetCents;
  return {
    ...source,
    pctToTarget:
      target == null || target <= 0 ? null : source.actualCents / target,
    pctToPlan: source.planCents > 0 ? source.actualCents / source.planCents : null,
    varianceToPlanCents: source.actualCents - source.planCents,
  };
}

export function buildRevenueDashboard(
  input: RevenueDashboardInput
): RevenueDashboard {
  const sponsorship = deriveSeries({
    key: SPONSORSHIP_STREAM_KEY,
    label: "Sponsorship",
    ...input.sponsorship,
  });
  const tickets = deriveSeries({
    key: TICKETS_STREAM_KEY,
    label: "Tickets",
    ...input.tickets,
  });

  const perTypePlan = input.ticketTypes.reduce((s, t) => s + t.planCents, 0);
  const perTypeActual = input.ticketTypes.reduce((s, t) => s + t.actualCents, 0);
  const ticketBreakdown: StreamSeries[] = input.ticketTypes.map((t) =>
    deriveSeries({
      key: ticketTypeStreamKey(t.ticketTypeId),
      label: t.label,
      planCents: t.planCents,
      actualCents: t.actualCents,
      targetCents: t.targetCents,
    })
  );
  // Invoiced/corporate revenue is captured at order level, not per type;
  // surface the residual so the breakdown always reconciles to the stream.
  const residualPlan = Math.max(0, input.tickets.planCents - perTypePlan);
  const residualActual = Math.max(0, input.tickets.actualCents - perTypeActual);
  if (residualPlan > 0 || residualActual > 0) {
    ticketBreakdown.push(
      deriveSeries({
        key: OTHER_TICKETS_STREAM_KEY,
        label: "Other / invoiced",
        planCents: residualPlan,
        actualCents: residualActual,
        targetCents: null,
      })
    );
  }

  // Sum configured stream targets for the displayed goal, but calculate percentage progress only from
  // actuals for streams that have targets.
  const anyTarget =
    sponsorship.targetCents != null || tickets.targetCents != null;
  const totalTargetCents = anyTarget
    ? (sponsorship.targetCents ?? 0) + (tickets.targetCents ?? 0)
    : null;
  // Denominator/numerator for %: only streams the target actually covers
  // (positive goal). Uncovered stream actuals are excluded from the ratio.
  const coveredStreams = [sponsorship, tickets].filter((s) =>
    streamHasPositiveTarget(s.targetCents)
  );
  const coveredTargetCents = coveredStreams.reduce(
    (sum, s) => sum + (s.targetCents as number),
    0
  );
  const coveredActualCents = coveredStreams.reduce(
    (sum, s) => sum + s.actualCents,
    0
  );

  const fullActualCents = sponsorship.actualCents + tickets.actualCents;
  const fullPlanCents = sponsorship.planCents + tickets.planCents;
  const totals: StreamSeries = {
    key: "total",
    label: "Total revenue",
    planCents: fullPlanCents,
    actualCents: fullActualCents,
    targetCents: totalTargetCents,
    pctToTarget:
      coveredTargetCents > 0 ? coveredActualCents / coveredTargetCents : null,
    pctToPlan: fullPlanCents > 0 ? fullActualCents / fullPlanCents : null,
    varianceToPlanCents: fullActualCents - fullPlanCents,
  };

  const net = {
    planCents: totals.planCents - input.expenses.budgetedCents,
    actualCents: totals.actualCents - input.expenses.actualCents,
    targetCents:
      totals.targetCents == null
        ? null
        : totals.targetCents - input.expenses.budgetedCents,
  };

  return { streams: [sponsorship, tickets], ticketBreakdown, totals, net };
}

// ─── CSV ──────────────────────────────────────────────────

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Dashboard table as CSV, amounts in dollars. */
export function buildRevenueCsv(dashboard: RevenueDashboard): string {
  const dollars = (cents: number) => (cents / 100).toFixed(2);
  const pct = (value: number | null) =>
    value == null ? "" : `${(value * 100).toFixed(1)}%`;
  const rows: string[][] = [
    ["Stream", "Actual", "Plan", "Target", "% to Target", "% to Plan"],
  ];
  const push = (series: StreamSeries) =>
    rows.push([
      series.label,
      dollars(series.actualCents),
      dollars(series.planCents),
      series.targetCents == null ? "" : dollars(series.targetCents),
      pct(series.pctToTarget),
      pct(series.pctToPlan),
    ]);
  for (const stream of dashboard.streams) push(stream);
  for (const row of dashboard.ticketBreakdown) push({ ...row, label: `Tickets — ${row.label}` });
  push(dashboard.totals);
  rows.push([
    "Net after expenses",
    dollars(dashboard.net.actualCents),
    dollars(dashboard.net.planCents),
    dashboard.net.targetCents == null ? "" : dollars(dashboard.net.targetCents),
    "",
    "",
  ]);
  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}
