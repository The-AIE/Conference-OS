/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const PUBLIC_PREVIEW_BUDGETS = {
  featuredSessions: { shown: 6, fetched: 6 }, featuredKeynotes: { shown: 6, fetched: 6 },
  featuredSpeakers: { shown: 8, fetched: 1025 },
  paidSponsors: { shown: 12, fetched: 12 }, communityPartners: { shown: 12, fetched: 12 },
  attendeeOrganizations: { shown: 16, fetched: 17 },
  upcomingEvents: { shown: 6, fetched: 7 }, pastEvents: { shown: 6, fetched: 7 },
  // Allow ten source rows per displayed organization for historical repeats and missing logos.
  // Both limits are explicit; the source sentinel reports incomplete coverage even below 500 deduplicated entries.
  sitewideSponsors: { shown: 500, fetched: 5001 }, pastSpeakers: { shown: 12, fetched: 13 },
} as const;
