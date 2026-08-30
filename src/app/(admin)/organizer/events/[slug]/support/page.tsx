/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { createLogger } from "@/lib/logger";
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCurrentSubject, requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { PRESENCE_STALE_MS } from '@/lib/support/presence';
import { loadCsatRollup } from '@/lib/support/csat';
import {
  describeSupportListFilters,
  hasActiveSupportListFilters,
  normalizeSupportListQueryValue,
  resolveSupportListState,
  supportListHref,
  supportListSearchParams,
  toggleSortHref,
  type SupportListQueryParams,
} from '@/lib/support/queue-query';
import { loadSupportCaseList } from '@/lib/support/case-list-query';
import { loadSupportQueueOverview } from '@/lib/support/queue-summary';
import { ensureDefaultSupportQueues } from '@/lib/support/queues';
import { SUPPORT_CASE_STATUS_LABELS, type SupportCaseStatusValue } from '@/lib/support/status';
import SupportNav from './support-nav';
import SupportQueueToolbar from './queue-toolbar';
import { SupportFilteredEmptyState, SupportPriorityBadge, SupportQueueOverviewPanel } from './support-ui';

const log = createLogger("slug-support-page");

interface SupportPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SupportListQueryParams>;
}

/** Cap list fetch so a large shared-view set cannot unbounded-load the desk. */
export const SUPPORT_SAVED_VIEW_FETCH_LIMIT = 50;

const SAVED_VIEW_FILTER_KEYS = [
  'queue',
  'status',
  'assignee',
  'tag',
  'snoozed',
  'priority',
  'sla',
] as const;

export type SupportSavedViewFilters = {
  queue?: string;
  status?: string;
  assignee?: string;
  tag?: string;
  snoozed?: string;
  priority?: string;
  sla?: string;
};

export type SupportSavedViewSort = {
  field?: string;
  dir?: string;
};

/**
 * Runtime shape-check for SupportSavedView.filtersJson before any field is
 * applied as a filter string (avoids e.g. `{ tag: {} }` → `.toLowerCase()` 500).
 * Returns null when the payload is not a plain object of optional string fields.
 */
export function parseSupportSavedViewFilters(
  raw: unknown,
): SupportSavedViewFilters | null {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: SupportSavedViewFilters = {};
  for (const key of SAVED_VIEW_FILTER_KEYS) {
    if (!(key in obj) || obj[key] == null) continue;
    if (typeof obj[key] !== 'string') return null;
    out[key] = obj[key];
  }
  return out;
}

/**
 * Runtime shape-check for SupportSavedView.sortJson.
 * Returns null when the payload is not a plain object with optional string field/dir.
 */
export function parseSupportSavedViewSort(
  raw: unknown,
): SupportSavedViewSort | null {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: SupportSavedViewSort = {};
  if ('field' in obj && obj.field != null) {
    if (typeof obj.field !== 'string') return null;
    out.field = obj.field;
  }
  if ('dir' in obj && obj.dir != null) {
    if (typeof obj.dir !== 'string') return null;
    out.dir = obj.dir;
  }
  return out;
}

