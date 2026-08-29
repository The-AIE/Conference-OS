/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Event-scoped BoothSpace availability (#992).
 *
 * RETIRED booths stay in the database so the number is reserved, but they
 * are not sellable inventory: exclude them from assignment counts/lists.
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
