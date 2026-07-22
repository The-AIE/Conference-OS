/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure math for the revenue-vs-plan-vs-target dashboard (issue #243).
 * No server imports — shared by the organizer UI, the service layer, and
 * unit tests. All money is integer cents.
 *
 * Series semantics: Actual = committed/collected, Plan = derived forecast
 * (sponsorship pipeline, ticket price × capacity), Target = organizer goal
 * (persisted RevenueTarget rows).
 */

export const SPONSORSHIP_STREAM_KEY = "sponsorship";
export const TICKETS_STREAM_KEY = "tickets";
export const OTHER_TICKETS_STREAM_KEY = "tickets-other";

export function ticketTypeStreamKey(ticketTypeId: string): string {
  return `ticket-type:${ticketTypeId}`;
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

  const anyTarget =
    sponsorship.targetCents != null || tickets.targetCents != null;
  const totals = deriveSeries({
    key: "total",
    label: "Total revenue",
    planCents: sponsorship.planCents + tickets.planCents,
    actualCents: sponsorship.actualCents + tickets.actualCents,
    targetCents: anyTarget
      ? (sponsorship.targetCents ?? 0) + (tickets.targetCents ?? 0)
      : null,
  });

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
