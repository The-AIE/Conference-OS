/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure session sign-up + waitlist helpers (issue #138).
 *
 * Capacity resolution:
 *   Session.capacityOverride when set → else room.capacity when roomId set
 *   → otherwise unlimited (null). Sign-up UI is offered only when capacity
 *   is a positive finite number (capacity-limited = sign-up required).
 *
 * One-per-timeslot (optional): when a session's tags include
 * {@link ONE_PER_TIMESLOT_TAG}, an attendee may not hold another active
 * reservation that overlaps this session's time window.
 *
 * No server / Prisma imports — shared by public actions, organizer roster,
 * and unit tests. Capacity race safety lives in the action layer
 * (transaction + row lock + conditional status).
 */

export type SessionSignupStatusValue =
  | 'SIGNED_UP'
  | 'WAITLISTED'
  | 'CANCELLED';

/** Session.tags value that enables optional one-reservation-per-time-slot. */
export const ONE_PER_TIMESLOT_TAG = 'one-per-timeslot' as const;

/** Statuses that still hold a seat or waitlist slot. */
export const ACTIVE_SESSION_SIGNUP_STATUSES: readonly SessionSignupStatusValue[] =
  ['SIGNED_UP', 'WAITLISTED'] as const;

export function isActiveSessionSignupStatus(
  status: string
): status is 'SIGNED_UP' | 'WAITLISTED' {
  return status === 'SIGNED_UP' || status === 'WAITLISTED';
}

/**
 * Resolve effective session capacity for display / lint.
 * Prefers Session.capacityOverride, then room.capacity.
 * Returns a positive integer, or `null` when unlimited / unknown.
 */
export function resolveSessionCapacity(
  capacityOverride: number | null | undefined,
  roomCapacity: number | null | undefined
): number | null {
  if (
    capacityOverride != null &&
    Number.isFinite(capacityOverride) &&
    Number.isInteger(capacityOverride) &&
    capacityOverride > 0
  ) {
    return capacityOverride;
  }
  if (
    roomCapacity != null &&
    Number.isFinite(roomCapacity) &&
    Number.isInteger(roomCapacity) &&
    roomCapacity > 0
  ) {
    return roomCapacity;
  }
  return null;
}

/**
 * Capacity used for attendee sign-up + waitlist enforcement.
 *
 * Sign-up is opt-in via Session.capacityOverride (organizer "require
 * sign-up" sets this, defaulting to room capacity). Room capacity alone
 * does not open reservations — otherwise every talk in a large room would
 * force sign-up. Schema still documents room as the default for the
 * override value.
 */
export function resolveSignupCapacity(
  capacityOverride: number | null | undefined
): number | null {
  if (
    capacityOverride != null &&
    Number.isFinite(capacityOverride) &&
    Number.isInteger(capacityOverride) &&
    capacityOverride > 0
  ) {
    return capacityOverride;
  }
  return null;
}

/** True when the session has a positive finite capacity (sign-up eligible). */
export function sessionHasCapacity(capacity: number | null | undefined): boolean {
  return capacity != null && Number.isFinite(capacity) && capacity > 0;
}

/** Sign-up required when organizer set a positive capacityOverride. */
export function sessionRequiresSignup(
  capacityOverride: number | null | undefined
): boolean {
  return sessionHasCapacity(resolveSignupCapacity(capacityOverride));
}

/**
 * Resolve whether session seat sign-ups are product-enabled (#726).
 *
 * Two-level control:
 * - `Event.sessionSignupsEnabled` — event-wide default (default OFF).
 * - `Session.signupsEnabled` — per-session override; null inherits the event.
 *
 * Resolution: session override wins when non-null; otherwise event default.
 * Missing / null / false event default is off (fail closed).
 */
export function isSessionSignupsEnabled(
  eventSessionSignupsEnabled: boolean | null | undefined,
  sessionSignupsEnabled: boolean | null | undefined
): boolean {
  if (sessionSignupsEnabled === true) return true;
  if (sessionSignupsEnabled === false) return false;
  return eventSessionSignupsEnabled === true;
}

/**
 * Whether the public session page should offer reserve/waitlist UI.
 * Requires both the product flag (effective) and capacity-limited sign-up.
 */
export function shouldOfferSessionSignup(input: {
  eventSessionSignupsEnabled: boolean | null | undefined;
  sessionSignupsEnabled: boolean | null | undefined;
  capacityOverride: number | null | undefined;
}): boolean {
  return (
    isSessionSignupsEnabled(
      input.eventSessionSignupsEnabled,
      input.sessionSignupsEnabled
    ) && sessionRequiresSignup(input.capacityOverride)
  );
}

/** Error when a reservation is attempted while sign-ups are disabled. */
export const SESSION_SIGNUPS_DISABLED_ERROR =
  'Session sign-ups are disabled for this session.';

export function sessionEnforcesOnePerTimeslot(
  tags: readonly string[] | null | undefined
): boolean {
  if (!tags || tags.length === 0) return false;
  return tags.includes(ONE_PER_TIMESLOT_TAG);
}

/** Merge tags while adding/removing the one-per-timeslot flag. */
export function withOnePerTimeslotTag(
  tags: readonly string[] | null | undefined,
  enabled: boolean
): string[] {
  const base = (tags ?? []).filter((t) => t !== ONE_PER_TIMESLOT_TAG);
  if (enabled) return [...base, ONE_PER_TIMESLOT_TAG];
  return base;
}

export interface SignupStatusCounts {
  signedUp: number;
  waitlisted: number;
  cancelled: number;
}

/** Count signups by status. Unknown statuses are ignored. */
export function countSignupStatuses(
  rows: readonly { status: string }[]
): SignupStatusCounts {
  let signedUp = 0;
  let waitlisted = 0;
  let cancelled = 0;
  for (const row of rows) {
    if (row.status === 'SIGNED_UP') signedUp += 1;
    else if (row.status === 'WAITLISTED') waitlisted += 1;
    else if (row.status === 'CANCELLED') cancelled += 1;
  }
  return { signedUp, waitlisted, cancelled };
}

/**
 * Remaining seats for new SIGNED_UP entries. `null` when unlimited.
 * Never negative.
 */
export function remainingSpots(
  signedUpCount: number,
  capacity: number | null | undefined
): number | null {
  if (!sessionHasCapacity(capacity)) return null;
  const signed = Math.max(0, Math.floor(signedUpCount));
  return Math.max(0, Math.floor(capacity!) - signed);
}

/**
 * Decide status for a new signup given current SIGNED_UP count and capacity.
 * Unlimited capacity always yields SIGNED_UP.
 * At or over capacity yields WAITLISTED.
 *
 * Concurrent safety: callers must evaluate this inside a transaction that
 * serializes on the session row (SELECT … FOR UPDATE) so the count cannot
 * race past capacity for SIGNED_UP seats.
 */
export function decideSignupStatus(
  signedUpCount: number,
  capacity: number | null | undefined
): 'SIGNED_UP' | 'WAITLISTED' {
  if (!sessionHasCapacity(capacity)) return 'SIGNED_UP';
  const signed = Math.max(0, Math.floor(signedUpCount));
  return signed < Math.floor(capacity!) ? 'SIGNED_UP' : 'WAITLISTED';
}

/**
 * Simulates concurrent reservation attempts against a shared counter.
 * Models the DB guard: each attempt reads the current SIGNED_UP count
 * under an exclusive lock, then assigns status. Used by unit tests to
 * prove the Nth+1 seat cannot oversell.
 */
export function simulateConcurrentReservations(input: {
  capacity: number;
  attempts: number;
}): { signedUp: number; waitlisted: number; statuses: Array<'SIGNED_UP' | 'WAITLISTED'> } {
  const statuses: Array<'SIGNED_UP' | 'WAITLISTED'> = [];
  let signedUp = 0;
  let waitlisted = 0;
  for (let i = 0; i < input.attempts; i += 1) {
    const status = decideSignupStatus(signedUp, input.capacity);
    statuses.push(status);
    if (status === 'SIGNED_UP') signedUp += 1;
    else waitlisted += 1;
  }
  return { signedUp, waitlisted, statuses };
}

/**
 * Half-open interval overlap: [startA, endA) overlaps [startB, endB).
 */
export function timeRangesOverlap(
  startA: Date | string,
  endA: Date | string,
  startB: Date | string,
  endB: Date | string
): boolean {
  const a0 = new Date(startA).getTime();
  const a1 = new Date(endA).getTime();
  const b0 = new Date(startB).getTime();
  const b1 = new Date(endB).getTime();
  if (![a0, a1, b0, b1].every(Number.isFinite)) return false;
  return a0 < b1 && b0 < a1;
}

/**
 * When one-per-timeslot is enabled, returns the conflicting session id if
 * the attendee already holds an active reservation that overlaps.
 */
export function findOverlappingReservation(input: {
  enforce: boolean;
  targetStart: Date | string;
  targetEnd: Date | string;
  /** Other sessions the attendee is actively signed up / waitlisted for. */
  activeReservations: readonly {
    sessionId: string;
    startTime: Date | string;
    endTime: Date | string;
  }[];
}): string | null {
  if (!input.enforce) return null;
  for (const row of input.activeReservations) {
    if (
      timeRangesOverlap(
        input.targetStart,
        input.targetEnd,
        row.startTime,
        row.endTime
      )
    ) {
      return row.sessionId;
    }
  }
  return null;
}

/**
 * 1-based waitlist position for `signupId` among WAITLISTED rows ordered by
 * createdAt ascending (FIFO). Returns null when not on the waitlist.
 */
export function waitlistPosition(
  waitlistedOrdered: readonly {
    id: string;
    status?: string;
    createdAt?: Date | string;
  }[],
  signupId: string
): number | null {
  const ordered = [...waitlistedOrdered]
    .filter((row) => row.status == null || row.status === 'WAITLISTED')
    .sort((a, b) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
  const index = ordered.findIndex((row) => row.id === signupId);
  return index === -1 ? null : index + 1;
}

/**
 * Head of the FIFO waitlist (oldest WAITLISTED by createdAt, then id).
 * Returns null when empty.
 */
export function headOfWaitlist(
  waitlisted: readonly {
    id: string;
    status?: string;
    createdAt?: Date | string;
  }[]
): string | null {
  const ordered = [...waitlisted]
    .filter((row) => row.status == null || row.status === 'WAITLISTED')
    .sort((a, b) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
  return ordered[0]?.id ?? null;
}

/**
 * Whether cancelling a signup should promote the waitlist head.
 * Promote only when the cancelled row held a SIGNED_UP seat.
 */
export function shouldPromoteOnCancel(
  cancelledStatus: string
): cancelledStatus is 'SIGNED_UP' {
  return cancelledStatus === 'SIGNED_UP';
}

/**
 * Pure cancel+promote planner for tests and action orchestration.
 * Given current active rows and the id being cancelled, returns the
 * operations to apply in one transaction.
 */
export function planCancelAndPromote(input: {
  signupId: string;
  /** False when the effective session sign-up product flag is disabled. */
  allowPromotion?: boolean;
  signups: readonly {
    id: string;
    status: string;
    createdAt?: Date | string;
  }[];
}): {
  cancelId: string | null;
  promoteId: string | null;
  /** Error when the signup is missing or already cancelled. */
  error?: string;
} {
  const target = input.signups.find((s) => s.id === input.signupId);
  if (!target) {
    return { cancelId: null, promoteId: null, error: 'Signup not found' };
  }
  if (target.status === 'CANCELLED') {
    return {
      cancelId: null,
      promoteId: null,
      error: 'Signup is already cancelled',
    };
  }

  const remaining = input.signups.filter((s) => s.id !== input.signupId);
  const promoteId =
    input.allowPromotion !== false && shouldPromoteOnCancel(target.status)
    ? headOfWaitlist(remaining.filter((s) => s.status === 'WAITLISTED'))
    : null;

  return { cancelId: target.id, promoteId };
}

/** Human-readable fill line for capacity-limited sessions. */
export function formatSignupSummary(
  signedUpCount: number,
  waitlistedCount: number,
  capacity: number | null | undefined
): string {
  const signed = Math.max(0, Math.floor(signedUpCount));
  const waitlisted = Math.max(0, Math.floor(waitlistedCount));
  if (!sessionHasCapacity(capacity)) {
    if (signed === 0 && waitlisted === 0) return 'No capacity limit';
    return waitlisted > 0
      ? `${signed} signed up · ${waitlisted} waitlisted (unlimited)`
      : `${signed} signed up (unlimited)`;
  }
  const cap = Math.floor(capacity!);
  const base = `${signed} / ${cap} filled`;
  if (waitlisted > 0) return `${base} · ${waitlisted} waitlisted`;
  return base;
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface SessionSignupInput {
  sessionId: string;
  name: string;
  email: string;
}

export interface ParsedSessionSignup {
  sessionId: string;
  name: string;
  email: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validate public session sign-up form fields. */
export function parseSessionSignupInput(
  input: SessionSignupInput
): ParseResult<ParsedSessionSignup> {
  const sessionId = (input.sessionId ?? '').trim();
  if (!sessionId) return { ok: false, error: 'Session is required' };

  const name = (input.name ?? '').trim();
  if (name.length < 2) {
    return { ok: false, error: 'Name must be at least 2 characters' };
  }
  if (name.length > 200) {
    return { ok: false, error: 'Name must be 200 characters or fewer' };
  }

  const email = (input.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 320) {
    return { ok: false, error: 'Please enter a valid email address' };
  }

  return { ok: true, value: { sessionId, name, email } };
}

/** CSV escape a single field. */
function csvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Build a CSV roster export for organizer download / check-in feed.
 */
export function buildSessionSignupsCsv(
  rows: readonly {
    sessionTitle: string;
    sessionId: string;
    name: string;
    email: string;
    status: string;
    clerkUserId?: string | null;
    createdAt: Date | string;
  }[]
): string {
  const header = [
    'session_title',
    'session_id',
    'name',
    'email',
    'status',
    'clerk_user_id',
    'created_at',
  ];
  const lines = [header.join(',')];
  for (const row of rows) {
    const created =
      typeof row.createdAt === 'string'
        ? row.createdAt
        : row.createdAt.toISOString();
    lines.push(
      [
        csvField(row.sessionTitle),
        csvField(row.sessionId),
        csvField(row.name),
        csvField(row.email),
        csvField(row.status),
        csvField(row.clerkUserId ?? ''),
        csvField(created),
      ].join(',')
    );
  }
  return lines.join('\n') + '\n';
}

export interface WaitlistPromotionNotice {
  eventId: string;
  sessionId: string;
  promotedSignupId: string;
  promotedEmail?: string | null;
  promotedName?: string | null;
  cancelledSignupId: string;
}

/**
 * Notification hook for waitlist auto-promotion.
 * Logs structured payload today; wire Resend (or inngest) here later
 * without changing call sites.
 */
export function notifyWaitlistPromotion(notice: WaitlistPromotionNotice): void {
  // Pure module (no server imports) — keep console until a client-safe logger exists.
  // eslint-disable-next-line no-console -- #1322: needs judgment (pure module)
  console.info(
    '[session-signups] waitlist-promoted',
    JSON.stringify({
      type: 'session_signup.waitlist_promoted',
      ...notice,
      at: new Date().toISOString(),
    })
  );
}
