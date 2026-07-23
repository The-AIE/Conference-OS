/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pull Beehiiv webinar attendance + recording into VirtualSession /
 * VirtualRegistration (#470).
 *
 * Depends on VirtualSession.provider = BEEHIIV and externalId set (#468 maps
 * sessions to webinars). Degrades cleanly when credentials or attendance
 * endpoints are missing — never throws for not_configured / not_supported.
 */

import type { VirtualSessionStatus } from "@prisma/client";
import {
  createBeehiivWebinarsClient,
  type BeehiivWebinar,
  type BeehiivWebinarAttendance,
  type BeehiivWebinarAttendeeRow,
  type BeehiivWebinarsClient,
  type BeehiivWebinarsClientOptions,
  type BeehiivWebinarsResult,
} from "@/lib/esp/beehiiv-webinars";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BeehiivAttendanceSyncSkipReason =
  | "not_configured"
  | "not_supported"
  | "no_external_id"
  | "wrong_provider"
  | "cancelled"
  | "api_error"
  | "no_data";

export interface VirtualRegistrationAttendanceRow {
  id: string;
  email: string;
  externalId: string | null;
  joinedAt: Date | null;
  leftAt: Date | null;
  watchTimeSeconds: number | null;
}

export interface VirtualSessionAttendanceTarget {
  id: string;
  provider: string;
  externalId: string | null;
  status: VirtualSessionStatus | string;
  recordingUrl: string | null;
  attendeeCount: number | null;
  peakConcurrent: number | null;
  avgWatchTime: number | null;
  registrations: VirtualRegistrationAttendanceRow[];
}

export interface RegistrationAttendanceUpdate {
  id: string;
  joinedAt?: Date | null;
  leftAt?: Date | null;
  watchTimeSeconds?: number | null;
  externalId?: string | null;
}

export interface SessionAttendanceUpdate {
  attendeeCount?: number | null;
  peakConcurrent?: number | null;
  avgWatchTime?: number | null;
  recordingUrl?: string | null;
  status?: VirtualSessionStatus | string;
}

export interface BeehiivAttendanceSyncSessionResult {
  virtualSessionId: string;
  externalId: string | null;
  skipped?: BeehiivAttendanceSyncSkipReason;
  message?: string;
  registrationUpdates: number;
  sessionUpdated: boolean;
  statusTransition?: string | null;
  recordingUpdated: boolean;
  syncedAt: string;
}

export interface BeehiivAttendanceSyncBatchResult {
  syncedAt: string;
  considered: number;
  synced: number;
  skipped: number;
  errors: number;
  results: BeehiivAttendanceSyncSessionResult[];
}

/** Minimal DB surface so unit tests can inject fakes without Prisma. */
export interface BeehiivAttendanceSyncStore {
  listBeehiivSessions(options?: {
    virtualSessionId?: string;
    /** When true, only LIVE + recently ended / upcoming windows. */
    liveOrRecent?: boolean;
    now?: Date;
  }): Promise<VirtualSessionAttendanceTarget[]>;
  updateRegistration(
    id: string,
    data: RegistrationAttendanceUpdate,
  ): Promise<void>;
  updateSession(id: string, data: SessionAttendanceUpdate): Promise<void>;
}

export interface BeehiivAttendanceSyncOptions {
  store: BeehiivAttendanceSyncStore;
  client?: BeehiivWebinarsClient;
  clientOptions?: BeehiivWebinarsClientOptions;
  /** ISO now override for tests. */
  now?: Date;
  /**
   * When true (default for post-end sync), prefer ENDED when webinar is over
   * or recording exists. Live cron path also allows SCHEDULED → LIVE.
   */
  allowLiveStatus?: boolean;
}

// ---------------------------------------------------------------------------
// Status / matching helpers (pure — unit-testable)
// ---------------------------------------------------------------------------

const LIVE_STATUS_TOKENS = new Set([
  "live",
  "in_progress",
  "in-progress",
  "started",
  "broadcasting",
  "running",
]);

const ENDED_STATUS_TOKENS = new Set([
  "ended",
  "completed",
  "complete",
  "finished",
  "done",
  "replay",
  "recorded",
  "past",
]);

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function parseOptionalDate(
  value: string | null | undefined,
): Date | null {
  if (!value?.trim()) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Map a Beehiiv status string (webinar or attendance payload) onto COS
 * VirtualSessionStatus transitions. Never returns CANCELLED (organizer-only).
 */
export function mapBeehiivStatusToVirtual(
  raw: string | null | undefined,
): "LIVE" | "ENDED" | null {
  if (!raw?.trim()) return null;
  const token = raw.trim().toLowerCase().replace(/\s+/g, "_");
  if (LIVE_STATUS_TOKENS.has(token)) return "LIVE";
  if (ENDED_STATUS_TOKENS.has(token)) return "ENDED";
  // Common free-text
  if (token.includes("live")) return "LIVE";
  if (token.includes("end") || token.includes("complete")) return "ENDED";
  return null;
}

/**
 * Decide next COS status from current + Beehiiv signals.
 * - Never clobber CANCELLED
 * - ENDED is sticky (do not reopen to LIVE)
 * - SCHEDULED → LIVE only when allowLiveStatus and Beehiiv says live
 * - → ENDED when Beehiiv says ended or recording is available after session
 */
export function resolveStatusTransition(
  current: string,
  beehiivStatus: string | null | undefined,
  options: {
    recordingUrl?: string | null;
    allowLiveStatus?: boolean;
    forceEnded?: boolean;
  } = {},
): VirtualSessionStatus | null {
  if (current === "CANCELLED") return null;

  const mapped = mapBeehiivStatusToVirtual(beehiivStatus);

  if (options.forceEnded && current !== "ENDED") {
    return "ENDED";
  }

  if (mapped === "ENDED" && current !== "ENDED") {
    return "ENDED";
  }

  // Recording available after the fact → prefer ENDED unless already CANCELLED
  if (
    options.recordingUrl &&
    current !== "ENDED" &&
    (mapped === "ENDED" || options.forceEnded || current === "LIVE")
  ) {
    // Only auto-end when we have a strong signal (mapped ENDED or force)
    if (mapped === "ENDED" || options.forceEnded) {
      return "ENDED";
    }
  }

  if (
    options.allowLiveStatus &&
    mapped === "LIVE" &&
    current === "SCHEDULED"
  ) {
    return "LIVE";
  }

  return null;
}

export function matchRegistration(
  registrations: VirtualRegistrationAttendanceRow[],
  attendee: BeehiivWebinarAttendeeRow,
): VirtualRegistrationAttendanceRow | null {
  const byExternal =
    attendee.registrantId &&
    registrations.find(
      (r) => r.externalId && r.externalId === attendee.registrantId,
    );
  if (byExternal) return byExternal;

  const email = normalizeEmail(attendee.email);
  if (!email) return null;
  return (
    registrations.find((r) => normalizeEmail(r.email) === email) ?? null
  );
}

/**
 * Build per-registration patches from attendance rows. Prefer externalId,
 * fall back to email. Does not invent rows for unmatched Beehiiv attendees
 * (registrant create/sync is #469).
 */
export function buildRegistrationUpdates(
  registrations: VirtualRegistrationAttendanceRow[],
  attendees: BeehiivWebinarAttendeeRow[] | undefined,
): RegistrationAttendanceUpdate[] {
  if (!attendees?.length) return [];

  const updates: RegistrationAttendanceUpdate[] = [];
  const seen = new Set<string>();

  for (const attendee of attendees) {
    const reg = matchRegistration(registrations, attendee);
    if (!reg || seen.has(reg.id)) continue;
    seen.add(reg.id);

    const patch: RegistrationAttendanceUpdate = { id: reg.id };
    let dirty = false;

    const joinedAt = parseOptionalDate(attendee.joinedAt);
    if (joinedAt && (!reg.joinedAt || joinedAt.getTime() !== reg.joinedAt.getTime())) {
      patch.joinedAt = joinedAt;
      dirty = true;
    }

    const leftAt = parseOptionalDate(attendee.leftAt);
    if (leftAt && (!reg.leftAt || leftAt.getTime() !== reg.leftAt.getTime())) {
      patch.leftAt = leftAt;
      dirty = true;
    }

    if (
      attendee.watchTimeSeconds != null &&
      Number.isFinite(attendee.watchTimeSeconds) &&
      attendee.watchTimeSeconds !== reg.watchTimeSeconds
    ) {
      patch.watchTimeSeconds = Math.max(
        0,
        Math.round(attendee.watchTimeSeconds),
      );
      dirty = true;
    }

    // Backfill externalId when we matched by email only
    if (
      attendee.registrantId &&
      !reg.externalId &&
      attendee.registrantId.trim()
    ) {
      patch.externalId = attendee.registrantId.trim();
      dirty = true;
    }

    if (dirty) updates.push(patch);
  }

  return updates;
}

/**
 * Derive session rollups. Prefer API rollups; otherwise compute from
 * per-registrant watch times / joined markers.
 */
export function deriveSessionRollups(
  attendance: BeehiivWebinarAttendance,
  registrationUpdates: RegistrationAttendanceUpdate[],
  existing: VirtualRegistrationAttendanceRow[],
): Pick<
  SessionAttendanceUpdate,
  "attendeeCount" | "peakConcurrent" | "avgWatchTime"
> {
  const rollup: Pick<
    SessionAttendanceUpdate,
    "attendeeCount" | "peakConcurrent" | "avgWatchTime"
  > = {};

  if (attendance.attendedCount != null) {
    rollup.attendeeCount = Math.max(0, Math.round(attendance.attendedCount));
  } else if (attendance.attendees?.length) {
    const attended = attendance.attendees.filter(
      (a) =>
        a.attended === true ||
        a.joinedAt ||
        (a.watchTimeSeconds != null && a.watchTimeSeconds > 0),
    ).length;
    if (attended > 0) rollup.attendeeCount = attended;
  }

  if (attendance.peakConcurrent != null) {
    rollup.peakConcurrent = Math.max(
      0,
      Math.round(attendance.peakConcurrent),
    );
  }

  if (attendance.avgWatchTimeSeconds != null) {
    rollup.avgWatchTime = Math.max(
      0,
      Math.round(attendance.avgWatchTimeSeconds),
    );
  } else {
    // Derive average from post-update watch times when API omits rollup
    const watchById = new Map(
      existing.map((r) => [r.id, r.watchTimeSeconds] as const),
    );
    for (const u of registrationUpdates) {
      if (u.watchTimeSeconds !== undefined) {
        watchById.set(u.id, u.watchTimeSeconds);
      }
    }
    const watches = [...watchById.values()].filter(
      (v): v is number => v != null && v > 0,
    );
    if (watches.length > 0) {
      const sum = watches.reduce((a, b) => a + b, 0);
      rollup.avgWatchTime = Math.round(sum / watches.length);
    }
  }

  return rollup;
}

// ---------------------------------------------------------------------------
// Sync one session
// ---------------------------------------------------------------------------

export async function syncBeehiivAttendanceForSession(
  target: VirtualSessionAttendanceTarget,
  options: {
    client: BeehiivWebinarsClient;
    store: BeehiivAttendanceSyncStore;
    allowLiveStatus?: boolean;
    now?: Date;
  },
): Promise<BeehiivAttendanceSyncSessionResult> {
  const syncedAt = (options.now ?? new Date()).toISOString();
  const base: BeehiivAttendanceSyncSessionResult = {
    virtualSessionId: target.id,
    externalId: target.externalId,
    registrationUpdates: 0,
    sessionUpdated: false,
    statusTransition: null,
    recordingUpdated: false,
    syncedAt,
  };

  if (target.provider !== "BEEHIIV") {
    return { ...base, skipped: "wrong_provider" };
  }
  if (target.status === "CANCELLED") {
    return { ...base, skipped: "cancelled" };
  }
  const externalId = target.externalId?.trim() ?? "";
  if (!externalId) {
    return { ...base, skipped: "no_external_id" };
  }

  const attendanceResult = await options.client.getAttendance(externalId);
  if (attendanceResult.status === "not_configured") {
    return {
      ...base,
      skipped: "not_configured",
      message: attendanceResult.message,
    };
  }
  if (attendanceResult.status === "not_supported") {
    return {
      ...base,
      skipped: "not_supported",
      message: attendanceResult.message,
    };
  }
  if (attendanceResult.status === "error") {
    return {
      ...base,
      skipped: "api_error",
      message: attendanceResult.message,
    };
  }

  let webinar: BeehiivWebinar | null = null;
  const webinarResult: BeehiivWebinarsResult<BeehiivWebinar> =
    await options.client.getWebinar(externalId);
  if (webinarResult.status === "ok") {
    webinar = webinarResult.data;
  }
  // get_webinar not_supported/error is non-fatal — attendance alone is enough

  const attendance = attendanceResult.data;
  const registrationUpdates = buildRegistrationUpdates(
    target.registrations,
    attendance.attendees,
  );

  for (const patch of registrationUpdates) {
    const { id, ...data } = patch;
    await options.store.updateRegistration(id, { id, ...data });
  }

  const rollups = deriveSessionRollups(
    attendance,
    registrationUpdates,
    target.registrations,
  );

  const recordingUrl =
    attendance.recordingUrl?.trim() ||
    webinar?.recordingUrl?.trim() ||
    null;

  const beehiivStatus =
    attendance.status ?? webinar?.status ?? null;

  // If recording appears and session is past-ish (LIVE or status ended), end it
  const nextStatus = resolveStatusTransition(String(target.status), beehiivStatus, {
    recordingUrl,
    allowLiveStatus: options.allowLiveStatus ?? true,
    forceEnded:
      Boolean(recordingUrl) &&
      (String(target.status) === "LIVE" ||
        mapBeehiivStatusToVirtual(beehiivStatus) === "ENDED"),
  });

  const sessionPatch: SessionAttendanceUpdate = {};
  let sessionDirty = false;

  if (
    rollups.attendeeCount !== undefined &&
    rollups.attendeeCount !== target.attendeeCount
  ) {
    sessionPatch.attendeeCount = rollups.attendeeCount;
    sessionDirty = true;
  }
  if (
    rollups.peakConcurrent !== undefined &&
    rollups.peakConcurrent !== target.peakConcurrent
  ) {
    sessionPatch.peakConcurrent = rollups.peakConcurrent;
    sessionDirty = true;
  }
  if (
    rollups.avgWatchTime !== undefined &&
    rollups.avgWatchTime !== target.avgWatchTime
  ) {
    sessionPatch.avgWatchTime = rollups.avgWatchTime;
    sessionDirty = true;
  }
  if (recordingUrl && recordingUrl !== target.recordingUrl) {
    sessionPatch.recordingUrl = recordingUrl;
    sessionDirty = true;
  }
  if (nextStatus && nextStatus !== target.status) {
    sessionPatch.status = nextStatus;
    sessionDirty = true;
  }

  // Touch session when we applied registration updates so updatedAt acts as last-sync
  if (!sessionDirty && registrationUpdates.length > 0) {
    // No-op field write: re-apply attendeeCount (or null) to bump updatedAt
    sessionPatch.attendeeCount =
      rollups.attendeeCount ?? target.attendeeCount;
    sessionDirty = true;
  }

  if (sessionDirty) {
    await options.store.updateSession(target.id, sessionPatch);
  }

  const hasAnySignal =
    registrationUpdates.length > 0 ||
    sessionDirty ||
    attendance.attendedCount != null ||
    (attendance.attendees?.length ?? 0) > 0 ||
    Boolean(recordingUrl);

  if (!hasAnySignal) {
    // Still "ok" path — empty attendance payload after a successful fetch
    return {
      ...base,
      skipped: "no_data",
      message: "Attendance payload had no metrics or attendee rows",
    };
  }

  return {
    ...base,
    registrationUpdates: registrationUpdates.length,
    sessionUpdated: sessionDirty,
    statusTransition: nextStatus ?? null,
    recordingUpdated: Boolean(
      recordingUrl && recordingUrl !== target.recordingUrl,
    ),
  };
}

// ---------------------------------------------------------------------------
// Batch entry point used by Inngest
// ---------------------------------------------------------------------------

export async function syncBeehiivAttendanceBatch(
  options: BeehiivAttendanceSyncOptions & {
    virtualSessionId?: string;
    liveOrRecent?: boolean;
  },
): Promise<BeehiivAttendanceSyncBatchResult> {
  const now = options.now ?? new Date();
  const syncedAt = now.toISOString();
  const client =
    options.client ??
    createBeehiivWebinarsClient(options.clientOptions ?? {});

  const targets = await options.store.listBeehiivSessions({
    virtualSessionId: options.virtualSessionId,
    liveOrRecent: options.liveOrRecent,
    now,
  });

  const results: BeehiivAttendanceSyncSessionResult[] = [];
  let synced = 0;
  let skipped = 0;
  let errors = 0;

  for (const target of targets) {
    try {
      const result = await syncBeehiivAttendanceForSession(target, {
        client,
        store: options.store,
        allowLiveStatus: options.allowLiveStatus ?? true,
        now,
      });
      results.push(result);
      if (result.skipped === "api_error") {
        errors += 1;
      } else if (result.skipped) {
        skipped += 1;
      } else {
        synced += 1;
      }
    } catch (err) {
      errors += 1;
      results.push({
        virtualSessionId: target.id,
        externalId: target.externalId,
        skipped: "api_error",
        message:
          err instanceof Error ? err.message : "Unexpected attendance sync error",
        registrationUpdates: 0,
        sessionUpdated: false,
        statusTransition: null,
        recordingUpdated: false,
        syncedAt,
      });
    }
  }

  return {
    syncedAt,
    considered: targets.length,
    synced,
    skipped,
    errors,
    results,
  };
}
