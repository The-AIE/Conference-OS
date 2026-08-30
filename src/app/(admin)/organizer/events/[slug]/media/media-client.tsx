'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  bulkUpdateMediaRegistrationStatus,
  revokeMediaRegistrationAccess,
  searchMediaRegistrations,
  updateMediaRegistrationStatus,
} from '@/app/(public)/events/[eventSlug]/media/actions';
import MediaKitPanel, { type MediaKitFileRow } from './media-kit-panel';
import { mediaResourcesPath } from '@/lib/media-resources';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { EmptyState, ErrorBanner, StatusBanner } from '@/components/organizer';
import ConfirmDialog from '@/app/(admin)/organizer/events/[slug]/schedule/components/confirm-dialog';

export interface MediaRegistrationRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  outlet: string;
  roleTitle: string;
  portfolioUrl: string | null;
  coverageIntent: string;
  datesAttending: string;
  status: 'SUBMITTED' | 'APPROVED' | 'DENIED';
  reviewedBy: string | null;
  reviewNotes: string | null;
  accessToken?: string | null;
  revokedAt?: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface Stats {
  submitted: number;
  approved: number;
  denied: number;
  total: number;
}

export interface MediaTicketTypeOption {
  id: string;
  name: string;
  quantity: number;
  available: number;
}

/**
 * Builds the banner text for a bulk approve/deny result — pulled out as a
 * pure function so this exact scenario is unit-testable without a React
 * render harness (round-3 review re-finding: the email-failure warning had
 * only been appended in the all-succeeded branch, so a *mixed* outcome —
 * some rows transition successfully with a failed email, others fail to
 * transition at all — reported only "N updated, M failed" with the email
 * failure silently dropped).
 */
export function buildBulkDecisionMessage(
  result: {
    success: boolean;
    error?: string;
    updatedCount?: number;
    errors?: string[];
    emailFailedCount?: number;
  },
  status: 'APPROVED' | 'DENIED'
): { kind: 'success' | 'error'; text: string } {
  const updatedCount = result.updatedCount ?? 0;
  const emailWarning = result.emailFailedCount
    ? ` — ${result.emailFailedCount} notification email(s) failed to send. Those applicants were not notified; you may want to follow up.`
    : '';
  if (result.success) {
    return {
      kind: 'success',
      text: `${updatedCount} applications ${status.toLowerCase()}${emailWarning}`,
    };
  }
  const base = result.errors?.length
    ? `${updatedCount} updated, ${result.errors.length} failed — ${result.errors[0]}`
    : result.error || 'Failed to update applications';
  return { kind: 'error', text: base + emailWarning };
}

interface MediaManagementClientProps {
  eventId: string;
  eventName: string;
  eventSlug: string;
  applications: MediaRegistrationRow[];
  totalCount: number;
  pageSize: number;
  currentPage: number;
  stats: Stats;
  currentFilters: {
    status: string;
    sort: string;
  };
  pressKitBoilerplate: string | null;
  pressKitFiles: MediaKitFileRow[];
  ticketTypes: MediaTicketTypeOption[];
}

const STATUS_COLORS = {
  SUBMITTED:
    'bg-yellow-100 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-200',
  APPROVED:
    'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-200',
  DENIED: 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-200',
};

