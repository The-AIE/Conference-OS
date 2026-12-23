/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Format session recaps as newsletter-ready markdown for manual Beehiiv drafts without publishing
 * automatically. Keep contact synchronization in providers/beehiiv.ts.
 */

export {
  buildBeehiivRecapExport,
  type SessionRecapExportRow,
} from '@/lib/session-recap';

/** Suggested filename for a downloadable Beehiiv paste package. */
export function beehiivRecapExportFilename(eventSlug: string): string {
  const safe = eventSlug.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${safe || 'event'}-session-recaps-beehiiv.md`;
}
