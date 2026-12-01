/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from '@prisma/client';

/** Site-wide discovery includes published and completed PUBLIC/legacy-null events. */
export function publicEventListingWhere() {
  // Keep OR and status nested so a caller's search or narrower status cannot replace them.
  return { AND: [
    { OR: [{ visibility: null }, { visibility: 'PUBLIC' }] },
    { status: { in: ['PUBLISHED', 'COMPLETED'] } },
  ] } satisfies Prisma.EventWhereInput;
}
