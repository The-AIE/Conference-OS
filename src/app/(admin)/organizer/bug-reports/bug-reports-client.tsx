'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { toast } from 'sonner';
import {
  Bug,
  Download,
  ExternalLink,
  GitPullRequest,
  Loader2,
} from 'lucide-react';
import {
  BUG_REPORT_SOURCES,
  BUG_REPORT_STATUSES,
  BUG_REPORT_TYPE_FILTERS,
  classifyBugReportSource,
  type BugReportSource,
  type BugReportSourceFilter,
  type BugReportStatus,
  type BugReportTypeFilter,
} from '@/lib/bug-reports';
import {
  exportBugReportsAction,
  sendBugReportToGitHubAction,
  updateBugReportStatusAction,
} from './actions';

export type BugReportRow = {
  id: string;
  title: string;
  description: string;
  status: string;
  type: string;
  severity: string | null;
  pageUrl: string | null;
  pageContext: unknown;
  screenshotUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  reporterClerkId: string | null;
  eventId: string | null;
  githubIssueUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

type Props = {
  rows: BugReportRow[];
  initialStatus: BugReportStatus | 'ALL';
  initialSource?: BugReportSourceFilter;
  initialType?: BugReportTypeFilter;
  githubConfigured: boolean;
  page?: number;
  pageSize?: number;
  total?: number;
};

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'OPEN':
      return 'bg-amber-900/40 text-amber-200 border-amber-700/60';
    case 'TRIAGED':
      return 'bg-blue-900/40 text-blue-200 border-blue-700/60';
    case 'CLOSED':
      return 'bg-emerald-900/40 text-emerald-200 border-emerald-700/60';
    default:
      return 'bg-gray-800 text-gray-300 border-gray-600';
  }
}

function sourceBadgeClass(source: BugReportSource): string {
  switch (source) {
    case 'QA':
      return 'bg-violet-900/40 text-violet-200 border-violet-700/60';
    case 'ERROR':
      return 'bg-rose-900/40 text-rose-200 border-rose-700/60';
    case 'GENERAL':
    default:
      return 'bg-slate-800 text-slate-300 border-slate-600';
  }
}

function typeBadgeClass(type: string): string {
  switch (type) {
    case 'FEEDBACK':
      return 'bg-cyan-900/40 text-cyan-200 border-cyan-700/60';
    case 'BUG':
    default:
      return 'bg-orange-900/40 text-orange-200 border-orange-700/60';
  }
}

function severityBadgeClass(severity: string): string {
  switch (severity) {
    case 'CRITICAL':
      return 'bg-red-900/50 text-red-200 border-red-700/60';
    case 'HIGH':
      return 'bg-rose-900/40 text-rose-200 border-rose-700/60';
    case 'MEDIUM':
      return 'bg-amber-900/40 text-amber-200 border-amber-700/60';
    case 'LOW':
      return 'bg-slate-800 text-slate-300 border-slate-600';
    default:
      return 'bg-gray-800 text-gray-300 border-gray-600';
  }
}

function formatContext(ctx: unknown): string {
  if (ctx == null) return '—';
  if (typeof ctx === 'string') return ctx;
  try {
    return JSON.stringify(ctx, null, 2);
  } catch {
    return '—';
  }
}

