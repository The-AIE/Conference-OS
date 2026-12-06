'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Event } from '@prisma/client';
import { toast } from 'sonner';
import { PersonAvatar } from '@/components/person-avatar';
import type { CheckInScanResult } from '@/lib/checkin-contract';
import {
  applyCheckInResults,
  enqueueCheckInScan,
  listQueuedScans,
  markScansSyncing,
  nextPendingSyncBatch,
  purgeAllQueuedScans,
  removeQueuedScan,
  resetScansToPending,
  retryQueuedScan,
  shouldPurgeOfflineQueueOnAuthFailure,
  type QueueScanInput,
  type QueuedCheckInScan,
} from '@/lib/offline-checkin-queue';
import {
  getCheckInStats,
  searchAttendees,
  undoCheckIn,
} from '@/lib/checkin-staff-actions';

interface Attendee {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: Date | string | null;
  qrCode?: string | null;
}

interface CheckInStats {
  total: number;
  checkedIn: number;
  remaining: number;
  percentage: number;
}

interface BatchCheckInResponse {
  success: boolean;
  message?: string;
  data?: { results: CheckInScanResult[] };
}

interface CheckInAppProps {
  event: Pick<Event, 'id' | 'name' | 'slug'>;
}

function subscribeToOnlineStatus(onStoreChange: () => void) {
  window.addEventListener('online', onStoreChange);
  window.addEventListener('offline', onStoreChange);
  return () => {
    window.removeEventListener('online', onStoreChange);
    window.removeEventListener('offline', onStoreChange);
  };
}

function getOnlineStatus() {
  return navigator.onLine;
}

function getServerOnlineStatus() {
  return true;
}

