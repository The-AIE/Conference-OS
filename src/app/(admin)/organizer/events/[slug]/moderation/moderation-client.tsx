'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import type { MessageReportActionTaken } from '@/lib/message-safety';
import { resolvePeerMessageReportAction } from './actions';

export type ModerationReportRow = {
  id: string;
  status: 'OPEN' | 'DISMISSED' | 'ACTIONED';
  reason: string | null;
  actionTaken: string | null;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  message: {
    id: string;
    body: string;
    status: string;
    createdAt: string;
    fromRegistrationId: string;
    toRegistrationId: string;
  };
  reporter: {
    id: string;
    firstName: string;
    lastName: string;
    organization: string | null;
  };
  reported: {
    id: string;
    firstName: string;
    lastName: string;
    organization: string | null;
    peerMessagingDisabled: boolean;
  };
};

type Filter = 'OPEN' | 'ALL' | 'DISMISSED' | 'ACTIONED';

function nameOf(p: { firstName: string; lastName: string }) {
  return `${p.firstName} ${p.lastName}`.trim() || 'Attendee';
}

const ACTIONS: Array<{
  action: MessageReportActionTaken;
  label: string;
  description: string;
}> = [
  {
    action: 'DISMISS',
    label: 'Dismiss',
    description: 'No action needed; close the report.',
  },
  {
    action: 'WARN',
    label: 'Warn flag',
    description: 'Mark as warned (audit only; messaging stays on).',
  },
  {
    action: 'DISABLE_SENDER',
    label: 'Disable sender',
    description: 'Block the sender from peer messaging at this event.',
  },
  {
    action: 'REMOVE_MESSAGE',
    label: 'Remove message',
    description: 'Hide the message from the recipient inbox.',
  },
];

export function ModerationClient({
  event,
  reports: initialReports,
  dailyLimit,
}: {
  event: { id: string; name: string; slug: string };
  reports: ModerationReportRow[];
  dailyLimit: number;
}) {
  const router = useRouter();
  const [reports, setReports] = useState(initialReports);
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [pending, startTransition] = useTransition();
  const [noteById, setNoteById] = useState<Record<string, string>>({});

  const filtered = useMemo(() => {
    if (filter === 'ALL') return reports;
    return reports.filter((r) => r.status === filter);
  }, [reports, filter]);

  const openCount = reports.filter((r) => r.status === 'OPEN').length;

  function runAction(reportId: string, action: MessageReportActionTaken) {
    startTransition(async () => {
      const result = await resolvePeerMessageReportAction({
        eventSlug: event.slug,
        reportId,
        action,
        resolutionNote: noteById[reportId] ?? null,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Report ${action.toLowerCase().replace(/_/g, ' ')}`);
      setReports((prev) =>
        prev.map((r) =>
          r.id === reportId
            ? {
                ...r,
                status: result.status as ModerationReportRow['status'],
                actionTaken: result.action,
                resolvedAt: new Date().toISOString(),
                reported:
                  action === 'DISABLE_SENDER'
                    ? { ...r.reported, peerMessagingDisabled: true }
                    : r.reported,
                message:
                  action === 'REMOVE_MESSAGE'
                    ? { ...r.message, status: 'BLOCKED' }
                    : r.message,
              }
            : r
        )
      );
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">
          Message moderation
        </h1>
        <p className="text-sm text-gray-600">
          Peer-message reports for <strong>{event.name}</strong>. Content
          language is auto-gated on send; this queue handles interpersonal
          reports (block/report rails).
        </p>
        <p className="text-xs text-gray-500">
          Open reports: {openCount} · Daily peer-message cap: {dailyLimit} per
          sender (UTC day)
        </p>
      </header>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter reports">
        {(['OPEN', 'ACTIONED', 'DISMISSED', 'ALL'] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            onClick={() => setFilter(f)}
            className={
              filter === f
                ? 'rounded-full bg-nebula-500 px-3 py-1 text-xs font-semibold text-white'
                : 'rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50'
            }
          >
            {f === 'ALL' ? 'All' : f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-600">
          No reports in this view.
        </div>
      ) : (
        <ul className="space-y-4">
          {filtered.map((report) => (
            <li
              key={report.id}
              className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-gray-900">
                    {nameOf(report.reported)}
                    <span className="font-normal text-gray-500">
                      {' '}
                      reported by {nameOf(report.reporter)}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {new Date(report.createdAt).toLocaleString()} · status{' '}
                    <span className="font-medium">{report.status}</span>
                    {report.actionTaken
                      ? ` · action ${report.actionTaken}`
                      : ''}
                    {report.reported.peerMessagingDisabled
                      ? ' · sender messaging disabled'
                      : ''}
                  </p>
                </div>
                <span
                  className={
                    report.status === 'OPEN'
                      ? 'rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900'
                      : report.status === 'DISMISSED'
                        ? 'rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-700'
                        : 'rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800'
                  }
                >
                  {report.status}
                </span>
              </div>

              <blockquote className="mt-3 whitespace-pre-wrap break-words rounded-lg border-l-4 border-nebula-400 bg-gray-50 px-3 py-2 text-sm text-gray-900">
                {report.message.body}
              </blockquote>
              <p className="mt-1 text-xs text-gray-500">
                Message status: {report.message.status} · sent{' '}
                {new Date(report.message.createdAt).toLocaleString()}
              </p>

              {report.reason ? (
                <p className="mt-2 text-sm text-gray-700">
                  <span className="font-medium">Reporter reason:</span>{' '}
                  {report.reason}
                </p>
              ) : null}

              {report.status === 'OPEN' ? (
                <div className="mt-4 space-y-3 border-t border-gray-100 pt-3">
                  <label className="block text-xs font-medium text-gray-700">
                    Resolution note (optional)
                    <input
                      type="text"
                      value={noteById[report.id] ?? ''}
                      onChange={(e) =>
                        setNoteById((prev) => ({
                          ...prev,
                          [report.id]: e.target.value,
                        }))
                      }
                      disabled={pending}
                      maxLength={500}
                      className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-1.5 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                      placeholder="Internal note for the audit log"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {ACTIONS.map((a) => (
                      <button
                        key={a.action}
                        type="button"
                        title={a.description}
                        disabled={pending}
                        onClick={() => runAction(report.id, a.action)}
                        className={
                          a.action === 'DISMISS'
                            ? 'rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60'
                            : a.action === 'DISABLE_SENDER' ||
                                a.action === 'REMOVE_MESSAGE'
                              ? 'rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-60'
                              : 'rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60'
                        }
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
