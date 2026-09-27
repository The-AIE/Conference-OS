/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import sessions2026 from '../../prisma/seed-data/sessions-2026.json';

interface LegacyTalkSource {
  title: string;
  /** Position among source talks sharing this title (source order is chronological). */
  ordinal: number;
  /** How many source talks share this title. */
  sameTitle: number;
}

function indexSources(rows: readonly { slug: string; title: string }[]) {
  const byTitle = new Map<string, string[]>();
  for (const row of rows) byTitle.set(row.title, [...(byTitle.get(row.title) ?? []), row.slug]);
  return new Map<string, LegacyTalkSource>(
    rows.map((row) => {
      const group = byTitle.get(row.title)!;
      return [row.slug, { title: row.title, ordinal: group.indexOf(row.slug), sameTitle: group.length }];
    }),
  );
}

/**
 * Source rows for sessions that may exist without `Session.slug`.
 *
 * `seedAllThingsAi2026Archive` (prisma/seed.ts) wrote the 2026 archive
 * without the source slug before it was persisted, so a database seeded
 * that way holds slugless rows. For those, the legacy slug is mapped back
 * to the source title from the same JSON the seed read; the one title that
 * appears twice is split by start-time order. The 2025 program only ever
 * arrives through scripts/import-ata-2025.mjs, which always writes the
 * slug, so it needs no fallback.
 */
const SLUGLESS_SOURCES: Record<string, Map<string, LegacyTalkSource>> = {
  'all-things-ai-2026': indexSources(sessions2026),
};

const sessionSelect = { id: true, startTime: true, endTime: true } as const;

async function findSluglessSession(eventId: string, eventSlug: string, slug: string) {
  const source = SLUGLESS_SOURCES[eventSlug]?.get(slug);
  if (!source) return null;
  const candidates = await prisma.session.findMany({
    // slug: null — never borrow a different talk's row that has its own slug.
    where: { eventId, isPublished: true, slug: null, title: source.title },
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    select: sessionSelect,
    take: 10,
  });
  // Only trust the ordinal when the rows line up one-to-one with the source;
  // otherwise let the caller fall back to the schedule.
  return candidates.length === source.sameTitle ? (candidates[source.ordinal] ?? null) : null;
}

export interface LegacyTalkRedirect {
  /** Same-origin path to send the visitor to. */
  path: string;
  /** True only when the talk resolved to its own public session page. */
  permanent: boolean;
}

/**
 * Resolve a legacy WordPress talk slug (`2025.allthingsai.org/talk/<slug>/`)
 * to the public session page of the archived event.
 *
 * Uses the same visibility rules as the session detail page
 * (schedule/[sessionId]/page.tsx): published session, published schedule,
 * inside the event window. Anything else lands on the schedule, and an
 * unknown event lands on the events archive.
 */
export async function resolveLegacyTalkRedirect(
  eventSlug: string,
  talkSlug: string,
): Promise<LegacyTalkRedirect> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, slug: true, scheduleStatus: true, startDate: true, endDate: true },
  });
  if (!event) return { path: '/#past', permanent: false };

  const schedulePath = `/events/${encodeURIComponent(event.slug)}/schedule`;
  const slug = talkSlug.trim().toLowerCase();
  if (!slug || !isSchedulePublished(event.scheduleStatus)) {
    return { path: schedulePath, permanent: false };
  }

  const session =
    (await prisma.session.findFirst({
      where: { slug, eventId: event.id, isPublished: true },
      select: sessionSelect,
    })) ?? (await findSluglessSession(event.id, event.slug, slug));
  if (
    !session ||
    !isSessionWithinEventWindow(session.startTime, session.endTime, event.startDate, event.endDate)
  ) {
    return { path: schedulePath, permanent: false };
  }

  return {
    path: `${schedulePath}/${encodeURIComponent(session.id)}`,
    permanent: true,
  };
}