export function BugReportsClient({
  rows,
  initialStatus,
  initialSource = 'ALL',
  initialType = 'ALL',
  githubConfigured,
  page = 1,
  pageSize = 50,
  total = rows.length,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [statusFilter, setStatusFilter] = useState<BugReportStatus | 'ALL'>(
    initialStatus
  );
  const [sourceFilter, setSourceFilter] =
    useState<BugReportSourceFilter>(initialSource);
  const [typeFilter, setTypeFilter] =
    useState<BugReportTypeFilter>(initialType);
  const [expandedId, setExpandedId] = useState<string | null>(
    rows[0]?.id ?? null
  );
  const [localRows, setLocalRows] = useState(rows);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // Keep list in sync when server revalidates.
  useEffect(() => {
    setLocalRows(rows);
  }, [rows]);

  // Status, source, and type are filtered/paginated on the server (#1073
  // review + #292 type dimension): rows already reflect current filters.
  const filtered = localRows;

  const buildHref = (next: {
    status?: BugReportStatus | 'ALL';
    source?: BugReportSourceFilter;
    type?: BugReportTypeFilter;
    page?: number;
  }) => {
    const status = next.status ?? statusFilter;
    const source = next.source ?? sourceFilter;
    const type = next.type ?? typeFilter;
    const p = next.page ?? page;
    const params = new URLSearchParams();
    if (status !== 'ALL') params.set('status', status);
    if (source !== 'ALL') params.set('source', source);
    if (type !== 'ALL') params.set('type', type);
    if (p > 1) params.set('page', String(p));
    const qs = params.toString();
    return qs ? `/organizer/bug-reports?${qs}` : '/organizer/bug-reports';
  };

  const applyStatusFilter = (next: BugReportStatus | 'ALL') => {
    setStatusFilter(next);
    router.replace(buildHref({ status: next, page: 1 }));
  };

  const applySourceFilter = (next: BugReportSourceFilter) => {
    setSourceFilter(next);
    router.replace(buildHref({ source: next, page: 1 }));
  };

  const applyTypeFilter = (next: BugReportTypeFilter) => {
    setTypeFilter(next);
    router.replace(buildHref({ type: next, page: 1 }));
  };

  const onStatusChange = (id: string, status: BugReportStatus) => {
    startTransition(async () => {
      const result = await updateBugReportStatusAction(id, status);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setLocalRows((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: result.status } : r))
      );
      toast.success(`Status → ${result.status}`);
      router.refresh();
    });
  };

  const onExport = (format: 'csv' | 'json' | 'both') => {
    startTransition(async () => {
      const result = await exportBugReportsAction(
        statusFilter === 'ALL' ? null : statusFilter
      );
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      if (format === 'csv' || format === 'both') {
        downloadText(
          `${result.filenameBase}.csv`,
          result.csv,
          'text/csv;charset=utf-8'
        );
      }
      if (format === 'json' || format === 'both') {
        downloadText(
          `${result.filenameBase}.json`,
          result.json,
          'application/json'
        );
      }
      toast.success(`Exported ${result.count} report(s).`);
    });
  };

  const onSendGitHub = (id: string) => {
    if (!githubConfigured) {
      toast.message('GitHub mirror is not configured on this environment.');
      return;
    }
    startTransition(async () => {
      const result = await sendBugReportToGitHubAction(id);
      if (!result.success) {
        if (result.skipped) {
          toast.message(result.error);
        } else {
          toast.error(result.error);
        }
        return;
      }
      setLocalRows((prev) =>
        prev.map((r) =>
          r.id === id ? { ...r, githubIssueUrl: result.githubIssueUrl } : r
        )
      );
      toast.success('GitHub issue created.');
      router.refresh();
    });
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Bug className="h-5 w-5 text-blue-400" aria-hidden={true} />
            <h1 className="text-2xl font-bold text-white">Bug reports</h1>
          </div>
          <p className="mt-1 text-sm text-gray-400">
            Triage in-app feedback and bug reports. Export for issue trackers
            or mirror to GitHub when configured. Filter by status, type (bug
            vs feedback), or source (QA walkthrough, error boundary, general).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => onExport('csv')}
            className="inline-flex min-h-11 items-center gap-2 rounded-md border border-gray-600 bg-gray-800 px-3 text-sm text-gray-100 hover:bg-gray-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden={true} />
            CSV
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => onExport('json')}
            className="inline-flex min-h-11 items-center gap-2 rounded-md border border-gray-600 bg-gray-800 px-3 text-sm text-gray-100 hover:bg-gray-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden={true} />
            JSON
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => onExport('both')}
            className="inline-flex min-h-11 items-center gap-2 rounded-md border border-blue-700/50 bg-blue-900/30 px-3 text-sm text-blue-100 hover:bg-blue-900/50 disabled:opacity-50"
          >
            Export both
          </button>
        </div>
      </div>

      <div
        className="mb-3 flex flex-wrap gap-2"
        role="group"
        aria-label="Filter by status"
      >
        {(['ALL', ...BUG_REPORT_STATUSES] as const).map((s) => {
          const active = statusFilter === s;
          return (
            <button
              key={s}
              type="button"
              onClick={() => applyStatusFilter(s)}
              className={`inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium uppercase tracking-wide ${
                active
                  ? 'border-blue-500 bg-blue-600/30 text-white'
                  : 'border-gray-600 bg-gray-900 text-gray-300 hover:bg-gray-800'
              }`}
              aria-pressed={active}
            >
              {s}
            </button>
          );
        })}
      </div>

      <div
        className="mb-3 flex flex-wrap gap-2"
        role="group"
        aria-label="Filter by type"
      >
        {BUG_REPORT_TYPE_FILTERS.map((t) => {
          const active = typeFilter === t;
          return (
            <button
              key={t}
              type="button"
              onClick={() => applyTypeFilter(t)}
              className={`inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium uppercase tracking-wide ${
                active
                  ? t === 'FEEDBACK'
                    ? 'border-cyan-500 bg-cyan-600/30 text-white'
                    : t === 'BUG'
                      ? 'border-orange-500 bg-orange-600/30 text-white'
                      : 'border-blue-500 bg-blue-600/30 text-white'
                  : 'border-gray-600 bg-gray-900 text-gray-300 hover:bg-gray-800'
              }`}
              aria-pressed={active}
            >
              {t === 'ALL' ? 'All types' : t}
            </button>
          );
        })}
      </div>

      <div
        className="mb-4 flex flex-wrap gap-2"
        role="group"
        aria-label="Filter by source"
      >
        {BUG_REPORT_SOURCES.map((s) => {
          const active = sourceFilter === s;
          return (
            <button
              key={s}
              type="button"
              onClick={() => applySourceFilter(s)}
              className={`inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-medium uppercase tracking-wide ${
                active
                  ? s === 'QA'
                    ? 'border-violet-500 bg-violet-600/30 text-white'
                    : s === 'ERROR'
                      ? 'border-rose-500 bg-rose-600/30 text-white'
                      : 'border-blue-500 bg-blue-600/30 text-white'
                  : 'border-gray-600 bg-gray-900 text-gray-300 hover:bg-gray-800'
              }`}
              aria-pressed={active}
            >
              {s === 'ALL' ? 'All sources' : s}
            </button>
          );
        })}
      </div>

      {!githubConfigured ? (
        <p className="mb-4 rounded-md border border-gray-700 bg-gray-900/80 px-3 py-2 text-xs text-gray-400">
          GitHub mirror is disabled (set{' '}
          <code className="text-gray-300">GITHUB_BUGREPORT_TOKEN</code> +{' '}
          <code className="text-gray-300">GITHUB_BUGREPORT_REPO</code>). Local
          reports still work.
        </p>
      ) : null}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-6 py-12 text-center text-sm text-gray-400">
          No bug reports
          {statusFilter !== 'ALL' ? ` with status ${statusFilter}` : ''}
          {typeFilter !== 'ALL' ? ` of type ${typeFilter}` : ''}
          {sourceFilter !== 'ALL' ? ` from source ${sourceFilter}` : ''}.
        </div>
      ) : (
        <ul className="space-y-3">
          {filtered.map((row) => {
            const expanded = expandedId === row.id;
            const source = classifyBugReportSource({
              pageContext: row.pageContext,
              title: row.title,
              description: row.description,
            });
            const rowType = row.type === 'FEEDBACK' ? 'FEEDBACK' : 'BUG';
            return (
              <li
                key={row.id}
                className="rounded-xl border border-gray-700 bg-gray-900/70"
              >
                <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() =>
                      setExpandedId(expanded ? null : row.id)
                    }
                    aria-expanded={expanded}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${statusBadgeClass(row.status)}`}
                      >
                        {row.status}
                      </span>
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${typeBadgeClass(rowType)}`}
                        title={`Type: ${rowType}`}
                      >
                        {rowType}
                      </span>
                      {row.severity ? (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${severityBadgeClass(row.severity)}`}
                          title={`Severity: ${row.severity}`}
                        >
                          {row.severity}
                        </span>
                      ) : null}
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${sourceBadgeClass(source)}`}
                        title={`Source: ${source}`}
                      >
                        {source}
                      </span>
                      <span className="text-sm font-semibold text-white">
                        {row.title}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-sm text-gray-400">
                      {row.description}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                      {format(new Date(row.createdAt), 'MMM d, yyyy HH:mm')}
                      {row.reporterEmail
                        ? ` · ${row.reporterName || row.reporterEmail}`
                        : row.reporterName
                          ? ` · ${row.reporterName}`
                          : ''}
                      {row.pageUrl ? ` · ${row.pageUrl}` : ''}
                    </p>
                  </button>

                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <label className="sr-only" htmlFor={`status-${row.id}`}>
                      Status for {row.title}
                    </label>
                    <select
                      id={`status-${row.id}`}
                      value={
                        BUG_REPORT_STATUSES.includes(
                          row.status as BugReportStatus
                        )
                          ? row.status
                          : 'OPEN'
                      }
                      disabled={pending}
                      onChange={(e) =>
                        onStatusChange(
                          row.id,
                          e.target.value as BugReportStatus
                        )
                      }
                      className="min-h-11 rounded-md border border-gray-600 bg-gray-950 px-2 text-sm text-white"
                    >
                      {BUG_REPORT_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>

                    {row.githubIssueUrl ? (
                      <a
                        href={row.githubIssueUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-11 items-center gap-1 rounded-md border border-gray-600 px-3 text-sm text-blue-300 hover:bg-gray-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden={true} />
                        GitHub
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={pending || !githubConfigured}
                        title={
                          githubConfigured
                            ? 'Create a GitHub issue from this report'
                            : 'GitHub not configured'
                        }
                        onClick={() => onSendGitHub(row.id)}
                        className="inline-flex min-h-11 items-center gap-1 rounded-md border border-gray-600 px-3 text-sm text-gray-200 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {pending ? (
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden={true}
                          />
                        ) : (
                          <GitPullRequest
                            className="h-3.5 w-3.5"
                            aria-hidden={true}
                          />
                        )}
                        Send to GitHub
                      </button>
                    )}
                  </div>
                </div>

                {expanded ? (
                  <div className="space-y-3 border-t border-gray-800 px-4 py-3 text-sm">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Description
                      </h3>
                      <p className="mt-1 whitespace-pre-wrap text-gray-200">
                        {row.description}
                      </p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                          Reporter
                        </h3>
                        <ul className="mt-1 space-y-0.5 text-gray-300">
                          <li>Name: {row.reporterName || '—'}</li>
                          <li>Email: {row.reporterEmail || '—'}</li>
                          <li className="break-all">
                            Clerk: {row.reporterClerkId || '—'}
                          </li>
                        </ul>
                      </div>
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                          Links
                        </h3>
                        <ul className="mt-1 space-y-0.5 text-gray-300">
                          <li className="break-all">
                            Page: {row.pageUrl || '—'}
                          </li>
                          <li className="break-all">
                            Screenshot:{' '}
                            {row.screenshotUrl ? (
                              <a
                                href={row.screenshotUrl}
                                className="text-blue-300 hover:underline"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {row.screenshotUrl}
                              </a>
                            ) : (
                              '—'
                            )}
                          </li>
                          <li>Event id: {row.eventId || '—'}</li>
                          <li>Type: {rowType}</li>
                          <li>Severity: {row.severity || '—'}</li>
                          <li>Source: {source}</li>
                        </ul>
                      </div>
                    </div>
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Page context
                      </h3>
                      <pre className="mt-1 max-h-48 overflow-auto rounded-md border border-gray-800 bg-gray-950 p-3 text-xs text-gray-400">
                        {formatContext(row.pageContext)}
                      </pre>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {total > 0 ? (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm text-gray-400">
          <p>
            {total.toLocaleString()} report{total === 1 ? '' : 's'}
            {totalPages > 1 ? ` · page ${page} of ${totalPages}` : ''}
            {sourceFilter !== 'ALL'
              ? ` · showing ${filtered.length} ${sourceFilter} on this page`
              : ''}
          </p>
          <div className="flex items-center gap-2">
            {page > 1 ? (
              <button
                type="button"
                className="rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800"
                onClick={() => router.push(buildHref({ page: page - 1 }))}
              >
                Previous
              </button>
            ) : (
              <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
                Previous
              </span>
            )}
            {page < totalPages ? (
              <button
                type="button"
                className="rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800"
                onClick={() => router.push(buildHref({ page: page + 1 }))}
              >
                Next
              </button>
            ) : (
              <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
                Next
              </span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
