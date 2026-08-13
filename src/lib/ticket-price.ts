/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * `TicketType.price` is stored as integer **cents**. Forms and display use
 * **dollars**. Use these converters everywhere so the two never diverge again
 * (see #289 / the #277 config audit: the settings ticket form was saving raw
 * dollars into the cents column, pricing tickets 100x too low).
 */

/** Dollars (possibly fractional / NaN from an input) → integer cents. */
export function dollarsToCents(dollars: number): number {
  const value = Number.isFinite(dollars) ? dollars : 0;
  return Math.round(Math.max(0, value) * 100);
}

/** Integer cents → dollars. */
export function centsToDollars(cents: number): number {
  return (Number.isFinite(cents) ? cents : 0) / 100;
}

/** Integer cents → `$X.XX` display string. Null/undefined → em dash. */
export function formatCentsUsd(cents: number | null | undefined): string {
  if (cents == null) return '—';
  return `$${centsToDollars(cents).toFixed(2)}`;
}
