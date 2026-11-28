'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { useEffect, useState } from 'react';
import { useResettableState } from '@/lib/hooks/use-synced-state';
import Link from 'next/link';
import type { Event } from '@prisma/client';
import {
  getAnalyticsData,
  type AnalyticsData,
  type AnalyticsPnlSummary,
} from './actions';
import { formatUsd } from '@/lib/expenses-core';
import { toast } from 'sonner';
import { EmptyState, ErrorBanner, LoadingBlock } from '@/components/organizer';

interface AnalyticsDashboardProps {
  /** Pass aggregate KPIs rather than a full registration array to keep dashboard payloads bounded. */
  event: Pick<Event, 'id' | 'name' | 'slug'>;
  /** Use the server-fetched P&L snapshot for the dashboard's financial summary. */
  pnl: AnalyticsPnlSummary;
  /** Server-fetched KPIs so demo visitors never call requireAdmin actions. */
  initialAnalytics?: AnalyticsData;
  /** Demo read-only: skip client auto-refresh that hits requireAdmin actions. */
  readOnly?: boolean;
}

function formatMargin(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 1000) / 10}%`;
}

function netClass(cents: number): string {
  if (cents > 0) return 'text-emerald-400';
  if (cents < 0) return 'text-red-400';
  return 'text-white';
}

function varianceClass(cents: number): string {
  // Expense variance: positive = over budget (bad); revenue vs target inverse.
  if (cents > 0) return 'text-red-400';
  if (cents < 0) return 'text-emerald-400';
  return 'text-gray-300';
}

function BudgetPnlCard({
  slug,
  pnl,
}: {
  slug: string;
  pnl: AnalyticsPnlSummary;
}) {
  const hasExpenseLines =
    pnl.expensesBudgetedCents !== 0 ||
    pnl.expensesActualCents !== 0 ||
    pnl.revenueActualCents !== 0 ||
    pnl.revenuePlanCents !== 0;

  return (
    <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold text-white">Budget / P&amp;L</h2>
          <p className="text-xs text-gray-500 mt-1">
            Plan vs actual from Budget and Revenue — same core as those tabs
          </p>
        </div>
        <div className="flex flex-wrap gap-3 text-xs">
          <Link
            href={`/organizer/events/${slug}/expenses`}
            className="text-blue-400 hover:text-blue-300"
          >
            Open Budget →
          </Link>
          <Link
            href={`/organizer/events/${slug}/revenue`}
            className="text-blue-400 hover:text-blue-300"
          >
            Open Revenue →
          </Link>
        </div>
      </div>

      {!hasExpenseLines ? (
        <EmptyState
          size="sm"
          className="border-gray-600 bg-gray-900/40"
          title="No budget or revenue yet"
          description="Seed the Budget tab to track expenses and P&L against plan."
          action={
            <Link
              href={`/organizer/events/${slug}/expenses`}
              className="inline-flex rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Open Budget
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <div>
            <p className="text-xs text-gray-400 mb-1">Revenue (actual)</p>
            <p className="text-xl font-bold tabular-nums text-white">
              {formatUsd(pnl.revenueActualCents)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Plan {formatUsd(pnl.revenuePlanCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-400 mb-1">Expenses (actual)</p>
            <p className="text-xl font-bold tabular-nums text-white">
              {formatUsd(pnl.expensesActualCents)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Budgeted {formatUsd(pnl.expensesBudgetedCents)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-400 mb-1">Expense variance</p>
            <p
              className={`text-xl font-bold tabular-nums ${varianceClass(pnl.expensesVarianceCents)}`}
            >
              {formatUsd(pnl.expensesVarianceCents)}
            </p>
            <p className="text-xs text-gray-500 mt-1">Actual − budgeted</p>
          </div>
          <div>
            <p className="text-xs text-gray-400 mb-1">Net P&amp;L (actual)</p>
            <p
              className={`text-xl font-bold tabular-nums ${netClass(pnl.netActualCents)}`}
            >
              {formatUsd(pnl.netActualCents)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Margin {formatMargin(pnl.marginActual)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-400 mb-1">Net (plan)</p>
            <p
              className={`text-xl font-bold tabular-nums ${netClass(pnl.netPlanCents)}`}
            >
              {formatUsd(pnl.netPlanCents)}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Margin {formatMargin(pnl.marginPlan)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-400 mb-1">Vs revenue target</p>
            {pnl.revenueTargetCents == null ||
            pnl.varianceToTargetCents == null ? (
              <>
                <p className="text-xl font-bold tabular-nums text-gray-400">—</p>
                <p className="text-xs text-gray-500 mt-1">No target set</p>
              </>
            ) : (
              <>
                <p
                  className={`text-xl font-bold tabular-nums ${
                    pnl.varianceToTargetCents >= 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {formatUsd(pnl.varianceToTargetCents)}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  Target {formatUsd(pnl.revenueTargetCents)}
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function AnalyticsDashboard({
  event,
  pnl,
  initialAnalytics,
  readOnly = false,
}: AnalyticsDashboardProps) {
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(
    initialAnalytics ?? null
  );
  // Read-only (demo) renders the server-fetched data and never loads; the
  // editable view loads on mount, when the event changes, and on Retry.
  const [isLoading, setIsLoading] = useResettableState(() => !readOnly, [event.id, readOnly]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    // Demo read-only uses server-fetched initialAnalytics only — client
    // refresh goes through requireAdmin-gated server actions and must not run.
    if (readOnly) return;

    let cancelled = false;
    const loadAnalytics = async () => {
      try {
        const data = await getAnalyticsData(event.id);
        if (cancelled) return;
        setAnalytics(data);
        setLoadError(null);
      } catch (error) {
        captureClientError({
          code: "ERR_CLI_002",
          message: 'Failed to load analytics:',
          source: "analytics-dashboard",
          context: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
        if (cancelled) return;
        setLoadError('Failed to load analytics data');
        toast.error('Failed to load analytics data');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void loadAnalytics();
    const interval = setInterval(() => {
      void loadAnalytics();
    }, 60000); // Auto-refresh every 60 seconds
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [event.id, reloadKey, readOnly, setIsLoading]);

  if (isLoading) {
    return (
      <div className="space-y-8">
        <BudgetPnlCard slug={event.slug} pnl={pnl} />
        <LoadingBlock variant="skeleton-cards" count={4} label="Loading analytics" />
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className="space-y-8">
        <BudgetPnlCard slug={event.slug} pnl={pnl} />
        <ErrorBanner
          message={loadError ?? 'Unable to load analytics data'}
          action={
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                // Read-only never fetches, so it must not enter loading.
                if (!readOnly) setIsLoading(true);
                setReloadKey((k) => k + 1);
              }}
              className="rounded-lg bg-red-800/60 px-3 py-1.5 text-sm font-medium text-red-50 hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
            >
              Retry
            </button>
          }
        />
      </div>
    );
  }

  const ticketTypeEntries = Object.entries(analytics.registrationsByTicketType || {});
  const statusEntries = Object.entries(analytics.registrationsByStatus || {});

  return (
    <div className="space-y-8">
      {/* Budget / P&L — server-fetched, same numbers as Budget + Revenue tabs */}
      <BudgetPnlCard slug={event.slug} pnl={pnl} />

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Total Registrations</p>
          <p className="text-3xl font-bold">{analytics.totalRegistrations}</p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Confirmed</p>
          <p className="text-3xl font-bold text-blue-400">
            {analytics.confirmedRegistrations}
          </p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Checked In</p>
          <p className="text-3xl font-bold text-green-400">
            {analytics.checkedInRegistrations}
          </p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Check-In Rate</p>
          <p className="text-3xl font-bold text-purple-400">
            {analytics.checkInRate}%
          </p>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Registration Timeline */}
        <div className="bg-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold mb-4">Registration Timeline</h2>
          <div className="space-y-2">
            {analytics.registrationTimeline && analytics.registrationTimeline.length > 0 ? (
              analytics.registrationTimeline.map((point, idx) => (
                <div key={idx} className="flex items-center justify-between">
                  <span className="text-sm text-gray-400">{point.date}</span>
                  <div className="flex-1 mx-4 bg-gray-700 rounded h-2 relative">
                    <div
                      className="bg-blue-500 h-2 rounded"
                      style={{
                        width: `${(point.count / Math.max(...analytics.registrationTimeline.map(p => p.count))) * 100}%`,
                      }}
                    ></div>
                  </div>
                  <span className="text-sm font-medium">{point.count}</span>
                </div>
              ))
            ) : (
              <EmptyState
                size="sm"
                className="border-gray-600 bg-transparent"
                title="No registrations yet"
                description="Timeline fills in as people register."
                action={
                  <Link
                    href={`/organizer/events/${event.slug}/tickets`}
                    className="text-sm font-medium text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded"
                  >
                    Set up tickets →
                  </Link>
                }
              />
            )}
          </div>
        </div>

        {/* Ticket Type Breakdown */}
        <div className="bg-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold mb-4">Registrations by Ticket Type</h2>
          <div className="space-y-3">
            {ticketTypeEntries.length > 0 ? (
              ticketTypeEntries.map(([type, count]) => (
                <div key={type} className="flex items-center justify-between">
                  <span className="text-gray-300">{type}</span>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-[150px] bg-gray-700 rounded h-2">
                      <div
                        className="bg-green-500 h-2 rounded"
                        style={{
                          width: `${(count / analytics.totalRegistrations) * 100}%`,
                        }}
                      ></div>
                    </div>
                    <span className="text-sm font-medium w-12 text-right">{count}</span>
                  </div>
                </div>
              ))
            ) : (
              <EmptyState
                size="sm"
                className="border-gray-600 bg-transparent"
                title="No ticket type breakdown yet"
                description="Breakdown appears once registrations land."
              />
            )}
          </div>
        </div>
      </div>

      {/* Status Breakdown */}
      <div className="bg-gray-800 rounded-lg p-6">
        <h2 className="text-lg font-semibold mb-4">Registration Status Breakdown</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {statusEntries.length > 0 ? (
            statusEntries.map(([status, count]) => {
              const percentage = (count / analytics.totalRegistrations) * 100;
              const statusColors: Record<string, string> = {
                PENDING: 'bg-yellow-600',
                CONFIRMED: 'bg-blue-600',
                CHECKED_IN: 'bg-green-600',
                CANCELLED: 'bg-red-600',
                DISPUTED: 'bg-orange-600',
              };
              const statusLabels: Record<string, string> = {
                PENDING: 'Pending',
                CONFIRMED: 'Confirmed',
                CHECKED_IN: 'Checked In',
                CANCELLED: 'Cancelled',
                DISPUTED: 'Disputed',
              };

              return (
                <div key={status} className="bg-gray-700 rounded-lg p-4">
                  <p className="text-sm text-gray-300 mb-2">
                    {statusLabels[status] || status}
                  </p>
                  <p className="text-2xl font-bold mb-3">{count}</p>
                  <div className="w-full bg-gray-600 rounded h-2">
                    <div
                      className={`h-2 rounded ${statusColors[status] || 'bg-gray-500'}`}
                      style={{ width: `${percentage}%` }}
                    ></div>
                  </div>
                  <p className="text-xs text-gray-400 mt-2">{percentage.toFixed(1)}%</p>
                </div>
              );
            })
          ) : (
            <div className="col-span-full">
              <EmptyState
                size="sm"
                className="border-gray-600 bg-transparent"
                title="No status data yet"
                description="Statuses update as registrations move through the funnel."
              />
            </div>
          )}
        </div>
      </div>

      {/* Module summaries — real counts only; links to each module */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Link
          href={`/organizer/events/${event.slug}/esp`}
          className="bg-gray-800 rounded-lg p-6 border border-gray-700 hover:border-gray-500 transition-colors block"
        >
          <h3 className="text-sm font-semibold text-gray-300 mb-4">ESP Sync</h3>
          <p className="text-2xl font-bold text-white">
            {analytics.espSyncedCount}
            <span className="text-base font-normal text-gray-400">
              {' '}
              / {analytics.totalRegistrations}
            </span>
          </p>
          <p className="text-xs text-gray-500 mt-2">
            {analytics.totalRegistrations === 0
              ? 'No registrations yet'
              : analytics.espPendingCount === 0
                ? 'All registrations marked synced'
                : `${analytics.espPendingCount} pending sync`}
          </p>
          <p className="text-xs text-blue-400 mt-3">Open ESP integration →</p>
        </Link>

        <Link
          href={`/organizer/events/${event.slug}/cfp`}
          className="bg-gray-800 rounded-lg p-6 border border-gray-700 hover:border-gray-500 transition-colors block"
        >
          <h3 className="text-sm font-semibold text-gray-300 mb-4">CFP</h3>
          <p className="text-2xl font-bold text-white">
            {analytics.cfpSubmissionCount}
          </p>
          <p className="text-xs text-gray-500 mt-2">
            {analytics.cfpSubmissionCount === 1
              ? 'submission'
              : 'submissions'}
          </p>
          <p className="text-xs text-blue-400 mt-3">Open CFP management →</p>
        </Link>

        <Link
          href={`/organizer/events/${event.slug}/scholarships`}
          className="bg-gray-800 rounded-lg p-6 border border-gray-700 hover:border-gray-500 transition-colors block"
        >
          <h3 className="text-sm font-semibold text-gray-300 mb-4">Scholarships</h3>
          <p className="text-2xl font-bold text-white">
            {analytics.scholarshipApplicationCount}
          </p>
          <p className="text-xs text-gray-500 mt-2">
            {analytics.scholarshipApplicationCount === 1
              ? 'application'
              : 'applications'}
          </p>
          <p className="text-xs text-blue-400 mt-3">Open scholarships →</p>
        </Link>
      </div>
    </div>
  );
}