export default function CheckInApp({ event }: CheckInAppProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [stats, setStats] = useState<CheckInStats | null>(null);
  const [queuedScans, setQueuedScans] = useState<QueuedCheckInScan[]>([]);
  const isOnline = useSyncExternalStore(
    subscribeToOnlineStatus,
    getOnlineStatus,
    getServerOnlineStatus
  );
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const syncingRef = useRef(false);

  const refreshQueue = useCallback(async () => {
    try {
      const scans = await listQueuedScans(event.slug);
      setQueuedScans(scans);
      setStorageError(null);
      return scans;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Offline storage failed.';
      setStorageError(message);
      return [];
    }
  }, [event.slug]);

  const refreshStats = useCallback(async () => {
    try {
      setStats(await getCheckInStats(event.id));
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Failed to load check-in stats:',
        source: "checkin-app",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      setIsLoadingStats(false);
    }
  }, [event.id]);

  const mergeSyncedAttendees = useCallback((results: CheckInScanResult[]) => {
    const synced = results.flatMap((result) =>
      result.attendee ? [result.attendee] : []
    );
    if (synced.length === 0) return;

    setAttendees((previous) => {
      const next = new Map(previous.map((attendee) => [attendee.id, attendee]));
      synced.forEach((attendee) => next.set(attendee.id, attendee));
      return Array.from(next.values());
    });
  }, []);

  const syncPendingScans = useCallback(async () => {
    if (
      syncingRef.current ||
      typeof navigator === 'undefined' ||
      !navigator.onLine
    ) {
      return;
    }

    const stored = await refreshQueue();
    let pending = stored.filter((scan) => scan.status === 'pending');
    if (pending.length === 0) return;

    syncingRef.current = true;
    setIsSyncing(true);
    let activeBatch: QueuedCheckInScan[] = [];
    let acceptedCount = 0;
    let conflictCount = 0;

    try {
      while (pending.length > 0 && navigator.onLine) {
        activeBatch = nextPendingSyncBatch(pending);
        await markScansSyncing(
          event.slug,
          activeBatch.map((scan) => scan.id)
        );
        await refreshQueue();

        const response = await fetch(
          `/api/v1/events/${encodeURIComponent(event.slug)}/checkin`,
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              scans: activeBatch.map((scan) => ({
                clientScanId: scan.id,
                scannedAt: scan.scannedAt,
                qrCode: scan.qrCode,
                registrationId: scan.registrationId,
              })),
            }),
          }
        );
        if (shouldPurgeOfflineQueueOnAuthFailure(response.status)) {
          await purgeAllQueuedScans();
          await refreshQueue();
          toast.error(
            'You are no longer authorized. Queued scans were cleared. Sign in again to continue.'
          );
          return;
        }
        const body = (await response.json()) as BatchCheckInResponse;
        if (!response.ok || !body.success || !body.data) {
          throw new Error(body.message ?? `Sync failed (${response.status})`);
        }

        await applyCheckInResults(event.slug, body.data.results);
        mergeSyncedAttendees(body.data.results);
        const batchConflictCount = body.data.results.filter((result) =>
          ['conflict', 'not_found', 'invalid'].includes(result.status)
        ).length;
        conflictCount += batchConflictCount;
        acceptedCount += body.data.results.length - batchConflictCount;
        pending = (await refreshQueue()).filter(
          (scan) => scan.status === 'pending'
        );
        activeBatch = [];
      }

      if (acceptedCount > 0) {
        toast.success(
          `${acceptedCount} check-in${acceptedCount === 1 ? '' : 's'} synchronized`
        );
      }
      if (conflictCount > 0) {
        toast.warning(
          `${conflictCount} scan${conflictCount === 1 ? '' : 's'} need staff review`
        );
      }
      await Promise.all([refreshQueue(), refreshStats()]);
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Check-in sync failed:',
        source: "checkin-app",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      await resetScansToPending(
        event.slug,
        activeBatch.map((scan) => scan.id)
      );
      await refreshQueue();
      if (navigator.onLine) {
        toast.error(
          error instanceof Error ? error.message : 'Check-in sync failed. Scans remain queued.'
        );
      }
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [event.slug, mergeSyncedAttendees, refreshQueue, refreshStats]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void refreshStats(), 0);
    const interval = window.setInterval(() => {
      if (navigator.onLine) void refreshStats();
    }, 30_000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(interval);
    };
  }, [refreshStats]);

  useEffect(() => {
    const initialQueueLoad = window.setTimeout(() => {
      void refreshQueue().then(() => {
        if (isOnline) void syncPendingScans();
      });
    }, 0);
    return () => window.clearTimeout(initialQueueLoad);
  }, [isOnline, refreshQueue, syncPendingScans]);

  const handleSearch = useCallback(
    async (query: string) => {
      if (!query.trim()) {
        setAttendees([]);
        return;
      }
      if (!navigator.onLine) {
        toast.info('Attendee search needs a connection. QR scans can still be queued.');
        return;
      }

      setIsSearching(true);
      try {
        setAttendees(await searchAttendees(event.id, query));
      } catch (error) {
        captureClientError({
          code: "ERR_CLI_002",
          message: 'Search failed:',
          source: "checkin-app",
          context: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
        toast.error('Failed to search attendees');
      } finally {
        setIsSearching(false);
      }
    },
    [event.id]
  );

  const queueScan = useCallback(
    async (input: QueueScanInput) => {
      try {
        const { scan, added } = await enqueueCheckInScan(event.slug, input);
        await refreshQueue();
        if (!added) {
          toast.info(
            scan.status === 'conflict'
              ? 'This scan already needs staff review.'
              : 'This check-in is already queued.'
          );
          return;
        }

        toast.success(
          navigator.onLine
            ? 'Scan recorded. Synchronizing now…'
            : 'Scan saved offline. It will sync when the connection returns.'
        );
        if (navigator.onLine) void syncPendingScans();
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : 'Unable to save this scan offline.'
        );
      }
    },
    [event.slug, refreshQueue, syncPendingScans]
  );

  const handleQrCodeInput = async (eventKey: React.KeyboardEvent<HTMLInputElement>) => {
    if (eventKey.key !== 'Enter') return;
    const code = qrInput.trim();
    if (!code) return;
    setQrInput('');
    await queueScan({ qrCode: code });
  };

  const handleUndoCheckIn = async (attendeeId: string) => {
    if (!navigator.onLine) {
      toast.error('Undo requires a connection so it cannot overwrite a later server update.');
      return;
    }
    try {
      await undoCheckIn(event.id, attendeeId);
      setAttendees((previous) =>
        previous.map((attendee) =>
          attendee.id === attendeeId
            ? { ...attendee, status: 'CONFIRMED', checkInAt: null }
            : attendee
        )
      );
      toast.success('Check-in undone');
      await refreshStats();
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Undo check-in failed:',
        source: "checkin-app",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      toast.error('Failed to undo check-in');
    }
  };

  const retryConflict = async (scanId: string) => {
    await retryQueuedScan(event.slug, scanId);
    await refreshQueue();
    if (navigator.onLine) void syncPendingScans();
  };

  const dismissConflict = async (scanId: string) => {
    await removeQueuedScan(scanId);
    await refreshQueue();
  };

  const pendingCount = queuedScans.filter((scan) => scan.status !== 'conflict').length;
  const conflicts = queuedScans.filter((scan) => scan.status === 'conflict');
  const pendingRegistrationIds = new Set(
    queuedScans.flatMap((scan) =>
      scan.status !== 'conflict' && scan.registrationId ? [scan.registrationId] : []
    )
  );

  return (
    <div className="space-y-8">
      <section
        aria-live="polite"
        className={`rounded-lg border p-4 ${
          storageError
            ? 'border-red-500/60 bg-red-950/40'
            : isOnline
              ? 'border-green-500/40 bg-green-950/30'
              : 'border-amber-500/60 bg-amber-950/40'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">
              {storageError
                ? 'Offline queue unavailable'
                : isSyncing
                  ? 'Synchronizing check-ins'
                  : isOnline
                    ? 'Online — scans sync immediately'
                    : 'Offline — scans are saved on this device'}
            </p>
            <p className="mt-1 text-sm text-gray-300">
              {storageError ?? `${pendingCount} pending sync · ${conflicts.length} conflicts`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void syncPendingScans()}
            disabled={!isOnline || isSyncing || pendingCount === 0 || Boolean(storageError)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSyncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        {isLoadingStats ? (
          Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="animate-pulse rounded-lg bg-gray-800 p-6">
              <div className="mb-2 h-8 w-24 rounded bg-gray-700" />
              <div className="h-6 w-16 rounded bg-gray-700" />
            </div>
          ))
        ) : stats ? (
          <>
            <StatCard label="Total Registered" value={stats.total} />
            <StatCard label="Checked In" value={stats.checkedIn} valueClass="text-green-400" />
            <StatCard label="Remaining" value={stats.remaining} valueClass="text-yellow-400" />
            <StatCard label="Check-In Rate" value={`${stats.percentage}%`} valueClass="text-blue-400" />
          </>
        ) : null}
      </div>

      <section className="space-y-4 rounded-lg bg-gray-800 p-6">
        <h2 className="text-lg font-semibold">Search and scan</h2>
        <div>
          <label htmlFor="attendee-search" className="mb-2 block text-sm text-gray-300">
            Search by name, email, or QR code
          </label>
          <input
            id="attendee-search"
            type="search"
            placeholder="John Doe, john@example.com, or QR code…"
            value={searchQuery}
            onChange={(inputEvent) => {
              setSearchQuery(inputEvent.target.value);
              void handleSearch(inputEvent.target.value);
            }}
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div>
          <label htmlFor="qr-scanner-input" className="mb-2 block text-sm text-gray-300">
            QR scanner input (press Enter)
          </label>
          <input
            id="qr-scanner-input"
            type="text"
            placeholder="Scan or paste a QR code…"
            value={qrInput}
            onChange={(inputEvent) => setQrInput(inputEvent.target.value)}
            onKeyDown={handleQrCodeInput}
            autoFocus
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p className="mt-2 text-xs text-gray-400">
            QR scans are written to this device before any network request.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshStats()}
          disabled={!isOnline}
          className="rounded-lg bg-blue-600 px-4 py-2 font-medium transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Refresh stats
        </button>
      </section>

      {conflicts.length > 0 && (
        <section className="overflow-hidden rounded-lg border border-red-500/50 bg-red-950/30">
          <div className="border-b border-red-500/30 px-6 py-4">
            <h2 className="text-lg font-semibold">Scans needing staff review</h2>
            <p className="mt-1 text-sm text-gray-300">
              Cancelled, refunded, or disputed registrations stay blocked. Verify the ticket before retrying.
            </p>
          </div>
          <div className="divide-y divide-red-500/20">
            {conflicts.map((scan) => (
              <div key={scan.id} className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
                <div>
                  <p className="font-medium">{scan.displayName ?? 'Unmatched QR scan'}</p>
                  <p className="mt-1 text-sm text-red-200">{scan.message}</p>
                  <p className="mt-1 font-mono text-xs text-gray-400">
                    {scan.conflictCode ?? 'SYNC_CONFLICT'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void retryConflict(scan.id)}
                    disabled={!isOnline}
                    className="rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium hover:bg-amber-700 disabled:opacity-50"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => void dismissConflict(scan.id)}
                    className="rounded-lg bg-gray-700 px-3 py-2 text-sm font-medium hover:bg-gray-600"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-lg bg-gray-800">
        <div className="border-b border-gray-700 px-6 py-4">
          <h2 className="text-lg font-semibold">
            {attendees.length > 0
              ? `Search results (${attendees.length})`
              : 'Search results will appear here'}
          </h2>
        </div>
        {isSearching ? (
          <div className="px-6 py-8 text-center text-gray-400">Searching…</div>
        ) : attendees.length > 0 ? (
          <div className="divide-y divide-gray-700">
            {attendees.map((attendee) => {
              const isPending = pendingRegistrationIds.has(attendee.id);
              return (
                <div
                  key={attendee.id}
                  className="flex items-center justify-between gap-4 px-6 py-4 transition hover:bg-gray-700"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <PersonAvatar
                      name={`${attendee.firstName} ${attendee.lastName}`}
                      uploadedAvatarUrl={attendee.avatarUrl}
                      className="h-11 w-11 bg-gray-700 text-sm text-gray-200"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        {attendee.firstName} {attendee.lastName}
                      </p>
                      {attendee.email ? (
                        <p className="truncate text-sm text-gray-400">{attendee.email}</p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap gap-4 text-sm">
                        <span className="text-gray-400">{attendee.ticketTypeName}</span>
                        <span
                          className={`font-medium ${
                            attendee.status === 'CHECKED_IN'
                              ? 'text-green-400'
                              : attendee.status === 'CANCELLED'
                                ? 'text-red-400'
                                : 'text-yellow-400'
                          }`}
                        >
                          {isPending ? 'PENDING SYNC' : attendee.status}
                        </span>
                        {attendee.checkInAt && (
                          <span className="text-gray-400">
                            {new Date(attendee.checkInAt).toLocaleTimeString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {attendee.status === 'CHECKED_IN' ? (
                    <button
                      type="button"
                      onClick={() => void handleUndoCheckIn(attendee.id)}
                      disabled={!isOnline}
                      className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium transition hover:bg-red-700 disabled:opacity-50"
                    >
                      Undo check-in
                    </button>
                  ) : attendee.status === 'CANCELLED' ? (
                    <button
                      type="button"
                      disabled
                      className="cursor-not-allowed rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-gray-400"
                    >
                      Cancelled
                    </button>
                  ) : attendee.status !== 'CONFIRMED' ? (
                    <button
                      type="button"
                      disabled
                      className="cursor-not-allowed rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-gray-300"
                    >
                      Not confirmed
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void queueScan({
                          registrationId: attendee.id,
                          displayName: `${attendee.firstName} ${attendee.lastName}`,
                        })
                      }
                      disabled={isPending}
                      className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium transition hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isPending ? 'Pending sync' : 'Check in'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function StatCard({
  label,
  value,
  valueClass = '',
}: {
  label: string;
  value: number | string;
  valueClass?: string;
}) {
  return (
    <div className="rounded-lg bg-gray-800 p-6">
      <p className="mb-2 text-sm text-gray-400">{label}</p>
      <p className={`text-3xl font-bold ${valueClass}`}>{value}</p>
    </div>
  );
}
