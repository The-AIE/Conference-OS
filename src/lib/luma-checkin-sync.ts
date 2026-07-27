/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Luma ↔ ConferenceOS check-in sync (#783 / MVP 1.0 A3).
 *
 * Door ownership decision (ATA / RCC badges): **ConferenceOS owns the door.**
 * Luma is payment + optional parallel check-in; COS QR/badge path is primary.
 *
 * Direction:
 * - **Luma → COS**: A2 guest poll maps `checked_in_at` (guest or ticket) onto
 *   `Registration.status = CHECKED_IN` + `checkInAt`. This module merges so a
 *   COS door scan is never clobbered by a later Luma poll that lacks check-in.
 * - **COS → Luma**: Public Luma OpenAPI has **no check-in write** endpoint
 *   (only approval `update-status`). Outbound mirror is a documented fail-soft
 *   no-op so door check-in never depends on Luma.
 *
 * No schema: reuses Registration CHECKED_IN / checkInAt / qrCode (Luma
 * `check_in_qr_code` stored as Registration.qrCode when present).
 *
 * Secrets: never log LUMA_API_KEY or auth headers.
 */

import "server-only";

import type { RegistrationStatus } from "@prisma/client";
import {
  ACTIVITY_EVENT_NAMES,
  type RecordActivityInput,
} from "@/lib/activity-write";
import { createLogger } from "@/lib/logger";
import type { LumaGuest } from "@/lib/luma";

const log = createLogger("luma-checkin-sync");

/** Same synthetic prefix as luma-guest-import (kept local to avoid cycles). */
const LUMA_CLERK_USER_PREFIX = "luma:";

function parseLumaGuestIdFromClerkUserId(
  clerkUserId: string | null | undefined,
): string | null {
  const v = clerkUserId?.trim() ?? "";
  if (!v.startsWith(LUMA_CLERK_USER_PREFIX)) return null;
  const id = v.slice(LUMA_CLERK_USER_PREFIX.length).trim();
  return id || null;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CheckInSnapshot = {
  status: RegistrationStatus;
  checkInAt: Date | null;
};

export type LumaCheckInMergeResult = CheckInSnapshot & {
  /** True when COS already had check-in and Luma did not supersede it. */
  preservedCosCheckIn: boolean;
  /** True when this merge newly marks the row CHECKED_IN (Luma or retained). */
  becameCheckedIn: boolean;
};

export type LumaOutboundCheckInResult =
  | { status: "skipped"; reason: "not_luma_registration" | "no_guest_id" | "not_checked_in" | "api_unsupported" }
  | { status: "not_configured"; message: string }
  | { status: "ok"; mirrored: false; reason: "api_unsupported" }
  | { status: "error"; message: string };

// ---------------------------------------------------------------------------
// Pure merge (unit-tested without DB / network)
// ---------------------------------------------------------------------------

function isCheckedInState(
  status: RegistrationStatus | string | null | undefined,
  checkInAt: Date | null | undefined,
): boolean {
  return status === "CHECKED_IN" || Boolean(checkInAt);
}

/**
 * Merge Luma-mapped check-in onto an existing Registration row.
 *
 * Rules:
 * 1. Luma CANCELLED / refunded always wins status (never delete).
 * 2. Once COS is CHECKED_IN (or has checkInAt), never demote to CONFIRMED/PENDING
 *    when Luma still shows "approved" without check-in — COS owns the door.
 * 3. Luma CHECKED_IN promotes COS CONFIRMED/PENDING → CHECKED_IN.
 * 4. Prefer existing checkInAt when both are set (stable offline capture time).
 */
export function mergeLumaCheckInState(params: {
  existing: CheckInSnapshot | null | undefined;
  fromLuma: CheckInSnapshot;
}): LumaCheckInMergeResult {
  const existing = params.existing ?? null;
  const fromLuma = params.fromLuma;

  if (fromLuma.status === "CANCELLED") {
    return {
      status: "CANCELLED",
      // Preserve historical door time for audit; status is still CANCELLED.
      checkInAt: existing?.checkInAt ?? fromLuma.checkInAt ?? null,
      preservedCosCheckIn: false,
      becameCheckedIn: false,
    };
  }

  const existingCheckedIn = existing
    ? isCheckedInState(existing.status, existing.checkInAt)
    : false;
  const lumaCheckedIn = isCheckedInState(fromLuma.status, fromLuma.checkInAt);

  if (existingCheckedIn) {
    return {
      status: "CHECKED_IN",
      checkInAt: existing!.checkInAt ?? fromLuma.checkInAt ?? null,
      preservedCosCheckIn: !lumaCheckedIn,
      becameCheckedIn: false,
    };
  }

  if (lumaCheckedIn) {
    return {
      status: "CHECKED_IN",
      checkInAt: fromLuma.checkInAt,
      preservedCosCheckIn: false,
      becameCheckedIn: true,
    };
  }

  return {
    status: fromLuma.status,
    checkInAt: null,
    preservedCosCheckIn: false,
    becameCheckedIn: false,
  };
}

/** True when a transition should emit checkin.completed (idempotent key per reg). */
export function shouldEmitCheckInActivity(params: {
  previous: CheckInSnapshot | null | undefined;
  next: CheckInSnapshot;
}): boolean {
  if (params.next.status === "CANCELLED") return false;
  if (!isCheckedInState(params.next.status, params.next.checkInAt)) {
    return false;
  }
  const prev = params.previous;
  if (!prev) return true;
  return !isCheckedInState(prev.status, prev.checkInAt);
}

/**
 * Prefer Luma's door QR when present so COS scanners accept Luma badges.
 * Empty / whitespace → null (caller keeps cuid default).
 */
export function resolveLumaCheckInQrCode(
  guest: Pick<LumaGuest, "checkInQrCode"> | { checkInQrCode?: string | null },
): string | null {
  const code = guest.checkInQrCode?.trim() ?? "";
  if (!code) return null;
  // Bound to Registration.qrCode practical size (cuid-ish / QR payload).
  return code.slice(0, 190);
}

/**
 * Build activity input for a Luma→COS check-in transition.
 * Idempotency key matches COS door path so double-import cannot double-count.
 */
export function buildLumaCheckInActivity(params: {
  eventId: string;
  registrationId: string;
  firstName: string;
  lastName: string;
  email: string;
  checkInAt: Date | null;
  lumaGuestId: string;
  ticketTypeName?: string | null;
}): RecordActivityInput {
  const fullName = `${params.firstName} ${params.lastName}`.trim();
  return {
    eventId: params.eventId,
    name: ACTIVITY_EVENT_NAMES.checkInCompleted,
    summary: fullName ? `${fullName} checked in` : "Attendee checked in",
    subject: { kind: "registration", id: params.registrationId },
    fields: {
      email: params.email,
      firstName: params.firstName,
      lastName: params.lastName,
      attendeeName: fullName || null,
      ticketTypeName: params.ticketTypeName ?? null,
      checkInAt: params.checkInAt?.toISOString() ?? null,
      source: "luma",
      lumaGuestId: params.lumaGuestId,
    },
    actorType: "SYSTEM",
    actorId: "luma-checkin-sync",
    idempotencyKey: `${ACTIVITY_EVENT_NAMES.checkInCompleted}:${params.registrationId}`,
  };
}

// ---------------------------------------------------------------------------
// Outbound (COS → Luma) — fail-soft stub
// ---------------------------------------------------------------------------

/**
 * Attempt to mirror a COS door check-in back to Luma.
 *
 * Luma's public calendar API (OpenAPI) exposes guest approval updates but
 * **not** ticket/guest check-in writes. This always fails soft so COS door
 * latency and reliability never depend on Luma.
 */
export async function mirrorCosCheckInToLuma(params: {
  clerkUserId: string | null | undefined;
  status: RegistrationStatus | string;
  checkInAt?: Date | null;
  eventId?: string;
  registrationId?: string;
  /** Injectable for tests; production never needs a live client today. */
  attemptPush?: (args: {
    lumaGuestId: string;
  }) => Promise<LumaOutboundCheckInResult>;
}): Promise<LumaOutboundCheckInResult> {
  const lumaGuestId = parseLumaGuestIdFromClerkUserId(params.clerkUserId);
  if (!lumaGuestId) {
    return { status: "skipped", reason: "not_luma_registration" };
  }

  if (
    params.status !== "CHECKED_IN" &&
    !params.checkInAt
  ) {
    return { status: "skipped", reason: "not_checked_in" };
  }

  if (params.attemptPush) {
    try {
      return await params.attemptPush({ lumaGuestId });
    } catch (err) {
      // Never echo raw exception text — may contain env material in tests/prod.
      const raw =
        err instanceof Error ? err.message.slice(0, 200) : "mirror failed";
      const safeMessage = /api[_-]?key|x-luma-api-key|secret|bearer\s+/i.test(
        raw,
      )
        ? "Luma check-in mirror failed"
        : raw;
      log.warn("luma_checkin_mirror_failed", {
        scope: "luma-checkin-sync",
        eventId: params.eventId,
        registrationId: params.registrationId,
        // Guest id is a public Luma api id, not a secret.
        lumaGuestId: lumaGuestId.slice(0, 64),
        message: safeMessage,
      });
      return { status: "error", message: safeMessage };
    }
  }

  // Documented no-op: no public check-in write in Luma OpenAPI.
  log.info("luma_checkin_mirror_skipped", {
    scope: "luma-checkin-sync",
    reason: "api_unsupported",
    eventId: params.eventId,
    registrationId: params.registrationId,
    lumaGuestId: lumaGuestId.slice(0, 64),
  });
  return { status: "ok", mirrored: false, reason: "api_unsupported" };
}

/**
 * Apply merge to mapped import fields given an optional existing row.
 * Pure convenience used by the A2 importer.
 */
export function applyCheckInMergeToImport(params: {
  existing: {
    status: RegistrationStatus | string;
    checkInAt: Date | null;
  } | null;
  mappedStatus: RegistrationStatus;
  mappedCheckInAt: Date | null;
}): LumaCheckInMergeResult {
  return mergeLumaCheckInState({
    existing: params.existing
      ? {
          status: params.existing.status as RegistrationStatus,
          checkInAt: params.existing.checkInAt,
        }
      : null,
    fromLuma: {
      status: params.mappedStatus,
      checkInAt: params.mappedCheckInAt,
    },
  });
}
