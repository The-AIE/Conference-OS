'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import type { SessionRoster } from '@/lib/session-attendance-roster';
import {
  correctEvidenceAction,
  loadSessionRosterAction,
  recordSessionScanAction,
  resolveExceptionAction,
  runDetectorsAction,
  searchRegistrationsAction,
  syncVirtualEvidenceAction,
} from './actions';

export type ExceptionRow = {
  id: string;
  kind: string;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  sessionId: string | null;
  sessionTitle: string | null;
  registrationId: string;
  attendeeName: string;
  attendeeEmail: string;
  eventCheckInAt: string | null;
  detail: Record<string, unknown> | null;
  resolutionNote: string | null;
  resolvedByClerkId: string | null;
  resolvedAt: string | null;
  createdAt: string;
};

export type SessionOption = {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  isPublished: boolean;
};

type StatusFilter = 'OPEN' | 'RESOLVED' | 'DISMISSED' | 'ALL';

type SearchHit = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  checkInAt: string | null;
};

const KIND_LABELS: Record<string, string> = {
  OVERLAP: 'Overlap',
  DUPLICATE: 'Duplicate scan',
  SCAN_AND_LEAVE: 'Scan-and-leave',
  LATE_ENTRY: 'Late entry',
  EARLY_EXIT: 'Early exit',
  IMPOSSIBLE: 'Impossible attendance',
  SIGNUP_NO_SCAN: 'Signup, no scan',
};

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export function AttendanceDeskClient({
  event,
  exceptions: initialExceptions,
  sessions,
  openCount,
  initialStatusFilter,
  initialSessionId,
}: {
  event: { id: string; slug: string; name: string; timezone: string };
  exceptions: ExceptionRow[];
  sessions: SessionOption[];
  openCount: number;
  initialStatusFilter: StatusFilter;
  initialSessionId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [exceptions, setExceptions] = useState(initialExceptions);
  const [statusFilter, setStatusFilter] =
    useState<StatusFilter>(initialStatusFilter);
  const [noteById, setNoteById] = useState<Record<string, string>>({});

  // Event-day desk: session scan + manual entry
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [searchQ, setSearchQ] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [selectedReg, setSelectedReg] = useState<SearchHit | null>(null);
  const [manualReason, setManualReason] = useState('');
  const [scanKind, setScanKind] = useState<
    'ENTRY_SCAN' | 'EXIT_SCAN' | 'MANUAL' | 'CHECKPOINT'
  >('ENTRY_SCAN');

  // Correction form
  const [correctId, setCorrectId] = useState('');
  const [correctReason, setCorrectReason] = useState('');
  const [correctKind, setCorrectKind] = useState<
    'ENTRY_SCAN' | 'EXIT_SCAN' | 'MANUAL' | 'CHECKPOINT'
  >('MANUAL');
  const [correctAt, setCorrectAt] = useState('');

  // Roster
  const [roster, setRoster] = useState<SessionRoster | null>(null);

  const filtered = useMemo(() => {
    if (statusFilter === 'ALL') return exceptions;
    return exceptions.filter((e) => e.status === statusFilter);
  }, [exceptions, statusFilter]);

  function run(fn: () => Promise<void>) {
    startTransition(async () => {
      await fn();
      router.refresh();
    });
  }

  function onResolve(exceptionId: string, status: 'RESOLVED' | 'DISMISSED') {
    run(async () => {
      const result = await resolveExceptionAction({
        eventSlug: event.slug,
        exceptionId,
        status,
        resolutionNote: noteById[exceptionId] ?? '',
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Updated');
      setExceptions((prev) =>
        prev.map((e) =>
          e.id === exceptionId
            ? {
                ...e,
                status,
                resolutionNote: noteById[exceptionId] ?? e.resolutionNote,
                resolvedAt: new Date().toISOString(),
              }
            : e
        )
      );
    });
  }

  function onSearch() {
    run(async () => {
      const result = await searchRegistrationsAction({
        eventSlug: event.slug,
        query: searchQ,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setSearchHits(result.results);
      if (result.results.length === 1) {
        setSelectedReg(result.results[0]);
      }
    });
  }

  function onRecordScan() {
    if (!selectedReg || !sessionId) {
      toast.error('Select a session and attendee first');
      return;
    }
    if (scanKind === 'MANUAL' && !manualReason.trim()) {
      toast.error('Manual entries require a reason (lost badge, device failure, etc.)');
      return;
    }
    run(async () => {
      const clientEventId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `manual-${Date.now()}`;
      const result = await recordSessionScanAction({
        eventSlug: event.slug,
        sessionId,
        registrationId: selectedReg.id,
        kind: scanKind,
        clientEventId,
        reason: manualReason || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Recorded');
      setManualReason('');
    });
  }

  function onCorrect() {
    if (!correctId.trim() || !correctReason.trim() || !correctAt) {
      toast.error('Correction needs evidence id, new time, and reason');
      return;
    }
    run(async () => {
      const result = await correctEvidenceAction({
        eventSlug: event.slug,
        supersedeId: correctId.trim(),
        kind: correctKind,
        occurredAt: new Date(correctAt).toISOString(),
        reason: correctReason.trim(),
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Corrected');
      setCorrectId('');
      setCorrectReason('');
    });
  }

  function onSyncVirtual() {
    run(async () => {
      const result = await syncVirtualEvidenceAction({ eventSlug: event.slug });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Synced');
    });
  }

  function onRunDetectors() {
    run(async () => {
      const result = await runDetectorsAction({ eventSlug: event.slug });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Detectors ran');
    });
  }

  function onLoadRoster() {
    if (!sessionId) {
      toast.error('Pick a session');
      return;
    }
    run(async () => {
      const result = await loadSessionRosterAction({
        eventSlug: event.slug,
        sessionId,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setRoster(result.roster);
      toast.success(`Roster: ${result.roster.rows.length} rows`);
    });
  }

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">
          Session attendance desk
        </h1>
        <p className="text-sm text-gray-600 max-w-3xl">
          Exception queue and event-day tools for{' '}
          <strong>{event.name}</strong>. Session entry/exit and virtual
          join/leave are evidence; event check-in and session signup never count
          as attendance. Corrections append a new row (prior value kept).
        </p>
        <p className="text-xs text-gray-500">
          Open exceptions: {openCount} · Timezone: {event.timezone}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={pending}
            onClick={onSyncVirtual}
            className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Sync virtual evidence
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onRunDetectors}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
          >
            Re-run detectors
          </button>
        </div>
      </header>

      {/* Event-day desk */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm space-y-4">
        <h2 className="text-lg font-semibold text-gray-900">
          Event-day exception desk
        </h2>
        <p className="text-xs text-gray-500">
          Lost badge, device failure, late arrivals, room changes: use manual
          entry with a reason. Offline scanners should send a stable{' '}
          <code className="text-[11px]">clientEventId</code> so retries are
          idempotent.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Session</span>
            <select
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
            >
              <option value="">Select session…</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({formatWhen(s.startTime)})
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="font-medium text-gray-700">Evidence kind</span>
            <select
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={scanKind}
              onChange={(e) =>
                setScanKind(e.target.value as typeof scanKind)
              }
            >
              <option value="ENTRY_SCAN">Entry scan</option>
              <option value="EXIT_SCAN">Exit scan</option>
              <option value="CHECKPOINT">Checkpoint</option>
              <option value="MANUAL">Manual (lost badge / device / admin)</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-2 items-end">
          <label className="block text-sm flex-1 min-w-[12rem]">
            <span className="font-medium text-gray-700">Find attendee</span>
            <input
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onSearch();
                }
              }}
              placeholder="Name, email, or badge QR"
            />
          </label>
          <button
            type="button"
            disabled={pending}
            onClick={onSearch}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium"
          >
            Search
          </button>
        </div>

        {searchHits.length > 0 && (
          <ul className="divide-y divide-gray-100 rounded-md border border-gray-200 max-h-40 overflow-auto text-sm">
            {searchHits.map((hit) => (
              <li key={hit.id}>
                <button
                  type="button"
                  className={`w-full text-left px-3 py-2 hover:bg-indigo-50 ${
                    selectedReg?.id === hit.id ? 'bg-indigo-50' : ''
                  }`}
                  onClick={() => setSelectedReg(hit)}
                >
                  <span className="font-medium">
                    {hit.firstName} {hit.lastName}
                  </span>{' '}
                  <span className="text-gray-500">{hit.email}</span>
                  {hit.checkInAt && (
                    <span className="ml-2 text-xs text-amber-700">
                      event checked in (not session proof)
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}

        {selectedReg && (
          <p className="text-sm text-gray-700">
            Selected:{' '}
            <strong>
              {selectedReg.firstName} {selectedReg.lastName}
            </strong>{' '}
            ({selectedReg.email})
          </p>
        )}

        <label className="block text-sm">
          <span className="font-medium text-gray-700">
            Reason (required for manual / optional notes)
          </span>
          <input
            className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
            value={manualReason}
            onChange={(e) => setManualReason(e.target.value)}
            placeholder="e.g. lost badge, handheld scanner failed, late arrival room B→A"
          />
        </label>

        <button
          type="button"
          disabled={pending || !selectedReg || !sessionId}
          onClick={onRecordScan}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Record evidence
        </button>
      </section>

      {/* Exception queue */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900">
            Exception queue
          </h2>
          <div className="flex gap-1 text-sm">
            {(['OPEN', 'RESOLVED', 'DISMISSED', 'ALL'] as StatusFilter[]).map(
              (s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatusFilter(s)}
                  className={`rounded px-2 py-1 ${
                    statusFilter === s
                      ? 'bg-gray-900 text-white'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {s}
                </button>
              )
            )}
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="text-sm text-gray-500">No exceptions in this filter.</p>
        ) : (
          <ul className="space-y-3">
            {filtered.map((ex) => (
              <li
                key={ex.id}
                className="rounded-md border border-gray-200 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                      {KIND_LABELS[ex.kind] ?? ex.kind}
                    </span>
                    <span
                      className={`ml-2 text-xs font-medium ${
                        ex.status === 'OPEN'
                          ? 'text-red-700'
                          : 'text-gray-500'
                      }`}
                    >
                      {ex.status}
                    </span>
                    <p className="mt-1 text-sm font-medium text-gray-900">
                      {ex.attendeeName}{' '}
                      <span className="font-normal text-gray-500">
                        {ex.attendeeEmail}
                      </span>
                    </p>
                    <p className="text-xs text-gray-500">
                      Session: {ex.sessionTitle ?? '—'} · Created{' '}
                      {formatWhen(ex.createdAt)}
                      {ex.eventCheckInAt && (
                        <>
                          {' '}
                          · Event check-in {formatWhen(ex.eventCheckInAt)}{' '}
                          (context only)
                        </>
                      )}
                    </p>
                  </div>
                </div>
                {ex.detail && (
                  <pre className="overflow-x-auto rounded bg-gray-50 p-2 text-[11px] text-gray-700">
                    {JSON.stringify(ex.detail, null, 2)}
                  </pre>
                )}
                {ex.status === 'OPEN' ? (
                  <div className="flex flex-wrap gap-2 items-end">
                    <label className="block text-sm flex-1 min-w-[12rem]">
                      <span className="text-xs text-gray-600">
                        Resolution note (required)
                      </span>
                      <input
                        className="mt-0.5 w-full rounded-md border border-gray-300 px-2 py-1 text-sm"
                        value={noteById[ex.id] ?? ''}
                        onChange={(e) =>
                          setNoteById((m) => ({
                            ...m,
                            [ex.id]: e.target.value,
                          }))
                        }
                        placeholder="Authorized reason for resolve/dismiss"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onResolve(ex.id, 'RESOLVED')}
                      className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      Resolve
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onResolve(ex.id, 'DISMISSED')}
                      className="rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      Dismiss
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-gray-500">
                    {ex.resolutionNote} · {formatWhen(ex.resolvedAt)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Correction chain */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <h2 className="text-lg font-semibold text-gray-900">
          Manual correction
        </h2>
        <p className="text-xs text-gray-500">
          Never edits history. Creates a new evidence row that supersedes the
          prior id; actor + reason + previous/new timestamps are retained for
          audit.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="font-medium text-gray-700">
              Supersede evidence id
            </span>
            <input
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm font-mono"
              value={correctId}
              onChange={(e) => setCorrectId(e.target.value)}
              placeholder="cuid of prior evidence row"
            />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">New kind</span>
            <select
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={correctKind}
              onChange={(e) =>
                setCorrectKind(e.target.value as typeof correctKind)
              }
            >
              <option value="ENTRY_SCAN">ENTRY_SCAN</option>
              <option value="EXIT_SCAN">EXIT_SCAN</option>
              <option value="CHECKPOINT">CHECKPOINT</option>
              <option value="MANUAL">MANUAL</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">New occurred at</span>
            <input
              type="datetime-local"
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={correctAt}
              onChange={(e) => setCorrectAt(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-gray-700">Reason (required)</span>
            <input
              className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm"
              value={correctReason}
              onChange={(e) => setCorrectReason(e.target.value)}
              placeholder="Why this correction is authorized"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={pending}
          onClick={onCorrect}
          className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          Append correction
        </button>
      </section>

      {/* Session roster */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900">
            Session roster / export
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending || !sessionId}
              onClick={onLoadRoster}
              className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              Load roster
            </button>
            {sessionId && (
              <a
                href={`/organizer/events/${event.slug}/attendance/export?sessionId=${encodeURIComponent(sessionId)}`}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
              >
                Download CSV
              </a>
            )}
          </div>
        </div>
        <p className="text-xs text-gray-500">
          Reconstructs entry/exit from the active evidence chain. Eligible
          instructional minutes are computed later by the completion engine
          (#521), not stored here.
        </p>

        {roster && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b text-xs uppercase text-gray-500">
                <tr>
                  <th className="py-2 pr-3">Attendee</th>
                  <th className="py-2 pr-3">Entry</th>
                  <th className="py-2 pr-3">Exit</th>
                  <th className="py-2 pr-3">Present (min)</th>
                  <th className="py-2 pr-3">Watch (s)</th>
                  <th className="py-2 pr-3">Signup</th>
                  <th className="py-2 pr-3">Exceptions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {roster.rows.map((row) => (
                  <tr key={row.registrationId}>
                    <td className="py-2 pr-3">
                      <div className="font-medium">
                        {row.firstName} {row.lastName}
                      </div>
                      <div className="text-xs text-gray-500">{row.email}</div>
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      {formatWhen(row.entryAt)}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      {formatWhen(row.exitAt)}
                    </td>
                    <td className="py-2 pr-3">
                      {row.presentMinutes ?? '—'}
                    </td>
                    <td className="py-2 pr-3">
                      {row.virtualWatchSeconds ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-xs">
                      {row.sessionSignupStatus ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-xs text-amber-800">
                      {row.openExceptionKinds.join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
