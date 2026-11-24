/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { EventStatus } from '@prisma/client';

/**
 * Whether an event's save-the-date page accepts interest signups.
 *
 * The save-the-date page shows its signup form for every event except a
 * cancelled or completed one. Both that page and the schedule "coming soon"
 * state call this, so the link and the form never disagree. A missing status
 * fails closed.
 */
export function acceptsSaveTheDateSignups(
  status: EventStatus | null | undefined,
): boolean {
  switch (status) {
    case 'DRAFT':
    case 'COMING_SOON':
    case 'PUBLISHED':
      return true;
    case 'CANCELLED':
    case 'COMPLETED':
      return false;
    default:
      return false;
  }
}
