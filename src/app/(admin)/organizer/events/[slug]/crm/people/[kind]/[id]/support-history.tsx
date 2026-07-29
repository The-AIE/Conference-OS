/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import type { CrmSupportHistory } from '@/lib/support/crm-history';

function statusClass(status: string): string {
  switch (status) {
    case 'OPEN':
      return 'bg-emerald-900/50 text-emerald-200';
    case 'PENDING':
      return 'bg-amber-900/50 text-amber-200';
    case 'RESOLVED':
      return 'bg-blue-900/40 text-blue-200';
    case 'CLOSED':
      return 'bg-gray-700 text-gray-300';
    default:
      return 'bg-gray-700 text-gray-300';
  }
}

function isOpenStatus(status: string): boolean {
  return status === 'OPEN' || status === 'PENDING';
}

function shortAssignee(clerkId: string | null): string {
  if (!clerkId) return '—';
  // Clerk ids are long; show a short stable suffix for list scan.
  return clerkId.length > 12 ? `…${clerkId.slice(-8)}` : clerkId;
}

export default function CrmSupportHistorySection({
  slug,
  history,
  memberLabels,
}: {
  slug: string;
  history: CrmSupportHistory;
  /** Optional clerkId → display label (email) for assignee column. */
  memberLabels?: Record<string, string>;
}) {
  const { cases, openCount, totalCount, truncated } = history;

  return (
    <section
      className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      aria-labelledby="crm-support-history-heading"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="crm-support-history-heading" className="text-lg font-semibold">
          Support history
        </h2>
        <p className="text-sm text-gray-400">
          <span className="font-medium text-emerald-300">{openCount} open</span>
          <span className="text-gray-600"> · </span>
          <span>{totalCount} total</span>
        </p>
      </div>

      {cases.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">
          No support cases for this contact yet.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="py-2 pr-3 font-medium">Case</th>
                <th className="py-2 pr-3 font-medium">Subject</th>
                <th className="py-2 pr-3 font-medium">Queue</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 font-medium">Priority</th>
                <th className="py-2 pr-3 font-medium">Assignee</th>
                <th className="py-2 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {cases.map((c) => (
                <tr
                  key={c.id}
                  className={
                    isOpenStatus(c.status)
                      ? 'bg-emerald-950/20'
                      : undefined
                  }
                >
                  <td className="py-2 pr-3">
                    <Link
                      href={`/organizer/events/${slug}/support/cases/${c.id}`}
                      className="font-medium text-blue-400 hover:text-blue-300"
                    >
                      [CASE-{c.number}]
                    </Link>
                  </td>
                  <td className="max-w-xs truncate py-2 pr-3 text-gray-200">
                    {c.subject}
                  </td>
                  <td className="py-2 pr-3 text-gray-400">{c.queueName}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded px-2 py-0.5 text-xs ${statusClass(c.status)}`}
                    >
                      {c.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3 text-gray-400">{c.priority}</td>
                  <td
                    className="max-w-[10rem] truncate py-2 pr-3 text-gray-400"
                    title={c.assigneeClerkId ?? undefined}
                  >
                    {c.assigneeClerkId
                      ? (memberLabels?.[c.assigneeClerkId] ??
                        shortAssignee(c.assigneeClerkId))
                      : '—'}
                  </td>
                  <td className="py-2 text-gray-500">
                    {c.updatedAt.toLocaleString(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {truncated ? (
            <p className="mt-2 text-xs text-gray-500">
              Showing the {cases.length} most recent cases of {totalCount}.
              Open the Support desk for the full queue.
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
