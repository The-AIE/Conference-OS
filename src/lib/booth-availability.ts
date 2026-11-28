/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep RETIRED booth rows to reserve their numbers, but exclude them from sellable inventory and
 * assignment counts.
 */

export function effectiveBoothStatus(
  booth: { status: string; heldUntil?: Date | string | null },
  now: Date = new Date()
): string {
  if (booth.status === 'HELD' && booth.heldUntil && new Date(booth.heldUntil) < now) {
    return 'AVAILABLE';
  }
  return booth.status;
}

/** RETIRED is historical numbering, not inventory. */
export function isSellableBoothStatus(status: string): boolean {
  return status !== 'RETIRED';
}

export function countAvailableForAssignment<
  T extends { status: string; heldUntil?: Date | string | null },
>(booths: T[], now: Date = new Date()): { available: number; total: number } {
  const sellable = booths.filter((b) => isSellableBoothStatus(effectiveBoothStatus(b, now)));
  const available = sellable.filter((b) => effectiveBoothStatus(b, now) === 'AVAILABLE').length;
  return { available, total: sellable.length };
}
