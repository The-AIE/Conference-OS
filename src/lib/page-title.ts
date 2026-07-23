/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** Canonical public page title separator (em dash). */
export const TITLE_SEP = ' — ';

/**
 * Build a consistent document title: `Page — Event name`.
 * Falls back to the page label alone when the event name is missing.
 */
export function eventPageTitle(
  page: string,
  eventName?: string | null
): string {
  const label = page.trim();
  const name = eventName?.trim();
  if (!name) return label;
  return `${label}${TITLE_SEP}${name}`;
}
