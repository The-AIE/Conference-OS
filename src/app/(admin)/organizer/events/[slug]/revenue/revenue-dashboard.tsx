'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { TrendingUp, Download, Target, X } from 'lucide-react';
import {
  buildRevenueCsv,
  type RevenueDashboard,
  type StreamSeries,
} from '@/lib/revenue-dashboard-core';
import { setRevenueTargetAction } from './actions';

interface Props {
  eventId: string;
  slug: string;
  dashboard: RevenueDashboard;
  /** yyyy-mm-dd when a date filter is active, else null. */
  asOf: string | null;
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(Math.round(cents) / 100);
}

function centsToInput(cents: number | null): string {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace(/\.00$/, '');
}

function parseDollars(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, '');
  if (cleaned === '') return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

function pctLabel(value: number | null): string {
  return value == null ? '—' : `${Math.round(value * 1000) / 10}%`;
}

export default function RevenueDashboardView({ eventId, slug, dashboard, asOf }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        router.refresh();
      }
    });
  };

  const saveTarget = (streamKey: string, raw: string, current: number | null) => {
    const cents = parseDollars(raw);
    const normalized = cents ?? 0;
    if (normalized === (current ?? 0)) return;
    run(() => setRevenueTargetAction(slug, eventId, streamKey, normalized));
  };

  const applyDateFilter = (value: string) => {
    const params = new URLSearchParams();
    if (value) params.set('asOf', value);
    router.push(`/organizer/events/${slug}/revenue${params.toString() ? `?${params}` : ''}`);
  };

  const downloadCsv = () => {
    const csv = buildRevenueCsv(dashboard);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-revenue.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const { totals, net } = dashboard;

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <TrendingUp className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Revenue
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Actual vs plan vs target across sponsorship and tickets, net of
            expenses. Set a goal per stream; actual and plan are derived live.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-gray-400">
            <span>As of</span>
            <input
              type="date"
              value={asOf ?? ''}
              onChange={(e) => applyDateFilter(e.target.value)}
              className="rounded-lg border border-gray-600 bg-gray-900 px-3 py-1.5 text-sm text-gray-200 [color-scheme:dark] focus:border-blue-500 focus:outline-none"
              aria-label="Show revenue collected as of date"
            />
            {asOf && (
              <button
                type="button"
                onClick={() => applyDateFilter('')}
                className="text-gray-500 hover:text-gray-300"
                aria-label="Clear date filter"
              >
                <X className="h-4 w-4" aria-hidden={true} />
              </button>
            )}
          </label>
          <button
            type="button"
            onClick={downloadCsv}
            className="flex items-center gap-2 rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-gray-300 hover:bg-gray-700"
          >
            <Download className="h-4 w-4" aria-hidden={true} />
            Export CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          label="Total revenue (actual)"
          value={formatUsd(totals.actualCents)}
          hint={
            totals.targetCents == null
              ? `Plan ${formatUsd(totals.planCents)}`
              : `${pctLabel(totals.pctToTarget)} to target`
          }
        />
        <Kpi label="Total plan" value={formatUsd(totals.planCents)} />
        <Kpi
          label="Total target"
          value={totals.targetCents == null ? 'Not set' : formatUsd(totals.targetCents)}
        />
        <Kpi
          label="Net after expenses"
          value={formatUsd(net.actualCents)}
          valueClass={net.actualCents >= 0 ? 'text-emerald-400' : 'text-red-400'}
          hint={`Plan ${formatUsd(net.planCents)}`}
        />
      </div>

      <ProgressPanel streams={[...dashboard.streams, totals]} />

      <StreamTable
        title="By stream"
        rows={dashboard.streams}
        editable
        isPending={isPending}
        onSaveTarget={saveTarget}
        totals={totals}
      />

      {dashboard.ticketBreakdown.length > 0 && (
        <StreamTable
          title="Ticket revenue by type"
          rows={dashboard.ticketBreakdown}
          editable
          isPending={isPending}
          onSaveTarget={saveTarget}
        />
      )}

      <p className="text-xs text-gray-500">
        Actual = committed sponsorship (paid) + collected ticket revenue. Plan
        = sponsorship pipeline (Inventory &amp; Revenue tracker) + ticket price
        × capacity. Target = your goal. &quot;Other / invoiced&quot; is
        order-level ticket revenue with no per-type breakdown. The date filter
        caps collected ticket revenue at end of the chosen day; plan and
        sponsorship pipeline are always current.
      </p>
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
  valueClass,
}: {
  label: string;
  value: string;
  hint?: string;
  valueClass?: string;
}) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 px-4 py-3">
      <p className="text-xs text-gray-400">{label}</p>
      <p className={`mt-1 text-lg font-semibold tabular-nums ${valueClass ?? 'text-white'}`}>
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-gray-500">{hint}</p>}
    </div>
  );
}

// ─── Progress-to-target bars ──────────────────────────────

function ProgressPanel({ streams }: { streams: StreamSeries[] }) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4">
      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
        <Target className="h-4 w-4 text-blue-400" aria-hidden={true} />
        Progress to target
      </h2>
      <div className="space-y-4">
        {streams.map((stream) => (
          <ProgressBar key={stream.key} stream={stream} />
        ))}
      </div>
    </div>
  );
}

