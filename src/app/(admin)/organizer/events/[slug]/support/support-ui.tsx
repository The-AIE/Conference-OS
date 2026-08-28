/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { SupportCasePriority } from '@prisma/client';
import Link from 'next/link';
import type { SupportListState } from '@/lib/support/queue-query';
import { supportListHref } from '@/lib/support/queue-query';
import type {
  SupportHighPriorityCase,
  SupportQueueSummary,
} from '@/lib/support/queue-summary';

const PRIORITY_BADGE_CLASSES: Record<SupportCasePriority, string> = {
  LOW: 'bg-gray-700 text-gray-200',
  NORMAL: 'bg-blue-900/60 text-blue-100',
  HIGH: 'bg-amber-900/70 text-amber-100',
  URGENT: 'bg-red-900/70 text-red-100',
};

export function SupportPriorityBadge({
  priority,
}: {
  priority: SupportCasePriority;
}) {
  return (
    <span
      data-support-priority={priority}
      className={`inline-flex rounded px-2 py-0.5 text-xs font-semibold ${PRIORITY_BADGE_CLASSES[priority]}`}
    >
      {priority}
    </span>
  );
}

function formatSla(caseRow: SupportHighPriorityCase): string {
  if (caseRow.breached) return 'SLA breached';
  if (caseRow.status === 'PENDING') return 'SLA paused';
  if (!caseRow.slaDueAt) return 'No active SLA';
  return `Due ${caseRow.slaDueAt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

export function SupportQueueOverviewPanel({
  slug,
  queues,
  highPriorityCases,
  state,
}: {
  slug: string;
  queues: SupportQueueSummary[];
  highPriorityCases: SupportHighPriorityCase[];
  state: SupportListState;
}) {
  const highPriorityHref = supportListHref(slug, state, {
    queue: 'all',
    status: 'open',
    assignee: 'all',
    tag: '',
    snoozed: 'all',
    priority: 'HIGH_OR_URGENT',
    sla: 'all',
    sort: 'priority',
    dir: 'desc',
  });

  return (
    <>
      <section
        aria-labelledby="high-priority-heading"
        className="mb-8 rounded-lg border border-amber-800/70 bg-amber-950/20"
      >
        <div className="flex items-center justify-between gap-3 border-b border-amber-900/50 px-4 py-3">
          <h2 id="high-priority-heading" className="text-lg font-semibold">
            High Priority
          </h2>
          <Link
            href={highPriorityHref}
            className="text-sm font-medium text-amber-300 hover:text-amber-200"
          >
            View HIGH + URGENT cases →
          </Link>
        </div>
        {highPriorityCases.length === 0 ? (
          <p className="px-4 py-5 text-sm text-gray-400">
            No open HIGH or URGENT cases.
          </p>
        ) : (
          <ul className="divide-y divide-amber-900/40">
            {highPriorityCases.map((caseRow) => (
              <li key={caseRow.id}>
                <Link
                  href={`/organizer/events/${slug}/support/cases/${caseRow.id}`}
                  className="grid gap-2 px-4 py-3 hover:bg-amber-950/30 sm:grid-cols-[auto_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center"
                >
                  <span className="font-mono text-xs text-blue-300">
                    [CASE-{caseRow.number}]
                  </span>
                  <span className="min-w-0 truncate text-sm text-white">
                    {caseRow.subject}
                  </span>
                  <span className="truncate text-sm text-gray-300">
                    {caseRow.queueName}
                  </span>
                  <span className="truncate text-sm text-gray-400">
                    {caseRow.fromName || caseRow.fromEmail}
                  </span>
                  <span className="flex items-center gap-2 sm:justify-end">
                    <SupportPriorityBadge priority={caseRow.priority} />
                    <span
                      className={
                        caseRow.breached
                          ? 'whitespace-nowrap text-xs font-medium text-red-300'
                          : 'whitespace-nowrap text-xs text-gray-400'
                      }
                    >
                      {formatSla(caseRow)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="queues-heading" className="mb-8">
        <h2 id="queues-heading" className="mb-3 text-lg font-semibold">
          Queues
        </h2>
        {queues.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-6 text-center text-gray-400">
            No queues yet. Open Settings to seed Sponsors, Tickets, Partners,
            General, and Speakers.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <div className="grid min-w-[46rem] grid-cols-[minmax(12rem,2fr)_repeat(4,minmax(7rem,1fr))] gap-3 bg-gray-800 px-4 py-2 text-xs font-medium uppercase tracking-wide text-gray-400">
              <span>Queue</span>
              <span>Open</span>
              <span>Unassigned</span>
              <span>High / urgent</span>
              <span>SLA breached</span>
            </div>
            <ul
              data-support-queue-layout="line-list"
              className="min-w-[46rem] divide-y divide-gray-800"
            >
              {queues.map((queue) => {
                const active =
                  state.queue === queue.slug || state.queue === queue.id;
                return (
                  <li key={queue.id}>
                    <Link
                      href={supportListHref(slug, state, {
                        queue: queue.slug,
                      })}
                      aria-current={active ? 'true' : undefined}
                      className={
                        active
                          ? 'grid grid-cols-[minmax(12rem,2fr)_repeat(4,minmax(7rem,1fr))] gap-3 bg-blue-950/40 px-4 py-3 hover:bg-blue-950/60'
                          : 'grid grid-cols-[minmax(12rem,2fr)_repeat(4,minmax(7rem,1fr))] gap-3 bg-gray-950/40 px-4 py-3 hover:bg-gray-900/80'
                      }
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-white">
                          {queue.name}
                        </span>
                        <span className="block truncate text-xs text-gray-500">
                          {queue.inboundAddress ?? 'No inbound address'}
                          {queue.isDefault ? ' · default' : ''}
                        </span>
                      </span>
                      <span>
                        <span className="sr-only">Open cases: </span>
                        {queue.openCount}
                      </span>
                      <span>
                        <span className="sr-only">Unassigned open cases: </span>
                        {queue.unassignedCount}
                      </span>
                      <span>
                        <span className="sr-only">
                          High or urgent open cases:{' '}
                        </span>
                        {queue.highUrgentCount}
                      </span>
                      <span
                        className={
                          queue.breachedCount > 0
                            ? 'font-semibold text-red-300'
                            : 'text-gray-400'
                        }
                      >
                        <span className="sr-only">SLA-breached cases: </span>
                        {queue.breachedCount}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {state.queue !== 'all' ? (
          <p className="mt-2 text-sm text-gray-400">
            Filtering by queue.{' '}
            <Link
              href={supportListHref(slug, state, { queue: 'all' })}
              className="text-blue-400 hover:text-blue-300"
            >
              Show all queues
            </Link>
          </p>
        ) : null}
      </section>
    </>
  );
}

export function SupportFilteredEmptyState({
  filters,
}: {
  filters: string[];
}) {
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-950/60 p-8 text-center text-gray-400">
      <p className="text-base text-gray-200">No cases match the active filters</p>
      <p className="mt-2 text-sm">{filters.join(' · ')}</p>
    </div>
  );
}