function formatRelative(date: Date): string {
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default async function SupportDeskPage({
  params,
  searchParams,
}: SupportPageProps) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const gate = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  await ensureDefaultSupportQueues(event.id, { eventSlug: event.slug });

  // Apply saved view if requested
  let currentViewId: string | null =
    normalizeSupportListQueryValue(query.view)?.trim() || null;
  let savedViewFilters: SupportSavedViewFilters = {};
  let savedViewSort: SupportSavedViewSort = {};
  let clerkUserId: string | null = null;
  try {
    clerkUserId = await getCurrentSubject();
  } catch {
    clerkUserId = null;
  }

  const savedViews = await prisma.supportSavedView.findMany({
    where: {
      eventId: event.id,
      OR: [
        ...(clerkUserId ? [{ ownerClerkId: clerkUserId }] : []),
        { shared: true },
      ],
    },
    orderBy: { name: 'asc' },
    take: SUPPORT_SAVED_VIEW_FETCH_LIMIT,
    select: {
      id: true,
      name: true,
      shared: true,
      filtersJson: true,
      sortJson: true,
      ownerClerkId: true,
    },
  });

  if (currentViewId) {
    const view = savedViews.find((v) => v.id === currentViewId);
    if (view) {
      const f = parseSupportSavedViewFilters(view.filtersJson);
      const s = parseSupportSavedViewSort(view.sortJson);
      if (f === null || s === null) {
        // Malformed shared/owner view must not 500 the desk — skip it.
        log.warn('[support] ignoring malformed saved view filtersJson/sortJson', { arg0: { viewId: view.id, eventId: event.id } });
        currentViewId = null;
      } else {
        savedViewFilters = f;
        savedViewSort = s;
      }
    } else {
      currentViewId = null;
    }
  }

  const state = resolveSupportListState(
    query,
    savedViewFilters,
    savedViewSort,
  );
  const now = new Date();
  const membersPromise = prisma.eventMember.findMany({
    where: { eventId: event.id, status: 'ACTIVE', userId: { not: null } },
    orderBy: { email: 'asc' },
    select: { userId: true, email: true, role: true },
  });
  const totalCasesPromise = prisma.supportCase.count({
    where: { eventId: event.id },
  });
  const csatRollupPromise = loadCsatRollup(event.id);
  const [overview, members, totalCases, csatRollup] = await Promise.all([
    loadSupportQueueOverview(event.id, now),
    membersPromise,
    totalCasesPromise,
    csatRollupPromise,
  ]);
  const queues = overview.queues;
  const selectedQueue = queues.find(
    (queue) => queue.slug === state.queue || queue.id === state.queue,
  );

  const queueFilterUnresolved = state.queue !== 'all' && !selectedQueue;
  const cases = queueFilterUnresolved
    ? []
    : await loadSupportCaseList({
        eventId: event.id,
        queueId: selectedQueue?.id,
        state,
        now,
      });
  const totalOpen = queues.reduce((sum, queue) => sum + queue.openCount, 0);
  const {
    queue: queueFilter,
    status: statusFilter,
    assignee: assigneeFilter,
    tag: tagFilter,
    snoozed: snoozedFilter,
    priority: priorityFilter,
    sla: slaFilter,
    sort: sortField,
    dir: sortDir,
  } = state;

  // suppress unused if demo-only
  void gate;

  const memberByUserId = new Map(
    members
      .filter((m): m is typeof m & { userId: string } => Boolean(m.userId))
      .map((m) => [m.userId, m])
  );

  const hasNonDefaultFilters = hasActiveSupportListFilters(state);
  const activeFilterLabels = describeSupportListFilters(state, {
    queue:
      state.queue === 'all' ? undefined : (selectedQueue?.name ?? state.queue),
    assignee:
      assigneeFilter !== 'all' && assigneeFilter !== 'unassigned'
        ? memberByUserId.get(assigneeFilter)?.email
        : undefined,
  });

  // #894 subtle presence: case ids with a fresh viewer (any clerk)
  const caseIds = cases.map((c) => c.id);
  const presenceCutoff = new Date(now.getTime() - PRESENCE_STALE_MS);
  const activeViewers =
    caseIds.length === 0
      ? []
      : await prisma.supportCaseViewer.findMany({
          where: {
            caseId: { in: caseIds },
            lastSeenAt: { gte: presenceCutoff },
          },
          select: { caseId: true, isReplying: true },
        });
  const presenceByCase = new Map<string, { viewing: boolean; replying: boolean }>();
  for (const v of activeViewers) {
    const cur = presenceByCase.get(v.caseId) ?? {
      viewing: false,
      replying: false,
    };
    cur.viewing = true;
    if (v.isReplying) cur.replying = true;
    presenceByCase.set(v.caseId, cur);
  }

  const inboundHint =
    queues.find((q) => q.inboundAddress)?.inboundAddress ??
    'sponsors@support.your-domain…';

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">Support desk</h1>
          <p className="text-gray-400">
            {event.name} — email cases (SupportCase), not ticket orders. Open:{' '}
            <span className="font-medium text-white">{totalOpen}</span>
            {' · '}
            <Link
              href="/organizer/support/sponsors"
              className="text-blue-400 hover:text-blue-300"
            >
              All events — Sponsors
            </Link>
          </p>
        </header>
        <SupportNav slug={event.slug} active="queues" />

        {csatRollup.byQueue.some((r) => r.totalResolved > 0) ? (
          <section
            aria-labelledby="csat-heading"
            className="mb-8 rounded-lg border border-gray-700 bg-gray-950/40 p-4"
          >
            <h2 id="csat-heading" className="text-lg font-semibold">
              CSAT rollup
            </h2>
            <p className="mt-1 text-sm text-gray-400">
              Average score (3=great, 1=bad) and response rate among CSAT emails
              sent. Enable per queue in Settings (default off).
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="text-sm font-medium text-gray-300">By queue</h3>
                <ul className="mt-2 space-y-1 text-sm">
                  {csatRollup.byQueue.map((r) => (
                    <li key={r.key} className="flex justify-between gap-2">
                      <span className="text-gray-200">{r.label}</span>
                      <span className="text-gray-400">
                        {r.averageScore != null
                          ? r.averageScore.toFixed(2)
                          : '—'}{' '}
                        avg · {(r.responseRate * 100).toFixed(0)}% (
                        {r.responses}/{r.totalResolved})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-medium text-gray-300">
                  By assignee
                </h3>
                <ul className="mt-2 space-y-1 text-sm">
                  {csatRollup.byAssignee.map((r) => (
                    <li key={r.key} className="flex justify-between gap-2">
                      <span className="truncate text-gray-200">
                        {r.key === 'unassigned'
                          ? 'Unassigned'
                          : (memberByUserId.get(r.key)?.email ?? r.label)}
                      </span>
                      <span className="shrink-0 text-gray-400">
                        {r.averageScore != null
                          ? r.averageScore.toFixed(2)
                          : '—'}{' '}
                        · {(r.responseRate * 100).toFixed(0)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        ) : null}

        <SupportQueueOverviewPanel
          slug={event.slug}
          queues={queues}
          highPriorityCases={overview.highPriorityCases}
          state={state}
        />

        <section aria-labelledby="cases-heading">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <h2 id="cases-heading" className="text-lg font-semibold">
              Cases
            </h2>
            <SupportQueueToolbar
              slug={event.slug}
              queueFilter={queueFilter}
              statusFilter={statusFilter}
              assigneeFilter={assigneeFilter}
              tagFilter={tagFilter}
              snoozedFilter={snoozedFilter}
              priorityFilter={priorityFilter}
              slaFilter={slaFilter}
              sortField={sortField}
              sortDir={sortDir}
              members={members
                .filter(
                  (m): m is typeof m & { userId: string } => Boolean(m.userId),
                )
                .map((m) => ({ userId: m.userId, email: m.email, role: m.role }))}
              savedViews={savedViews.map((v) => ({
                id: v.id,
                name: v.name,
                shared: v.shared,
              }))}
              currentViewId={currentViewId}
            />
          </div>

          {cases.length === 0 && (totalCases > 0 || hasNonDefaultFilters) ? (
            <SupportFilteredEmptyState filters={activeFilterLabels} />
          ) : cases.length === 0 ? (
            <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-8 text-center text-gray-400">
              <p className="text-base text-gray-300">No cases yet</p>
              <p className="mt-2 text-sm">
                Email{' '}
                <span className="font-mono text-gray-200">{inboundHint}</span>{' '}
                (or another queue address from Settings) to see one land here.
                Inbound is handled by the Resend webhook from #877.
              </p>
              <p className="mt-3">
                <Link
                  href={`/organizer/events/${event.slug}/support/settings`}
                  className="text-sm font-medium text-blue-400 hover:text-blue-300"
                >
                  Configure queues &amp; routing →
                </Link>
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-700">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-gray-800 text-gray-300">
                  <tr>
                    {(() => {
                      const base = `/organizer/events/${event.slug}/support`;
                      const params = supportListSearchParams(state);
                      const sortLink = (field: typeof sortField, label: string) => {
                        const href = toggleSortHref({
                          base,
                          params,
                          field,
                          currentField: sortField,
                          currentDir: sortDir,
                        });
                        const active = sortField === field;
                        return (
                          <th scope="col" className="px-4 py-3 font-medium">
                            <Link
                              href={href}
                              className="inline-flex items-center gap-1 hover:text-white"
                            >
                              {label}
                              {active ? (
                                <span aria-hidden className="text-blue-300">
                                  {sortDir === 'asc' ? '↑' : '↓'}
                                </span>
                              ) : null}
                            </Link>
                          </th>
                        );
                      };
                      return (
                        <>
                          {sortLink('number', 'Case')}
                          {sortLink('subject', 'Subject')}
                          {sortLink('fromEmail', 'From')}
                          <th scope="col" className="px-4 py-3 font-medium">
                            Queue
                          </th>
                          {sortLink('status', 'Status')}
                          {sortLink('priority', 'Priority')}
                          <th scope="col" className="px-4 py-3 font-medium">
                            Tags
                          </th>
                          {sortLink('assigneeClerkId', 'Assignee')}
                          {sortLink('updatedAt', 'Updated')}
                        </>
                      );
                    })()}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {cases.map((c) => {
                    const assignee = c.assigneeClerkId
                      ? memberByUserId.get(c.assigneeClerkId)
                      : null;
                    return (
                      <tr
                        key={c.id}
                        className="bg-gray-950/40 hover:bg-gray-900/80"
                      >
                        <td className="px-4 py-3 font-mono text-xs text-blue-300">
                          <span className="inline-flex items-center gap-1.5">
                            {(() => {
                              const p = presenceByCase.get(c.id);
                              if (!p) return null;
                              return (
                                <span
                                  className={
                                    p.replying
                                      ? 'inline-block h-2 w-2 rounded-full bg-amber-400'
                                      : 'inline-block h-2 w-2 rounded-full bg-sky-400'
                                  }
                                  title={
                                    p.replying
                                      ? 'Someone is replying'
                                      : 'Someone is viewing'
                                  }
                                  aria-label={
                                    p.replying
                                      ? 'Someone is replying on this case'
                                      : 'Someone is viewing this case'
                                  }
                                />
                              );
                            })()}
                            <Link
                              href={`/organizer/events/${event.slug}/support/cases/${c.id}`}
                              className="hover:underline"
                            >
                              [CASE-{c.number}]
                            </Link>
                            <span className="text-gray-500">
                              · {c._count.messages}
                            </span>
                          </span>
                        </td>
                        <td className="max-w-xs truncate px-4 py-3">
                          <Link
                            href={`/organizer/events/${event.slug}/support/cases/${c.id}`}
                            className="text-white hover:text-blue-300"
                          >
                            {c.subject}
                          </Link>
                        </td>
                        <td className="px-4 py-3 text-gray-300">
                          <span className="block truncate">
                            {c.fromName || c.fromEmail}
                          </span>
                          {c.fromName ? (
                            <span className="block truncate text-xs text-gray-500">
                              {c.fromEmail}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-gray-300">
                          {c.queue.name}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={
                              c.status === 'OPEN'
                                ? 'rounded bg-emerald-900/60 px-2 py-0.5 text-xs text-emerald-100'
                                : c.status === 'PENDING'
                                  ? 'rounded bg-amber-900/60 px-2 py-0.5 text-xs text-amber-100'
                                  : c.status === 'RESOLVED'
                                    ? 'rounded bg-blue-900/60 px-2 py-0.5 text-xs text-blue-100'
                                    : 'rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-200'
                            }
                          >
                            {SUPPORT_CASE_STATUS_LABELS[
                              c.status as SupportCaseStatusValue
                            ] ?? c.status}
                          </span>
                          {c.snoozedUntil && c.snoozedUntil > now ? (
                            <span className="ml-1 text-xs text-violet-300">
                              snoozed
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <SupportPriorityBadge priority={c.priority} />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex max-w-[10rem] flex-wrap gap-1">
                            {c.tags.length === 0 ? (
                              <span className="text-gray-600">—</span>
                            ) : (
                              c.tags.map((tag) => (
                                <Link
                                  key={tag}
                                  href={supportListHref(event.slug, state, {
                                    tag,
                                  })}
                                  className="rounded bg-indigo-900/50 px-1.5 py-0.5 text-[10px] text-indigo-100 hover:bg-indigo-800/60"
                                >
                                  {tag}
                                </Link>
                              ))
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-gray-400">
                          {assignee?.email ?? '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-gray-400">
                          <time dateTime={c.updatedAt.toISOString()}>
                            {formatRelative(c.updatedAt)}
                          </time>
                          {!c.firstResponseAt &&
                          (c.status === 'OPEN' || c.status === 'PENDING') ? (
                            <span className="ml-1 text-xs text-amber-400">
                              needs reply
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
