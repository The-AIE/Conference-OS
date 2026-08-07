/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Duplicate detection for EventBrite imports (#1142).
 *
 * Two independent keys (checked in this order):
 * 1. `eventbriteAttendeeId` uniqueness (stable EB id — primary idempotency key)
 * 2. `(email, eventId)` — same person already registered natively or via prior import
 *
 * Pure: callers supply the existing registration index; no DB here.
 */

import type { DedupeDecision, NormalizedEventbriteAttendee } from "./types";
import { normalizeEmail } from "./normalize";

export interface ExistingRegistrationIndexRow {
  id: string;
  email: string;
  eventbriteAttendeeId: string | null;
}

export interface ExistingRegistrationIndex {
  byEventbriteAttendeeId: Map<string, ExistingRegistrationIndexRow>;
  byEmail: Map<string, ExistingRegistrationIndexRow>;
}

/**
 * Build an in-memory index from existing Registration rows for one event.
 */
export function buildExistingRegistrationIndex(
  rows: ReadonlyArray<ExistingRegistrationIndexRow>,
): ExistingRegistrationIndex {
  const byEventbriteAttendeeId = new Map<string, ExistingRegistrationIndexRow>();
  const byEmail = new Map<string, ExistingRegistrationIndexRow>();
  for (const row of rows) {
    if (row.eventbriteAttendeeId) {
      byEventbriteAttendeeId.set(row.eventbriteAttendeeId, row);
    }
    const email = normalizeEmail(row.email);
    if (email && !byEmail.has(email)) {
      byEmail.set(email, row);
    }
  }
  return { byEventbriteAttendeeId, byEmail };
}

/**
 * Decide whether a normalized attendee should create a new Registration.
 * Idempotent: re-running import against the same index yields skip forever.
 */
export function decideDedupe(
  attendee: NormalizedEventbriteAttendee,
  index: ExistingRegistrationIndex,
): DedupeDecision {
  const byId = index.byEventbriteAttendeeId.get(attendee.eventbriteAttendeeId);
  if (byId) {
    return {
      skip: true,
      reason: "eventbriteAttendeeId",
      existingRegistrationId: byId.id,
    };
  }

  const email = normalizeEmail(attendee.email);
  const byEmail = email ? index.byEmail.get(email) : undefined;
  if (byEmail) {
    return {
      skip: true,
      reason: "email+event",
      existingRegistrationId: byEmail.id,
    };
  }

  return { skip: false, reason: null };
}

/**
 * After a successful create, update the index so later rows in the same
 * batch also see the new registration (batch-internal idempotency).
 */
export function recordCreatedInIndex(
  index: ExistingRegistrationIndex,
  attendee: NormalizedEventbriteAttendee,
  registrationId: string,
): void {
  const row: ExistingRegistrationIndexRow = {
    id: registrationId,
    email: attendee.email,
    eventbriteAttendeeId: attendee.eventbriteAttendeeId,
  };
  index.byEventbriteAttendeeId.set(attendee.eventbriteAttendeeId, row);
  const email = normalizeEmail(attendee.email);
  if (email) index.byEmail.set(email, row);
}