function DetailField({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  const empty =
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '');
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <div className="mt-1 text-slate-900 dark:text-white break-words">
        {empty ? (
          <span className="text-slate-400 dark:text-slate-500">—</span>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function DetailEssay({
  label,
  value,
}: {
  label: string;
  value: string | null;
}) {
  const empty = !value || value.trim() === '';
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <div className="mt-1 whitespace-pre-wrap rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 px-3 py-2 text-slate-900 dark:text-white">
        {empty ? (
          <span className="text-slate-400 dark:text-slate-500">—</span>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function MediaRegistrationDetail({ app }: { app: MediaRegistrationRow }) {
  const submittedAt = (() => {
    try {
      return new Date(app.createdAt).toLocaleString();
    } catch {
      return String(app.createdAt);
    }
  })();

  return (
    <div
      className="space-y-4 text-sm text-slate-700 dark:text-slate-300"
      data-testid={`media-detail-${app.id}`}
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <DetailField label="Email" value={app.email} />
        <DetailField label="Outlet" value={app.outlet} />
        <DetailField label="Role / title" value={app.roleTitle} />
        <DetailField
          label="Portfolio"
          value={
            app.portfolioUrl ? (
              <a
                href={app.portfolioUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 dark:text-blue-400 underline break-all"
              >
                {app.portfolioUrl}
              </a>
            ) : null
          }
        />
        <DetailField label="Dates attending" value={app.datesAttending} />
        <DetailField label="Submitted" value={submittedAt} />
        <DetailField label="Reviewed by" value={app.reviewedBy} />
      </div>
      <DetailEssay label="Coverage intent" value={app.coverageIntent} />
      <DetailEssay label="Review notes" value={app.reviewNotes} />
    </div>
  );
}

export default function MediaManagementClient({
  eventId,
  eventName,
  eventSlug,
  applications,
  totalCount,
  pageSize,
  currentPage,
  stats,
  currentFilters,
  pressKitBoilerplate,
  pressKitFiles,
  ticketTypes,
}: MediaManagementClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({});
  const defaultTicketTypeId =
    ticketTypes.length === 1 ? ticketTypes[0]!.id : '';
  const [rowTicketTypeId, setRowTicketTypeId] = useState<
    Record<string, string>
  >({});
  const [bulkTicketTypeId, setBulkTicketTypeId] = useState(defaultTicketTypeId);
  // Confirmation before a terminal, email-triggering decision (#791 round 2
  // HIGH finding) — single-row and bulk share one dialog.
  const [pendingDecision, setPendingDecision] = useState<{
    kind: 'single' | 'bulk' | 'revoke';
    id?: string;
    status?: 'APPROVED' | 'DENIED';
    count: number;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Search results live in local state and are fetched via a POST-based
  // Server Action rather than a `?q=` URL param, so an applicant email
  // searched by an organizer never lands in the URL / browser history /
  // request telemetry (#791 round 2 HIGH finding). `searchState` is null
  // when no search is active, in which case the server-rendered `applications`
  // (status/sort/page-filtered only) prop is shown as-is.
  const [searchState, setSearchState] = useState<{
    q: string;
    applications: MediaRegistrationRow[];
    totalCount: number;
    page: number;
  } | null>(null);

  const displayedApplications = searchState
    ? searchState.applications
    : applications;
  const displayedTotalCount = searchState ? searchState.totalCount : totalCount;
  const displayedCurrentPage = searchState ? searchState.page : currentPage;
  const totalPages = Math.max(1, Math.ceil(displayedTotalCount / pageSize));

  // Selection previously survived a page change, a new search, or a filter
  // change, so bulk approve/deny could silently act on rows no longer
  // visible, and select-all could read as checked purely because the
  // selected-count happened to match the new (different) row count (round-3
  // review finding). Reconcile on every scope change: drop any selected id
  // that isn't in the currently displayed rows.
  useEffect(() => {
    const visibleIds = new Set(displayedApplications.map((app) => app.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // Only the identity of the currently visible rows should trigger this.
    // `selectedIds` doesn't need to be a dependency (and ESLint doesn't
    // flag its absence): the functional `setSelectedIds((prev) => ...)`
    // form above reads the latest state without the effect itself
    // referencing `selectedIds` directly.
  }, [displayedApplications]);

  // `currentFilters` is a server-rendered prop — it still holds the *old*
  // status/sort immediately after `handleFilterChange` calls `router.push`,
  // since that navigation hasn't landed a new render yet (round-3 review,
  // #791 finding). Accept the active filter values as explicit overrides so
  // a filter change re-searches under the *new* filter, not whatever
  // `currentFilters` happened to say at the moment `runSearch` was called.
  const runSearch = async (
    q: string,
    page: number,
    filters: { status: string; sort: string } = currentFilters
  ) => {
    if (!q) {
      setSearchState(null);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const result = await searchMediaRegistrations(eventId, {
        status: filters.status,
        sort: filters.sort,
        q,
        page,
      });
      if (result.success && result.applications && typeof result.totalCount === 'number') {
        setSearchState({
          q,
          applications: result.applications as unknown as MediaRegistrationRow[],
          totalCount: result.totalCount,
          page: result.currentPage ?? page,
        });
      } else {
        setError(result.error || 'Search failed');
      }
    } catch {
      // A rejected search action (network/DB failure) must still clear the
      // loading state — otherwise the UI is stuck spinning with no error
      // shown and no way to retry (round-3 review finding).
      setError('Search failed');
    } finally {
      setIsLoading(false);
    }
  };

  const handleFilterChange = (key: 'status' | 'sort', value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (!value || value === 'ALL') {
      params.delete(key);
    } else {
      params.set(key, value);
    }
    params.set('page', '1');
    router.push(`?${params.toString()}`);
    // A status/sort change while a search is active re-runs the search
    // under the *new* filter (not the stale `currentFilters` prop) instead
    // of silently keeping results from the previous filter.
    if (searchState) {
      void runSearch(searchState.q, 1, {
        status: key === 'status' ? value : currentFilters.status,
        sort: key === 'sort' ? value : currentFilters.sort,
      });
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(searchDraft.trim(), 1);
  };

  const goToPage = (page: number) => {
    if (searchState) {
      void runSearch(searchState.q, page);
      return;
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set('page', String(page));
    router.push(`?${params.toString()}`);
  };

  const handleSelectAll = () => {
    if (selectedIds.size === displayedApplications.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(displayedApplications.map((app) => app.id)));
    }
  };

  const handleSelectOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const refreshAfterMutation = async () => {
    if (searchState) {
      await runSearch(searchState.q, searchState.page);
    } else {
      router.refresh();
    }
  };

  const performStatusUpdate = async (
    id: string,
    status: 'APPROVED' | 'DENIED'
  ) => {
    if (status === 'APPROVED') {
      const ticketTypeId = rowTicketTypeId[id] || defaultTicketTypeId;
      if (!ticketTypeId) {
        setError(
          'Pick a ticket type to approve this media application against'
        );
        return;
      }
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    // A transport-level failure (network drop, 500 from the Server Action
    // endpoint) rejects this promise rather than returning an error object,
    // and since this is invoked as `onConfirm={() => void
    // confirmPendingDecision()}` the rejection would otherwise become an
    // unhandled rejection: setIsLoading(false) never runs, every button
    // stays disabled, no error is shown, and reload is the only recovery
    // (Devin review finding — the same class of bug already fixed for
    // runSearch below, left unwrapped here).
    try {
      const result = await updateMediaRegistrationStatus(
        id,
        status,
        rowNotes[id] ?? null,
        status === 'APPROVED'
          ? rowTicketTypeId[id] || defaultTicketTypeId
          : undefined
      );

      if (result.success) {
        setSuccess(
          result.emailSent === false
            ? `Application ${status.toLowerCase()} — the notification email failed to send. The applicant was not notified; you may want to follow up.`
            : `Application ${status.toLowerCase()}`
        );
        await refreshAfterMutation();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      } else {
        setError(result.error || 'Failed to update status');
      }
    } catch {
      setError('Failed to update status. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const performBulk = async (status: 'APPROVED' | 'DENIED') => {
    if (selectedIds.size === 0) return;
    if (status === 'APPROVED' && !bulkTicketTypeId) {
      setError(
        'Pick a ticket type to approve these media applications against'
      );
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    // Same rejection-vs-error-object gap as performStatusUpdate above
    // (Devin review finding): a transport-level failure here would
    // otherwise leave every button disabled with no error shown.
    try {
      const idsToUpdate = Array.from(selectedIds);
      const result = await bulkUpdateMediaRegistrationStatus(
        idsToUpdate,
        status,
        null,
        status === 'APPROVED' ? bulkTicketTypeId : undefined
      );

      const updatedCount = result.updatedCount ?? 0;
      // Refresh whenever ANYTHING changed, not only on full-batch success — a
      // partial failure must not leave already-updated rows displayed as
      // stale, still-actionable SUBMITTED records (#791 round 2 MEDIUM
      // finding).
      if (updatedCount > 0) {
        await refreshAfterMutation();
      }
      // Reconcile the selection against what the server actually reports
      // changed, rather than assuming all-or-nothing.
      const succeededIds = new Set(result.succeededIds ?? []);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of succeededIds) next.delete(id);
        return next;
      });

      const message = buildBulkDecisionMessage(result, status);
      if (message.kind === 'success') {
        setSuccess(message.text);
      } else {
        setError(message.text);
      }
    } catch {
      setError('Failed to update applications. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const requestStatusUpdate = (id: string, status: 'APPROVED' | 'DENIED') => {
    setPendingDecision({ kind: 'single', id, status, count: 1 });
  };

  const requestBulk = (status: 'APPROVED' | 'DENIED') => {
    if (selectedIds.size === 0) return;
    setPendingDecision({ kind: 'bulk', status, count: selectedIds.size });
  };

  const copyResourcesLink = async (app: MediaRegistrationRow) => {
    if (!app.accessToken) return;
    const path = mediaResourcesPath(eventSlug, app.accessToken);
    const href =
      typeof window === 'undefined' ? path : `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(href);
      setCopiedId(app.id);
    } catch {
      setError('Could not copy the resources link.');
    }
  };

  const performRevoke = async (id: string) => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await revokeMediaRegistrationAccess(id);
      if (result.success) {
        setSuccess('Press-kit token revoked. The resources page now 404s.');
        await refreshAfterMutation();
      } else {
        setError(result.error || 'Failed to revoke access');
      }
    } catch {
      setError('Failed to revoke access. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const confirmPendingDecision = async () => {
    if (!pendingDecision) return;
    const decision = pendingDecision;
    setPendingDecision(null);
    if (decision.kind === 'revoke' && decision.id) {
      await performRevoke(decision.id);
      return;
    }
    if (decision.kind === 'single' && decision.id && decision.status) {
      await performStatusUpdate(decision.id, decision.status);
    } else if (decision.kind === 'bulk' && decision.status) {
      await performBulk(decision.status);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto">
        <header className="mb-8">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            {eventName}
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Media credentials
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Review press and media applications. Approving creates a comped
            registration on the chosen media ticket type and emails the
            journalist their press-kit link and check-in QR.
          </p>
        </header>

        <MediaKitPanel
          eventSlug={eventSlug}
          boilerplate={pressKitBoilerplate}
          files={pressKitFiles}
        />

        <div className="grid md:grid-cols-4 gap-4 mb-8">
          {[
            {
              label: 'Total',
              value: stats.total,
              color: 'bg-blue-50 dark:bg-blue-900/20',
            },
            {
              label: 'Submitted',
              value: stats.submitted,
              color: 'bg-yellow-50 dark:bg-yellow-900/20',
            },
            {
              label: 'Approved',
              value: stats.approved,
              color: 'bg-green-50 dark:bg-green-900/20',
            },
            {
              label: 'Denied',
              value: stats.denied,
              color: 'bg-red-50 dark:bg-red-900/20',
            },
          ].map((stat) => (
            <div
              key={stat.label}
              className={`${stat.color} rounded-lg p-6 border border-slate-200 dark:border-slate-700`}
            >
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-2">
                {stat.label}
              </p>
              <p className="text-3xl font-bold text-slate-900 dark:text-white">
                {stat.value}
              </p>
            </div>
          ))}
        </div>

        {error ? (
          <ErrorBanner
            message={error}
            onDismiss={() => setError(null)}
            className="mb-6 border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-900/20 dark:text-red-200"
          />
        ) : null}
        {success ? (
          <StatusBanner
            variant="success"
            message={success}
            onDismiss={() => setSuccess(null)}
            className="mb-6"
          />
        ) : null}
        {ticketTypes.length === 0 ? (
          <StatusBanner
            variant="info"
            message="No $0, comped ticket type exists for this event. Create one (isComped, price $0) before approving media applications."
            className="mb-6"
          />
        ) : null}

        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md p-6 mb-6 border border-slate-200 dark:border-slate-700">
          <div className="grid md:grid-cols-3 gap-4 mb-4">
            <div>
              <label
                htmlFor="media-filter-status"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white"
              >
                Status
                <FieldHelp fieldKey="media.filterStatus" label="Status" />
              </label>
              <select
                id="media-filter-status"
                value={currentFilters.status}
                onChange={(e) => handleFilterChange('status', e.target.value)}
                aria-describedby={fieldHelpDescribedById('media.filterStatus')}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="ALL">All statuses</option>
                <option value="SUBMITTED">Submitted</option>
                <option value="APPROVED">Approved</option>
                <option value="DENIED">Denied</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <form onSubmit={handleSearchSubmit}>
                <label
                  htmlFor="media-search"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white"
                >
                  Search
                  <FieldHelp fieldKey="media.search" label="Search" />
                </label>
                <div className="flex gap-2">
                  <input
                    id="media-search"
                    type="search"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder="Name, email, outlet, role…"
                    aria-describedby={fieldHelpDescribedById('media.search')}
                    className="flex-1 px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-900 dark:bg-slate-600 dark:hover:bg-slate-500 text-white text-sm font-medium rounded-lg"
                  >
                    Search
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="grid md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="media-sort"
                className="block text-sm font-medium text-slate-900 dark:text-white mb-2"
              >
                Sort by
              </label>
              <select
                id="media-sort"
                value={currentFilters.sort}
                onChange={(e) => handleFilterChange('sort', e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="createdAt_desc">Newest first</option>
                <option value="createdAt_asc">Oldest first</option>
                <option value="firstName_asc">Name (A–Z)</option>
                <option value="firstName_desc">Name (Z–A)</option>
                <option value="outlet_asc">Outlet (A–Z)</option>
              </select>
            </div>
          </div>

          {selectedIds.size > 0 ? (
            <div className="flex flex-wrap items-center gap-4 pt-4 mt-4 border-t border-slate-200 dark:border-slate-700">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {selectedIds.size} selected
              </p>
              <label
                htmlFor="media-bulk-ticket-type"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Ticket type
                <FieldHelp
                  fieldKey="media.bulkTicketType"
                  label="Ticket type"
                />
              </label>
              <select
                id="media-bulk-ticket-type"
                value={bulkTicketTypeId}
                onChange={(e) => setBulkTicketTypeId(e.target.value)}
                aria-describedby={fieldHelpDescribedById('media.bulkTicketType')}
                className="px-3 py-2 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="">Approve as… (media ticket type)</option>
                {ticketTypes.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.available <= 0}>
                    {t.name} ({t.available} left)
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => requestBulk('APPROVED')}
                disabled={isLoading}
                className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white text-sm font-medium rounded-lg transition-colors"
              >
                Approve selected
              </button>
              <button
                type="button"
                onClick={() => requestBulk('DENIED')}
                disabled={isLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white text-sm font-medium rounded-lg transition-colors"
              >
                Deny selected
              </button>
            </div>
          ) : null}
        </div>

        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md overflow-hidden border border-slate-200 dark:border-slate-700">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-100 dark:bg-slate-700 border-b border-slate-200 dark:border-slate-600">
                <tr>
                  <th className="px-6 py-3 text-left">
                    <input
                      type="checkbox"
                      checked={
                        selectedIds.size === displayedApplications.length &&
                        displayedApplications.length > 0
                      }
                      onChange={handleSelectAll}
                      className="rounded"
                      aria-label="Select all applications on this page"
                    />
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Name
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Email
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Outlet
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Role
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    <span className="inline-flex items-center gap-1.5">
                      Actions
                      {/* One shared hint for every row's review-notes input
                          below (all point their aria-describedby at the same
                          id) instead of one FieldHelp instance per row, which
                          rendered duplicate ids and a visually-hidden-but-
                          still-focusable button per row (#791 round 2
                          MEDIUM finding). */}
                      <FieldHelp
                        fieldKey="media.reviewNotes"
                        label="Review notes"
                      />
                      <FieldHelp
                        fieldKey="media.ticketType"
                        label="Ticket type"
                      />
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {displayedApplications.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-10">
                      <EmptyState
                        size="sm"
                        className="border-slate-300 bg-transparent dark:border-slate-600"
                        title={
                          stats.total === 0
                            ? 'No media applications yet'
                            : 'No applications match these filters'
                        }
                        description={
                          stats.total === 0
                            ? 'Applications appear here once people apply through the public media form.'
                            : 'Try a different status or search term.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  displayedApplications.map((app) => {
                    const isExpanded = expandedIds.has(app.id);
                    const detailId = `media-detail-panel-${app.id}`;
                    return (
                      <Fragment key={app.id}>
                        <tr
                          className={`hover:bg-slate-50 dark:hover:bg-slate-700/50 ${
                            isExpanded ? 'bg-slate-50 dark:bg-slate-700/30' : ''
                          }`}
                        >
                          <td className="px-6 py-4">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(app.id)}
                              onChange={() => handleSelectOne(app.id)}
                              className="rounded"
                              aria-label={`Select ${app.firstName} ${app.lastName}`}
                            />
                          </td>
                          <td className="px-6 py-4 text-sm font-medium text-slate-900 dark:text-white">
                            <button
                              type="button"
                              onClick={() => toggleExpanded(app.id)}
                              aria-expanded={isExpanded}
                              aria-controls={detailId}
                              className="inline-flex items-center gap-1.5 text-left hover:text-blue-600 dark:hover:text-blue-400"
                            >
                              {isExpanded ? (
                                <ChevronDown
                                  className="h-4 w-4 shrink-0"
                                  aria-hidden={true}
                                />
                              ) : (
                                <ChevronRight
                                  className="h-4 w-4 shrink-0"
                                  aria-hidden={true}
                                />
                              )}
                              <span>
                                {app.firstName} {app.lastName}
                              </span>
                            </button>
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.email}
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.outlet}
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.roleTitle}
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${STATUS_COLORS[app.status]}`}
                            >
                              {app.status}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            {app.status === 'SUBMITTED' ? (
                              <div className="flex flex-col gap-2 min-w-[10rem]">
                                <label className="sr-only" htmlFor={`notes-${app.id}`}>
                                  Review notes
                                </label>
                                <input
                                  id={`notes-${app.id}`}
                                  type="text"
                                  placeholder="Optional notes"
                                  value={rowNotes[app.id] ?? ''}
                                  onChange={(e) =>
                                    setRowNotes((prev) => ({
                                      ...prev,
                                      [app.id]: e.target.value,
                                    }))
                                  }
                                  aria-describedby={fieldHelpDescribedById(
                                    'media.reviewNotes'
                                  )}
                                  className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                                />
                                <label
                                  className="sr-only"
                                  htmlFor={`ticket-type-${app.id}`}
                                >
                                  Ticket type
                                </label>
                                <select
                                  id={`ticket-type-${app.id}`}
                                  value={
                                    rowTicketTypeId[app.id] ??
                                    defaultTicketTypeId
                                  }
                                  onChange={(e) =>
                                    setRowTicketTypeId((prev) => ({
                                      ...prev,
                                      [app.id]: e.target.value,
                                    }))
                                  }
                                  aria-describedby={fieldHelpDescribedById(
                                    'media.ticketType'
                                  )}
                                  className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                                >
                                  <option value="">Select ticket type…</option>
                                  {ticketTypes.map((t) => (
                                    <option
                                      key={t.id}
                                      value={t.id}
                                      disabled={t.available <= 0}
                                    >
                                      {t.name} ({t.available} left)
                                    </option>
                                  ))}
                                </select>
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    disabled={isLoading}
                                    onClick={() =>
                                      requestStatusUpdate(app.id, 'APPROVED')
                                    }
                                    className="px-2 py-1 text-xs font-medium rounded bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isLoading}
                                    onClick={() =>
                                      requestStatusUpdate(app.id, 'DENIED')
                                    }
                                    className="px-2 py-1 text-xs font-medium rounded bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white"
                                  >
                                    Deny
                                  </button>
                                </div>
                              </div>
                            ) : app.status === 'APPROVED' ? (
                              <div className="flex flex-col gap-2 min-w-[10rem]">
                                {app.revokedAt ? (
                                  <span className="text-xs font-medium text-red-700 dark:text-red-300">
                                    Token revoked
                                  </span>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isLoading || !app.accessToken}
                                      onClick={() => void copyResourcesLink(app)}
                                      className="px-2 py-1 text-xs font-medium rounded border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-700 dark:text-white"
                                    >
                                      {copiedId === app.id
                                        ? 'Link copied'
                                        : 'Copy resources link'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isLoading}
                                      onClick={() =>
                                        setPendingDecision({
                                          kind: 'revoke',
                                          id: app.id,
                                          count: 1,
                                        })
                                      }
                                      className="px-2 py-1 text-xs font-medium rounded bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white"
                                    >
                                      Revoke token
                                    </button>
                                  </>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                —
                              </span>
                            )}
                          </td>
                        </tr>
                        {isExpanded ? (
                          <tr id={detailId}>
                            <td
                              colSpan={7}
                              className="px-6 py-4 bg-slate-50 dark:bg-slate-900/40 border-t border-slate-200 dark:border-slate-700"
                            >
                              <MediaRegistrationDetail app={app} />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between px-6 py-4 border-t border-slate-200 dark:border-slate-700">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Page {displayedCurrentPage} of {totalPages} ({displayedTotalCount} total)
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={displayedCurrentPage <= 1}
                  onClick={() => goToPage(displayedCurrentPage - 1)}
                  className="px-3 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded-lg disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={displayedCurrentPage >= totalPages}
                  onClick={() => goToPage(displayedCurrentPage + 1)}
                  className="px-3 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded-lg disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={pendingDecision !== null}
        title={
          pendingDecision
            ? pendingDecision.kind === 'revoke'
              ? 'Revoke this press-kit token?'
              : pendingDecision.count > 1
                ? `${pendingDecision.status === 'APPROVED' ? 'Approve' : 'Deny'} ${pendingDecision.count} applications?`
                : `${pendingDecision.status === 'APPROVED' ? 'Approve' : 'Deny'} this application?`
            : ''
        }
        description={
          pendingDecision
            ? pendingDecision.kind === 'revoke'
              ? 'The journalist will immediately get a not-found page. This cannot be undone from here.'
              : `This ${pendingDecision.count > 1 ? 'decision applies to every selected application and is' : 'decision is'} terminal — it cannot be changed afterward, and each applicant will receive a notification email.`
            : ''
        }
        // Neither approve/deny is a delete — ConfirmDialog's "Delete" label
        // only fits isDangerous's red/destructive styling, which doesn't
        // describe an approval. Keep the shared component's default
        // "Confirm" wording for both outcomes; the terminal/email warning
        // is carried in the description text above instead.
        isDangerous={pendingDecision?.kind === 'revoke'}
        confirmLabel={pendingDecision?.kind === 'revoke' ? 'Revoke' : undefined}
        onConfirm={() => void confirmPendingDecision()}
        onCancel={() => setPendingDecision(null)}
      />
    </div>
  );
}
