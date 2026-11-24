/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { EventStatus } from '@prisma/client';

/**
 * Whether an event accepts save-the-date signups.
 *
 * True only for `COMING_SOON` and `PUBLISHED`. The schedule "coming soon"
 * link, the save-the-date page form, and the notify route's `save_the_date`
 * branch all call this, so a visitor never sees a form the API would reject.
 * A missing status fails closed. Dates do not matter: a `PUBLISHED` event
 * keeps accepting signups until its status moves to `COMPLETED`.
 */
export function acceptsSaveTheDateSignups(
  status: EventStatus | null | undefined,
): boolean {
  if (status == null) return false;
  switch (status) {
    case 'COMING_SOON':
    case 'PUBLISHED':
      return true;
    case 'DRAFT':
    case 'CANCELLED':
    case 'COMPLETED':
      return false;
    default:
      // A new EventStatus fails `tsc` here. An unexpected runtime value
      // still fails closed rather than being treated as open.
      status satisfies never;
      return false;
  }
}
