/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  ACTIVITY_FEED_PAGE_SIZE,
  mapDomainEventToFeedItem,
  namePrefixesForCategory,
  visibleCategories,
  type ActivityCategory,
  type ActivityFeedItem,
} from '@/lib/activity-feed';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  sliceCursorPage,
  type CursorPageResult,
} from '@/lib/list-pagination';

/**
 * Keyset page of organizer activity for one event (#790).
 *
 * Reads `DomainEvent` rows scoped to the conference. Categories the organizer
 * has hidden are excluded at query time so pagination stays correct at scale.
 * Names that do not map to a feed category (heartbeat, link checks, …) never
 * enter the result set.
 */
export async function getActivityFeedPage(options: {
  eventId: string;
  eventSlug: string;
  /** Categories the organizer wants hidden (empty = show all six). */
  hiddenCategories?: readonly ActivityCategory[];
  cursor?: string | null;
  pageSize?: number;
}): Promise<CursorPageResult<ActivityFeedItem>> {
  const pageSize = Math.min(
    100,
    Math.max(1, options.pageSize ?? ACTIVITY_FEED_PAGE_SIZE)
  );
  const visible = visibleCategories(options.hiddenCategories ?? []);

  // All categories hidden → empty page (still valid, not an error).
  if (visible.length === 0) {
    return {
      rows: [],
      pageSize,
      total: null,
      hasMore: false,
      nextCursor: null,
    };
  }

  const nameOr: Prisma.DomainEventWhereInput[] = [];
  for (const cat of visible) {
    for (const prefix of namePrefixesForCategory(cat)) {
      nameOr.push({ name: { startsWith: prefix } });
    }
    // Exact bare tokens used by a few write paths.
    if (cat === 'registration') {
      nameOr.push({ name: 'registration' });
    }
  }

  const andParts: Prisma.DomainEventWhereInput[] = [
    { eventId: options.eventId },
    { OR: nameOr },
  ];

  const decoded = decodeKeysetCursor(options.cursor ?? null);
  if (decoded?.v) {
    const cursorDate = new Date(decoded.v);
    if (!Number.isNaN(cursorDate.getTime())) {
      andParts.push({
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: decoded.id } },
        ],
      });
    }
  }

  const rowsPlusOne = await prisma.domainEvent.findMany({
    where: { AND: andParts },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: pageSize + 1,
    select: {
      id: true,
      name: true,
      payload: true,
      actorType: true,
      actorId: true,
      createdAt: true,
    },
  });

  const sliced = sliceCursorPage(rowsPlusOne, pageSize, (last) =>
    encodeKeysetCursor({
      v: last.createdAt.toISOString(),
      id: last.id,
    })
  );

  const rows: ActivityFeedItem[] = [];
  for (const row of sliced.rows) {
    const item = mapDomainEventToFeedItem({
      id: row.id,
      name: row.name,
      payload: row.payload,
      actorType: row.actorType,
      actorId: row.actorId,
      createdAt: row.createdAt,
      eventSlug: options.eventSlug,
    });
    if (item) rows.push(item);
  }

  return {
    rows,
    pageSize,
    total: null,
    hasMore: sliced.hasMore,
    nextCursor: sliced.nextCursor,
  };
}
