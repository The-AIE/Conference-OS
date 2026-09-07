/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Honest public availability / scarcity messaging for event cards and
 * registration surfaces (#269). Pure helpers — no I/O.
 *
 * Rules:
 * - Never advertise "0 registered" (no social proof when empty).
 * - Never show "N of N remaining" when capacity is effectively unlimited
 *   or still plentiful — that signals low demand and invents no urgency.
 * - Surface remaining count only when supply is meaningfully limited.
 * - Sold out vs plenty available are explicit, non-alarmist states.
 */

/** Absolute remaining-spot ceiling for showing scarcity copy. */
export const SCARCITY_REMAINING_CAP = 50;

/** Fractional remaining of capacity for showing scarcity (10%). */
export const SCARCITY_REMAINING_FRACTION = 0.1;

/** Minimum confirmed/occupied count before public "registered" social proof. */
const MIN_REGISTERED_FOR_SOCIAL_PROOF = 1;

export type CapacityAvailabilityState =
  | "sold-out"
  | "limited"
  | "open"
  | "uncapped"
  /** Event ended / registration closed (#745) — never "Registration open". */
  | "closed";

export type CapacityAvailabilityMessage = {
  state: CapacityAvailabilityState;
  remaining: number | null;
  capacity: number | null;
  /** Public copy — always honest, never fake scarcity. */
  message: string;
  /** True when the remaining count is part of the public message. */
  showScarcity: boolean;
};

function normalizeNonNegativeInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/**
 * Whether remaining inventory is scarce enough to surface publicly.
 *
 * True when remaining is above zero and either:
 * - remaining ≤ {@link SCARCITY_REMAINING_CAP}, or
 * - remaining ≤ {@link SCARCITY_REMAINING_FRACTION} of capacity
 *
 * Exception: when the pool is still completely unsold (`remaining === capacity`)
 * and capacity itself is larger than a tiny room, we treat it as plentiful so
 * we never advertise "Only 40 spots left" for an empty 40-cap event. Tiny
 * events (capacity ≤ 10) may still surface the real small pool size.
 */
export function isMeaningfullyLimited(
  remaining: number,
  capacity: number
): boolean {
  const rem = normalizeNonNegativeInt(remaining);
  const cap = normalizeNonNegativeInt(capacity);
  if (cap <= 0) return rem <= 0;
  if (rem <= 0) return true;

  const hitsAbsolute = rem <= SCARCITY_REMAINING_CAP;
  const hitsFraction = rem <= cap * SCARCITY_REMAINING_FRACTION;
  if (!hitsAbsolute && !hitsFraction) return false;

  // Full inventory still available: only claim scarcity for truly tiny pools.
  if (rem === cap && cap > 10) return false;

  return true;
}

/**
 * Event-level capacity banner copy for public register / tickets surfaces.
 *
 * When `registrationClosed` is true (past endDate, COMPLETED, or CANCELLED —
 * see {@link isEventRegistrationClosed} in `external-ticket`), capacity is
 * irrelevant: never claim "Registration open" / scarcity for a closed event.
 */
export function getCapacityAvailabilityMessage(input: {
  capacity: number | null | undefined;
  occupied: number;
  /**
   * #745: event ended or registration closed. Callers should derive this from
   * the shared predicate (`isEventRegistrationClosed`) so hero labels, share
   * buttons, and register CTAs stay consistent.
   */
  registrationClosed?: boolean;
}): CapacityAvailabilityMessage {
  const occupied = normalizeNonNegativeInt(input.occupied);
  const rawCapacity = input.capacity;
  const capacityNormalized =
    rawCapacity == null || !Number.isFinite(rawCapacity) || rawCapacity <= 0
      ? null
      : normalizeNonNegativeInt(rawCapacity);

  if (input.registrationClosed) {
    return {
      state: "closed",
      remaining:
        capacityNormalized == null
          ? null
          : Math.max(0, capacityNormalized - occupied),
      capacity: capacityNormalized,
      message: "Registration closed",
      showScarcity: false,
    };
  }

  if (capacityNormalized == null) {
    return {
      state: "uncapped",
      remaining: null,
      capacity: null,
      message: "Registration open",
      showScarcity: false,
    };
  }

  const capacity = capacityNormalized;
  const remaining = Math.max(0, capacity - occupied);

  if (remaining <= 0) {
    return {
      state: "sold-out",
      remaining: 0,
      capacity,
      message: "Sold out",
      showScarcity: false,
    };
  }

  if (isMeaningfullyLimited(remaining, capacity)) {
    const message =
      remaining === 1
        ? "Only 1 spot left"
        : `Only ${remaining} spots left`;
    return {
      state: "limited",
      remaining,
      capacity,
      message,
      showScarcity: true,
    };
  }

  return {
    state: "open",
    remaining,
    capacity,
    message: "Registration open",
    showScarcity: false,
  };
}

/**
 * Public "N registered" social proof. Returns null when the count is
 * zero or otherwise not meaningful (hides "0 registered").
 */
export function formatPublicRegisteredCount(count: number): string | null {
  const n = normalizeNonNegativeInt(count);
  if (n < MIN_REGISTERED_FOR_SOCIAL_PROOF) return null;
  return n === 1 ? "1 registered" : `${n} registered`;
}

/**
 * Build the event-card meta line (`registered · sessions · tracks`).
 * Omits the registered segment when social proof is not yet meaningful.
 */
export function formatEventCardStatsLine(input: {
  registered: number;
  sessions: number;
  tracks: number;
}): string {
  const parts: string[] = [];
  const registered = formatPublicRegisteredCount(input.registered);
  if (registered) parts.push(registered);
  parts.push(
    `${normalizeNonNegativeInt(input.sessions)} sessions`,
    `${normalizeNonNegativeInt(input.tracks)} tracks`
  );
  return parts.join(" · ");
}

/**
 * Per-ticket remaining label on the public register form.
 * Returns null when remaining is plentiful (hide raw inventory), or a
 * short scarcity / sold-out string when useful.
 */
export function formatTicketRemainingLabel(input: {
  remaining: number;
  quantity: number | null | undefined;
}): string | null {
  const remaining = normalizeNonNegativeInt(input.remaining);
  const quantity =
    input.quantity == null || !Number.isFinite(input.quantity)
      ? null
      : normalizeNonNegativeInt(input.quantity);

  if (remaining <= 0) return "Sold out";

  if (quantity == null || quantity <= 0) {
    // Unknown pool size — never invent "X available" noise.
    return null;
  }

  if (!isMeaningfullyLimited(remaining, quantity)) {
    return null;
  }

  return remaining === 1 ? "Only 1 left" : `Only ${remaining} left`;
}

/**
 * Default-private publication boundary for exact per-tier inventory (#1832).
 * Keep this separate from the scarcity formatter so callers cannot mistake a
 * real count for permission to disclose it.
 */
export function formatPublishedTicketRemainingLabel(input: {
  publishRemainingCount: boolean;
  remaining: number;
  quantity: number | null | undefined;
}): string | null {
  if (input.publishRemainingCount !== true) return null;
  return formatTicketRemainingLabel(input);
}
