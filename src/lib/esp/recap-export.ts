/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv-facing export helpers for AI session recaps (#166).
 *
 * Contact sync lives in providers/beehiiv.ts. This module only formats
 * newsletter-ready markdown so organizers can paste into Beehiiv drafts
 * without auto-publishing anywhere.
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
