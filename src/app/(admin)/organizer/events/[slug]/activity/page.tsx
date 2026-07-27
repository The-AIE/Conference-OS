/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  parseHiddenCategoriesParam,
  type ActivityCategory,
} from '@/lib/activity-feed';
import { getActivityFeedPage } from '@/lib/activity-feed-server';
import { parseCursorParam, type SearchParamsRecord } from '@/lib/list-pagination';
import { ActivityFeedClient } from './activity-feed-client';

/** Best-effort Clerk id for per-organizer filter persistence (demo → local). */
async function resolveOrganizerKey(): Promise<string> {
  try {
    const { auth } = await import('@clerk/nextjs/server');
    const { userId } = await auth();
    if (userId) return userId;
  } catch {
    // Clerk unavailable or misconfigured — fall through.
  }
  return 'local';
}

export default async function ActivityFeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParamsRecord>;
}) {
  const [{ slug }, rawQuery] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const hideRaw = rawQuery.hide;
  const hiddenCategories: ActivityCategory[] =
    parseHiddenCategoriesParam(hideRaw);
  const { cursor, pageSize } = parseCursorParam(rawQuery);

  const [page, organizerKey] = await Promise.all([
    getActivityFeedPage({
      eventId: event.id,
      eventSlug: event.slug,
      hiddenCategories,
      cursor,
      pageSize,
    }),
    resolveOrganizerKey(),
  ]);

  return (
    <ActivityFeedClient
      eventName={event.name}
      eventSlug={event.slug}
      organizerKey={organizerKey}
      initialHidden={hiddenCategories}
      initialRows={page.rows}
      pageSize={page.pageSize}
      hasMore={page.hasMore}
      nextCursor={page.nextCursor}
    />
  );
}
