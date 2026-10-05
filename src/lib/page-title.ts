/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
