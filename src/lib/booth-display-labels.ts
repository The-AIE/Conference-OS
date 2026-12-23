/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share plain-language booth labels between inventory administration and sponsor selection without
 * changing stored enums. Display both HELD and ASSIGNED as Claimed because the
 * temporary-versus-confirmed workflow distinction is internal.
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
