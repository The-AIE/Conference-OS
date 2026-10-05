/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';

/**
 * SQL twin of evaluateSupportSlaState for queries whose case/queue aliases are
 * `c` and `q`. COALESCE keeps NOT(predicate) a true logical complement.
 */
export function supportSlaBreachedSql(now: Date): Prisma.Sql {
  return Prisma.sql`(
    c.status = 'OPEN'
    AND c."firstResponseAt" IS NULL
    AND COALESCE(q."slaMinutes", 0) > 0
    AND c."createdAt" + (COALESCE(q."slaMinutes", 0) * interval '1 minute') <= ${now}
  )`;
}

export function supportSlaDueAtSql(): Prisma.Sql {
  return Prisma.sql`CASE
    WHEN c.status = 'OPEN'
      AND c."firstResponseAt" IS NULL
      AND COALESCE(q."slaMinutes", 0) > 0
      THEN c."createdAt" + (q."slaMinutes" * interval '1 minute')
    ELSE NULL
  END`;
}
