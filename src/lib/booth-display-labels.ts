/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Viewer-facing labels for the `BoothStatus` enum (#1600).
 *
 * The organizer booth-inventory admin and the public sponsor booth picker
 * both need to show a booth's claimed/available state as a badge. Rather
 * than surface the raw enum value, map it to plain language once here so
 * both surfaces stay in sync. Values stay as stored; only display strings
 * change.
 *
 * `HELD` (a sponsor has a temporary hold while confirming) and `ASSIGNED`
 * (a sponsor has confirmed the booth) both read as "Claimed" to an outside
 * viewer — the distinction is an internal workflow detail, not something a
 * sponsor picking a booth needs to reason about.
 */

/**
 * The `BoothStatus` enum values, kept in sync with prisma/schema.prisma.
 * Derived as a type from the labels map below so the two can't drift.
 */
const BOOTH_STATUS_LABELS = {
  AVAILABLE: 'Available',
  HELD: 'Claimed',
  ASSIGNED: 'Claimed',
  BLOCKED: 'Blocked',
  RETIRED: 'Retired',
} as const satisfies Record<string, string>;

export type BoothStatusValue = keyof typeof BOOTH_STATUS_LABELS;

/**
 * Human label for a `BoothStatus` enum value.
 * Unknown values fall back to a readable form of the raw value.
 */
export function boothStatusLabel(value: string): string {
  if (value in BOOTH_STATUS_LABELS) {
    return BOOTH_STATUS_LABELS[value as BoothStatusValue];
  }
  return humanizeFallback(value);
}

/**
 * Last-resort display for unmapped enum-like tokens:
 * `SOME_NEW_STATUS` → `Some new status`.
 */
function humanizeFallback(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'Unknown';
  const words = trimmed
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return trimmed;
  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}
