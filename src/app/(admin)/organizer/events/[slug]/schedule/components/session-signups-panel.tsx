'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { EmptyState } from '@/components/organizer';
import {
  formatSignupSummary,
  resolveSignupCapacity,
  sessionHasCapacity,
} from '@/lib/session-signups';
import {
  cancelSessionSignupAsOrganizer,
  confirmSessionSignupAsOrganizer,
  exportSessionSignupsCsv,
} from '../signup-actions';

export type OrganizerSignupStatus = 'SIGNED_UP' | 'WAITLISTED' | 'CANCELLED';

export interface OrganizerSignupRow {
  id: string;
  name: string;
  email: string;
  status: OrganizerSignupStatus;
  createdAt: string;
}

export interface OrganizerSessionSignupSummary {
  sessionId: string;
  title: string;
  isPublished: boolean;
  capacityOverride: number | null;
  roomCapacity: number | null;
  roomName: string | null;
  signedUpCount: number;
  waitlistedCount: number;
  enforceOnePerTimeslot: boolean;
  signups: OrganizerSignupRow[];
}

const STATUS_STYLES: Record<OrganizerSignupStatus, string> = {
  SIGNED_UP: 'bg-green-900/40 text-green-200',
  WAITLISTED: 'bg-amber-900/40 text-amber-200',
  CANCELLED: 'bg-gray-700 text-gray-300',
};

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function SessionSignupsPanel({
  slug,
  sessions,
}: {
  slug: string;
  sessions: OrganizerSessionSignupSummary[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const capacitySessions = useMemo(
    () =>
      sessions.filter((s) =>
        sessionHasCapacity(resolveSignupCapacity(s.capacityOverride))
      ),
    [sessions]
  );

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

  const onExport = (sessionId?: string) => {
    setError(null);
    startTransition(async () => {
      const result = await exportSessionSignupsCsv(slug, { sessionId });
      if (!result.success || !result.csv) {
        setError(result.error || 'Export failed');
        return;
      }
      const suffix = sessionId ? `-${sessionId.slice(0, 8)}` : '';
      downloadCsv(`session-signups${suffix}.csv`, result.csv);
    });
  };

  if (capacitySessions.length === 0) {
    return (
      <EmptyState
        title="No capacity-limited sessions"
        description="Set a session capacity override (or assign a room with capacity) and require sign-up in the session editor to enable attendee reservations and waitlists."
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="session-signups-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Session sign-ups</h2>
          <p className="mt-1 text-sm text-gray-400">
            Per-session roster and waitlist for check-in. Cancelling a confirmed
            seat promotes the next waitlisted person automatically.
          </p>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={() => onExport()}
          className="inline-flex items-center gap-2 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm font-medium text-gray-100 hover:bg-gray-700 disabled:opacity-50"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Export all CSV
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200"
        >
          {error}
        </div>
      )}

      <ul className="space-y-3">
        {capacitySessions.map((session) => {
          const capacity = resolveSignupCapacity(session.capacityOverride);
          const open = expanded[session.sessionId] ?? false;
          const active = session.signups.filter((s) => s.status !== 'CANCELLED');
          const summary = formatSignupSummary(
            session.signedUpCount,
            session.waitlistedCount,
            capacity
          );

          return (
            <li
              key={session.sessionId}
              className="rounded-lg border border-gray-700 bg-gray-800"
            >
              <button
                type="button"
                className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-gray-750"
                aria-expanded={open}
                onClick={() =>
                  setExpanded((prev) => ({
                    ...prev,
                    [session.sessionId]: !open,
                  }))
                }
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-white">{session.title}</span>
                    {session.isPublished ? (
                      <span className="rounded bg-green-900 px-2 py-0.5 text-xs text-green-200">
                        Published
                      </span>
                    ) : (
                      <span className="rounded bg-gray-700 px-2 py-0.5 text-xs text-gray-300">
                        Draft
                      </span>
                    )}
                    {session.enforceOnePerTimeslot && (
                      <span className="rounded bg-indigo-900/50 px-2 py-0.5 text-xs text-indigo-200">
                        One per timeslot
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-gray-400">
                    {summary}
                    {session.roomName ? ` · ${session.roomName}` : ''}
                  </p>
                </div>
                {open ? (
                  <ChevronDown className="mt-1 h-5 w-5 shrink-0 text-gray-400" />
                ) : (
                  <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-gray-400" />
                )}
              </button>

              {open && (
                <div className="border-t border-gray-700 px-4 py-3 space-y-3">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => onExport(session.sessionId)}
                      className="inline-flex items-center gap-1.5 rounded border border-gray-600 px-2 py-1 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      CSV
                    </button>
                  </div>
                  {active.length === 0 ? (
                    <p className="text-sm text-gray-400">
                      No sign-ups yet for this session.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-left text-sm">
                        <thead>
                          <tr className="text-xs uppercase tracking-wide text-gray-500">
                            <th className="py-2 pr-3 font-medium">Name</th>
                            <th className="py-2 pr-3 font-medium">Email</th>
                            <th className="py-2 pr-3 font-medium">Status</th>
                            <th className="py-2 font-medium">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-700">
                          {session.signups
                            .filter((s) => s.status !== 'CANCELLED')
                            .map((signup) => (
                              <tr key={signup.id}>
                                <td className="py-2 pr-3 text-gray-100">
                                  {signup.name}
                                </td>
                                <td className="py-2 pr-3 text-gray-300">
                                  {signup.email}
                                </td>
                                <td className="py-2 pr-3">
                                  <span
                                    className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[signup.status]}`}
                                  >
                                    {signup.status.replaceAll('_', ' ')}
                                  </span>
                                </td>
                                <td className="py-2">
                                  <div className="flex flex-wrap gap-2">
                                    {signup.status === 'WAITLISTED' && (
                                      <button
                                        type="button"
                                        disabled={isPending}
                                        onClick={() =>
                                          run(() =>
                                            confirmSessionSignupAsOrganizer(
                                              slug,
                                              signup.id
                                            )
                                          )
                                        }
                                        className="rounded bg-green-700 px-2 py-1 text-xs font-medium text-white hover:bg-green-600 disabled:opacity-50"
                                      >
                                        Confirm
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isPending}
                                      onClick={() => {
                                        if (
                                          !window.confirm(
                                            `Cancel sign-up for ${signup.name}?`
                                          )
                                        ) {
                                          return;
                                        }
                                        run(() =>
                                          cancelSessionSignupAsOrganizer(
                                            slug,
                                            signup.id
                                          )
                                        );
                                      }}
                                      className="rounded bg-red-900/80 px-2 py-1 text-xs font-medium text-red-100 hover:bg-red-800 disabled:opacity-50"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
