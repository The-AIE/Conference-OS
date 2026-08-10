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
  attendanceTypeLabel,
  attendanceTypeOptions,
  exceptionKindLabel,
  exceptionStatusLabel,
  exceptionStatusOptions,
  type AttendanceTypeValue,
  type ExceptionStatusFilterValue,
} from '@/lib/attendance-display-labels';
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

type StatusFilter = ExceptionStatusFilterValue;

type SearchHit = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  checkInAt: string | null;
};

/**
 * Light cards sit on the organizer shell (`bg-gray-900 text-gray-100`).
 * Explicit text/border/bg + focus rings so controls do not inherit shell
 * light-on-dark text onto white fields (#1214 contrast).
 */
const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-white px-2 py-1.5 text-sm text-gray-900 placeholder:text-gray-600 focus-visible:border-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white';

const labelTextClass = 'font-medium text-gray-800';

const secondaryButtonClass =
  'rounded-md border border-gray-600 bg-white px-3 py-1.5 text-sm font-medium text-gray-900 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50';

const primaryButtonClass =
  'rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50';

const successButtonClass =
  'rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50';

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
  const [scanKind, setScanKind] = useState<AttendanceTypeValue>('ENTRY_SCAN');

  // Correction form
  const [correctId, setCorrectId] = useState('');
  const [correctReason, setCorrectReason] = useState('');
  const [correctKind, setCorrectKind] =
    useState<AttendanceTypeValue>('MANUAL');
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
      toast.error('Choose a session and an attendee first');
      return;
    }
    if (scanKind === 'MANUAL' && !manualReason.trim()) {
      toast.error(
        'Manual entries need a reason (lost badge, device failure, etc.)'
      );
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
      toast.success(result.message ?? 'Attendance saved');
      setManualReason('');
    });
  }

  function onCorrect() {
    if (!correctId.trim() || !correctReason.trim() || !correctAt) {
      toast.error(
        'A correction needs the record ID, the corrected time, and a reason'
      );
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
      toast.success(result.message ?? 'Correction saved');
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
      toast.success(result.message ?? 'Online attendance updated');
    });
  }

  function onRunDetectors() {
    run(async () => {
      const result = await runDetectorsAction({ eventSlug: event.slug });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(result.message ?? 'Problem check finished');
    });
  }

  function onLoadRoster() {
    if (!sessionId) {
      toast.error('Choose a session first');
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
      toast.success(`List loaded: ${result.roster.rows.length} attendees`);
    });
  }

  const typeOptions = attendanceTypeOptions();
  const statusOptions = exceptionStatusOptions();

  return (
    <div className="space-y-8 text-gray-900">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          Session attendance
        </h1>
        <p className="max-w-3xl text-sm text-gray-300">
          Record who attended each session for <strong className="text-white">{event.name}</strong>,
          and review problems the system flagged. Event check-in and session
          signup alone do not count as session attendance. Corrections add a
          new record; the previous one is kept for the audit trail.
        </p>
        <p className="text-xs text-gray-400">
          Open problems: {openCount} · Timezone: {event.timezone}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={pending}
            onClick={onSyncVirtual}
            className={primaryButtonClass}
          >
            Sync online attendance
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onRunDetectors}
            className={secondaryButtonClass}
          >
            Check for problems
          </button>
        </div>
      </header>

      {/* Event-day recording */}
      <section
        className="space-y-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
        aria-labelledby="attendance-record-heading"
      >
        <h2
          id="attendance-record-heading"
          className="text-lg font-semibold text-gray-900"
        >
          Record attendance
        </h2>
        <p className="text-xs text-gray-600">
          Lost badge, device failure, late arrivals, or room changes: use
          manual entry and write a short reason. Offline scanners should send a
          stable scan ID so retries do not create duplicates.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm" htmlFor="attendance-session">
            <span className={labelTextClass}>Session</span>
            <select
              id="attendance-session"
              className={fieldClass}
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
            >
              <option value="">Choose a session…</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({formatWhen(s.startTime)})
                </option>
              ))}
            </select>
          </label>

          <label className="block text-sm" htmlFor="attendance-type">
            <span className={labelTextClass}>Attendance type</span>
            <select
              id="attendance-type"
              className={fieldClass}
              value={scanKind}
              onChange={(e) =>
                setScanKind(e.target.value as AttendanceTypeValue)
              }
            >
              {typeOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <label
            className="block min-w-[12rem] flex-1 text-sm"
            htmlFor="attendance-find-attendee"
          >
            <span className={labelTextClass}>Find attendee</span>
            <input
              id="attendance-find-attendee"
              className={fieldClass}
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
            className={secondaryButtonClass}
          >
            Search
          </button>
        </div>

        {searchHits.length > 0 && (
          <ul
            className="max-h-40 divide-y divide-gray-200 overflow-auto rounded-md border border-gray-600 text-sm"
            role="listbox"
            aria-label="Search results"
          >
            {searchHits.map((hit) => (
              <li key={hit.id} role="option" aria-selected={selectedReg?.id === hit.id}>
                <button
                  type="button"
                  className={`w-full px-3 py-2 text-left text-gray-900 hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 ${
                    selectedReg?.id === hit.id ? 'bg-indigo-50' : 'bg-white'
                  }`}
                  onClick={() => setSelectedReg(hit)}
                >
                  <span className="font-medium">
                    {hit.firstName} {hit.lastName}
                  </span>{' '}
                  <span className="text-gray-600">{hit.email}</span>
                  {hit.checkInAt && (
                    <span className="ml-2 text-xs font-medium text-amber-800">
                      event checked in (not session proof)
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}

        {selectedReg && (
          <p className="text-sm text-gray-800">
            Selected:{' '}
            <strong>
              {selectedReg.firstName} {selectedReg.lastName}
            </strong>{' '}
            ({selectedReg.email})
          </p>
        )}

        <label className="block text-sm" htmlFor="attendance-reason">
          <span className={labelTextClass}>
            Reason (required for manual entry; optional notes otherwise)
          </span>
          <input
            id="attendance-reason"
            className={fieldClass}
            value={manualReason}
            onChange={(e) => setManualReason(e.target.value)}
            placeholder="e.g. lost badge, handheld scanner failed, late arrival room B→A"
          />
        </label>

        <button
          type="button"
          disabled={pending || !selectedReg || !sessionId}
          onClick={onRecordScan}
          className={successButtonClass}
        >
          Save attendance
        </button>
      </section>

      {/* Problems to review */}
      <section
        className="space-y-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
        aria-labelledby="attendance-problems-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="attendance-problems-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Problems to review
          </h2>
          <div
            className="flex gap-1 text-sm"
            role="group"
            aria-label="Filter by status"
          >
            {statusOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                aria-pressed={statusFilter === opt.value}
                className={`rounded px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${
                  statusFilter === opt.value
                    ? 'bg-gray-900 text-white'
                    : 'bg-gray-100 text-gray-800 hover:bg-gray-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="text-sm text-gray-600">
            No problems in this filter.
          </p>
        ) : (
          <ul className="space-y-3">
            {filtered.map((ex) => (
              <li
                key={ex.id}
                className="space-y-2 rounded-md border border-gray-300 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                      {exceptionKindLabel(ex.kind)}
                    </span>
                    <span
                      className={`ml-2 text-xs font-medium ${
                        ex.status === 'OPEN'
                          ? 'text-red-700'
                          : 'text-gray-600'
                      }`}
                    >
                      {exceptionStatusLabel(ex.status)}
                    </span>
                    <p className="mt-1 text-sm font-medium text-gray-900">
                      {ex.attendeeName}{' '}
                      <span className="font-normal text-gray-600">
                        {ex.attendeeEmail}
                      </span>
                    </p>
                    <p className="text-xs text-gray-600">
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
                  <pre className="overflow-x-auto rounded bg-gray-50 p-2 text-[11px] text-gray-800">
                    {JSON.stringify(ex.detail, null, 2)}
                  </pre>
                )}
                {ex.status === 'OPEN' ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <label
                      className="block min-w-[12rem] flex-1 text-sm"
                      htmlFor={`attendance-note-${ex.id}`}
                    >
                      <span className="text-xs font-medium text-gray-700">
                        Note (required)
                      </span>
                      <input
                        id={`attendance-note-${ex.id}`}
                        className="mt-0.5 w-full rounded-md border border-gray-600 bg-white px-2 py-1 text-sm text-gray-900 placeholder:text-gray-600 focus-visible:border-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                        value={noteById[ex.id] ?? ''}
                        onChange={(e) =>
                          setNoteById((m) => ({
                            ...m,
                            [ex.id]: e.target.value,
                          }))
                        }
                        placeholder="Why you are resolving or dismissing this"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onResolve(ex.id, 'RESOLVED')}
                      className="rounded-md bg-emerald-700 px-2.5 py-1.5 text-xs font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50"
                    >
                      Resolve
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onResolve(ex.id, 'DISMISSED')}
                      className="rounded-md border border-gray-600 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50"
                    >
                      Dismiss
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-gray-600">
                    {ex.resolutionNote} · {formatWhen(ex.resolvedAt)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Fix a record */}
      <section
        className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
        aria-labelledby="attendance-correct-heading"
      >
        <h2
          id="attendance-correct-heading"
          className="text-lg font-semibold text-gray-900"
        >
          Fix a record
        </h2>
        <p className="text-xs text-gray-600">
          Does not edit history. Adds a new attendance row that replaces the
          prior one; who changed it, why, and both timestamps stay for audit.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm" htmlFor="attendance-correct-id">
            <span className={labelTextClass}>ID of record to replace</span>
            <input
              id="attendance-correct-id"
              className={`${fieldClass} font-mono`}
              value={correctId}
              onChange={(e) => setCorrectId(e.target.value)}
              placeholder="ID from the attendance record"
              autoComplete="off"
            />
          </label>
          <label className="block text-sm" htmlFor="attendance-correct-type">
            <span className={labelTextClass}>New attendance type</span>
            <select
              id="attendance-correct-type"
              className={fieldClass}
              value={correctKind}
              onChange={(e) =>
                setCorrectKind(e.target.value as AttendanceTypeValue)
              }
            >
              {typeOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm" htmlFor="attendance-correct-at">
            <span className={labelTextClass}>Corrected time</span>
            <input
              id="attendance-correct-at"
              type="datetime-local"
              className={fieldClass}
              value={correctAt}
              onChange={(e) => setCorrectAt(e.target.value)}
            />
          </label>
          <label className="block text-sm" htmlFor="attendance-correct-reason">
            <span className={labelTextClass}>Reason (required)</span>
            <input
              id="attendance-correct-reason"
              className={fieldClass}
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
          className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50"
        >
          Save correction
        </button>
      </section>

      {/* Who attended */}
      <section
        className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
        aria-labelledby="attendance-roster-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="attendance-roster-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Who attended
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending || !sessionId}
              onClick={onLoadRoster}
              className={secondaryButtonClass}
            >
              Show list
            </button>
            {sessionId && (
              <a
                href={`/organizer/events/${event.slug}/attendance/export?sessionId=${encodeURIComponent(sessionId)}`}
                className={primaryButtonClass}
              >
                Download CSV
              </a>
            )}
          </div>
        </div>
        <p className="text-xs text-gray-600">
          Builds entry and exit times from the active attendance records.
          Eligible instructional minutes are computed later by the completion
          engine, not stored here.
        </p>

        {roster && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b border-gray-300 text-xs uppercase text-gray-700">
                <tr>
                  <th scope="col" className="py-2 pr-3">
                    Attendee
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Arrived
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Left
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Minutes present
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Online watch (sec)
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Signup
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Open problems
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {roster.rows.map((row) => (
                  <tr key={row.registrationId}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-gray-900">
                        {row.firstName} {row.lastName}
                      </div>
                      <div className="text-xs text-gray-600">{row.email}</div>
                    </td>
                    <td className="py-2 pr-3 text-xs text-gray-800">
                      {formatWhen(row.entryAt)}
                    </td>
                    <td className="py-2 pr-3 text-xs text-gray-800">
                      {formatWhen(row.exitAt)}
                    </td>
                    <td className="py-2 pr-3 text-gray-900">
                      {row.presentMinutes ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-gray-900">
                      {row.virtualWatchSeconds ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-xs text-gray-800">
                      {row.sessionSignupStatus ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-xs font-medium text-amber-900">
                      {row.openExceptionKinds.length > 0
                        ? row.openExceptionKinds
                            .map((k) => exceptionKindLabel(k))
                            .join(', ')
                        : '—'}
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