function ProgressBar({ stream }: { stream: StreamSeries }) {
  const hasTarget = stream.targetCents != null && stream.targetCents > 0;
  const pct = stream.pctToTarget == null ? 0 : Math.min(1, stream.pctToTarget);
  const over = (stream.pctToTarget ?? 0) > 1;
  // Plan marker as a proportion of target, for a "where plan lands" tick.
  const planPct =
    hasTarget && stream.targetCents
      ? Math.min(1, stream.planCents / stream.targetCents)
      : null;

  return (
    <div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-gray-200">{stream.label}</span>
        <span className="tabular-nums text-gray-400">
          {formatUsd(stream.actualCents)}
          {hasTarget ? (
            <>
              {' '}
              / {formatUsd(stream.targetCents as number)}{' '}
              <span className={over ? 'text-emerald-400' : 'text-gray-500'}>
                ({pctLabel(stream.pctToTarget)})
              </span>
            </>
          ) : (
            <span className="text-gray-600"> · no target</span>
          )}
        </span>
      </div>
      <div
        className="relative mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-gray-700"
        role="progressbar"
        aria-valuenow={Math.round((stream.pctToTarget ?? 0) * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${stream.label} progress to target`}
      >
        <div
          className={`h-full rounded-full ${over ? 'bg-emerald-500' : 'bg-blue-500'}`}
          style={{ width: `${pct * 100}%` }}
        />
        {planPct != null && (
          <span
            className="absolute top-0 h-full w-0.5 bg-amber-400/80"
            style={{ left: `${planPct * 100}%` }}
            aria-hidden={true}
            title={`Plan: ${formatUsd(stream.planCents)}`}
          />
        )}
      </div>
    </div>
  );
}

// ─── Stream / breakdown table ─────────────────────────────

function StreamTable({
  title,
  rows,
  editable,
  isPending,
  onSaveTarget,
  totals,
}: {
  title: string;
  rows: StreamSeries[];
  editable: boolean;
  isPending: boolean;
  onSaveTarget: (streamKey: string, raw: string, current: number | null) => void;
  totals?: StreamSeries;
}) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 overflow-x-auto">
      <div className="px-4 pt-3 text-sm font-semibold text-white">{title}</div>
      <table className="mt-2 min-w-full text-sm">
        <thead>
          <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
            <th className="px-4 py-3 font-medium">Stream</th>
            <th className="px-4 py-3 font-medium text-right">Actual</th>
            <th className="px-4 py-3 font-medium text-right">Plan</th>
            <th className="px-4 py-3 font-medium text-right">Target</th>
            <th className="px-4 py-3 font-medium text-right">% to target</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <StreamRow
              key={row.key}
              row={row}
              editable={editable && row.key !== 'tickets-other'}
              isPending={isPending}
              onSaveTarget={onSaveTarget}
            />
          ))}
        </tbody>
        {totals && (
          <tfoot>
            <tr className="border-t-2 border-gray-600 bg-gray-900/60 font-semibold text-white">
              <td className="px-4 py-3">{totals.label}</td>
              <td className="px-4 py-3 text-right tabular-nums">
                {formatUsd(totals.actualCents)}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {formatUsd(totals.planCents)}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {totals.targetCents == null ? '—' : formatUsd(totals.targetCents)}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {pctLabel(totals.pctToTarget)}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function StreamRow({
  row,
  editable,
  isPending,
  onSaveTarget,
}: {
  row: StreamSeries;
  editable: boolean;
  isPending: boolean;
  onSaveTarget: (streamKey: string, raw: string, current: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <tr className="border-b border-gray-800 last:border-0">
      <td className="px-4 py-2.5 text-white font-medium">{row.label}</td>
      <td className="px-4 py-2.5 text-right tabular-nums text-gray-200">
        {formatUsd(row.actualCents)}
      </td>
      <td className="px-4 py-2.5 text-right tabular-nums text-gray-300">
        {formatUsd(row.planCents)}
      </td>
      <td className="px-4 py-2.5 text-right">
        {editable ? (
          <div className="flex items-center justify-end gap-1">
            <span className="text-gray-500">$</span>
            <input
              inputMode="decimal"
              value={draft ?? centsToInput(row.targetCents)}
              disabled={isPending}
              placeholder="0"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => {
                if (draft != null) {
                  onSaveTarget(row.key, draft, row.targetCents);
                  setDraft(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') setDraft(null);
              }}
              className="w-28 rounded border border-gray-600 bg-gray-900 px-2 py-1 text-right text-sm tabular-nums text-gray-200 focus:border-blue-500 focus:outline-none"
              aria-label={`Revenue target for ${row.label}`}
            />
          </div>
        ) : (
          <span className="tabular-nums text-gray-500">
            {row.targetCents == null ? '—' : formatUsd(row.targetCents)}
          </span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right tabular-nums text-gray-300">
        {pctLabel(row.pctToTarget)}
      </td>
    </tr>
  );
}
