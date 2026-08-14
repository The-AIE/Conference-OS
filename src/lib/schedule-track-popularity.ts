/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { ScheduleTrackPopularity } from '@/lib/schedule-lint';

export const TRACK_POPULARITY_LOOKBACK_DAYS = 90;

export async function loadScheduleTrackPopularity({
  eventId,
  trackIds,
  now = new Date()
}: {
  eventId: string;
  trackIds: readonly string[];
  now?: Date;
}): Promise<ScheduleTrackPopularity> {
  const uniqueTrackIds = [...new Set(trackIds)].sort((left, right) => left.localeCompare(right));
  const emptyCounts = Object.fromEntries(uniqueTrackIds.map((trackId) => [trackId, 0]));

  if (uniqueTrackIds.length === 0) {
    return {
      available: true,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId: emptyCounts
    };
  }

  const suffixesByTrackId = new Map(
    uniqueTrackIds.map((trackId) => [trackId, `/tracks/${encodeURIComponent(trackId)}`])
  );
  const since = new Date(now.getTime() - TRACK_POPULARITY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const trackPathRows = [...suffixesByTrackId].map(
    ([trackId, suffix]) => Prisma.sql`(${trackId}, ${suffix})`
  );

  try {
    const groupedViews = await prisma.$queryRaw<
      Array<{ trackId: string; uniqueVisitors: bigint | number }>
    >(Prisma.sql`
      WITH "trackPaths" ("trackId", "suffix") AS (
        VALUES ${Prisma.join(trackPathRows)}
      )
      SELECT tp."trackId", COUNT(DISTINCT pv."visitorId") AS "uniqueVisitors"
      FROM "PageView" AS pv
      JOIN "trackPaths" AS tp
        ON RIGHT(pv."path", LENGTH(tp."suffix")) = tp."suffix"
      WHERE pv."eventId" = ${eventId}
        AND pv."createdAt" >= ${since}
        AND pv."path" LIKE ${'/events/%'}
      GROUP BY tp."trackId"
    `);
    const uniqueVisitorsByTrackId = { ...emptyCounts };

    for (const group of groupedViews) {
      if (!suffixesByTrackId.has(group.trackId)) continue;

      const count =
        typeof group.uniqueVisitors === 'bigint'
          ? group.uniqueVisitors > BigInt(Number.MAX_SAFE_INTEGER)
            ? Number.MAX_SAFE_INTEGER
            : Number(group.uniqueVisitors)
          : group.uniqueVisitors;
      uniqueVisitorsByTrackId[group.trackId] = Number.isFinite(count)
        ? Math.max(0, Math.trunc(count))
        : 0;
    }

    return {
      available: true,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId
    };
  } catch {
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.warn('Schedule track popularity is unavailable; continuing without it.');
    return {
      available: false,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId: emptyCounts
    };
  }
}
