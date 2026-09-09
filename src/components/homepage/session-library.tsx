/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma } from '@prisma/client';
import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  createSessionLibraryEventResolver,
  MAX_SESSION_LIBRARY_LIMIT,
  parseSessionLibraryConfig,
  type SessionLibraryConfig,
} from '@/components/homepage/session-library-config';
import { YouTubeClickToLoad } from '@/components/homepage/youtube-click-to-load';
import { prisma } from '@/lib/db';
import type {
  SectionData,
  SectionDataLoader,
} from '@/lib/homepage-section-data';
import { createLogger } from '@/lib/logger';

const MAX_ID_LENGTH = 200;
const MAX_RECORDING_URL_LENGTH = 2_048;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
]);
const YOUTUBE_NOCOOKIE_HOSTS = new Set([
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const KNOWN_NON_WORKSHOP_TYPES = new Set([
  'TALK',
  'KEYNOTE',
  'PANEL',
  'BREAK',
  'LUNCH',
  'NETWORKING',
  'LIGHTNING',
]);
const OTHER_TRACK = Object.freeze({
  key: 'untracked',
  name: 'Other sessions',
  orderIndex: Number.MAX_SAFE_INTEGER,
});

export { MAX_SESSION_LIBRARY_LIMIT, parseSessionLibraryConfig };
export type { SessionLibraryConfig };

const log = createLogger('homepage-session-library');

export interface SessionLibraryCandidate {
  id: string;
  title: string;
  slug: string | null;
  startTime: Date;
  isPublished: boolean;
  sessionType: string;
  recordingUrl: string | null;
  track: {
    id: string;
    name: string;
    orderIndex: number;
  } | null;
}

export interface NormalizedYoutubeRecording {
  videoId: string;
  watchUrl: string;
}

export interface SessionLibrarySession {
  readonly id: string;
  readonly title: string;
  readonly videoId: string;
}

export interface SessionLibraryGroup {
  readonly key: string;
  readonly name: string;
  readonly orderIndex: number;
  readonly sessions: readonly SessionLibrarySession[];
}

export interface SessionLibraryData {
  readonly eventSlug: string;
  readonly limit: number;
  readonly groups: readonly SessionLibraryGroup[];
}

declare module '@/lib/homepage-section-data' {
  interface SectionData {
    sessionLibraries?: readonly SessionLibraryData[];
  }
}

interface PreparedSession extends SessionLibrarySession {
  readonly trackKey: string;
  readonly trackName: string;
  readonly trackOrderIndex: number;
  readonly startTimeMs: number;
  readonly slugSort: string;
}

const SESSION_LIBRARY_SELECT = {
  id: true,
  title: true,
  slug: true,
  startTime: true,
  isPublished: true,
  sessionType: true,
  recordingUrl: true,
  track: { select: { id: true, name: true, orderIndex: true } },
} satisfies Prisma.SessionSelect;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function pathVideoId(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const remainder = pathname.slice(prefix.length);
  return remainder && !remainder.includes('/') ? remainder : null;
}

/**
 * Normalize only public HTTPS YouTube URLs (or a bare video id) to canonical
 * values. No lookup or remote request occurs here.
 */
export function normalizeYoutubeRecording(
  input: unknown,
): NormalizedYoutubeRecording | null {
  try {
    if (typeof input !== 'string' || input.length > MAX_RECORDING_URL_LENGTH) {
      return null;
    }
    const value = input.trim();
    if (!value) return null;

    let videoId: string | null = YOUTUBE_VIDEO_ID.test(value) ? value : null;
    if (!videoId) {
      if (/\s|[\u0000-\u001f\u007f-\u009f]/u.test(value)) return null;
      const url = new URL(value);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port
      ) {
        return null;
      }
      const hostname = url.hostname.toLowerCase();
      if (hostname === 'youtu.be') {
        videoId = pathVideoId(url.pathname, '/');
      } else if (YOUTUBE_HOSTS.has(hostname)) {
        if (url.pathname === '/watch') {
          videoId = url.searchParams.get('v');
        } else {
          videoId =
            pathVideoId(url.pathname, '/shorts/') ??
            pathVideoId(url.pathname, '/embed/') ??
            pathVideoId(url.pathname, '/live/');
        }
      } else if (YOUTUBE_NOCOOKIE_HOSTS.has(hostname)) {
        videoId = pathVideoId(url.pathname, '/embed/');
      } else {
        return null;
      }
    }

    if (!videoId || !YOUTUBE_VIDEO_ID.test(videoId)) return null;
    return Object.freeze({
      videoId,
      watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    });
  } catch {
    return null;
  }
}

function normalizeTrack(
  value: unknown,
):
  | typeof OTHER_TRACK
  | {
      key: string;
      name: string;
      orderIndex: number;
    }
  | null {
  if (value === null) return OTHER_TRACK;
  if (!isRecord(value)) return null;
  const key = nonEmptyBoundedString(value.id, MAX_ID_LENGTH);
  const name = nonEmptyBoundedString(value.name, 300);
  const orderIndex = value.orderIndex;
  if (
    !key ||
    !name ||
    typeof orderIndex !== 'number' ||
    !Number.isSafeInteger(orderIndex)
  ) {
    return null;
  }
  return { key, name, orderIndex };
}

function normalizeCandidate(value: unknown): PreparedSession | null {
  try {
    if (!isRecord(value)) return null;
    const id = nonEmptyBoundedString(value.id, MAX_ID_LENGTH);
    const title = nonEmptyBoundedString(value.title, 1_000);
    const slug =
      value.slug === null ? null : nonEmptyBoundedString(value.slug, 300);
    const startTime = value.startTime;
    if (!(startTime instanceof Date)) return null;
    const startTimeMs = startTime.getTime();
    const sessionType = value.sessionType;
    const recording = normalizeYoutubeRecording(value.recordingUrl);
    const track = normalizeTrack(value.track);
    if (
      !id ||
      !title ||
      (value.slug !== null && !slug) ||
      !Number.isFinite(startTimeMs) ||
      value.isPublished !== true ||
      typeof sessionType !== 'string' ||
      !KNOWN_NON_WORKSHOP_TYPES.has(sessionType) ||
      !recording ||
      !track
    ) {
      return null;
    }

    return {
      id,
      title,
      videoId: recording.videoId,
      trackKey: track.key,
      trackName: track.name,
      trackOrderIndex: track.orderIndex,
      startTimeMs,
      slugSort: slug ?? '',
    };
  } catch {
    return null;
  }
}

function compareText(left: string, right: string): number {
  const foldedLeft = left.toLowerCase();
  const foldedRight = right.toLowerCase();
  if (foldedLeft < foldedRight) return -1;
  if (foldedLeft > foldedRight) return 1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function comparePreparedSessions(
  left: PreparedSession,
  right: PreparedSession,
): number {
  return (
    left.trackOrderIndex - right.trackOrderIndex ||
    compareText(left.trackName, right.trackName) ||
    compareText(left.trackKey, right.trackKey) ||
    left.startTimeMs - right.startTimeMs ||
    compareText(left.slugSort, right.slugSort) ||
    compareText(left.id, right.id)
  );
}

/** Filter first, deterministically order second, then apply the bounded limit. */
export function prepareSessionLibrary(
  rows: readonly unknown[],
  limit: number,
): readonly SessionLibraryGroup[] {
  if (
    !Array.isArray(rows) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_SESSION_LIBRARY_LIMIT
  ) {
    return Object.freeze([]);
  }

  const selected = rows
    .map(normalizeCandidate)
    .filter((row): row is PreparedSession => row !== null)
    .sort(comparePreparedSessions)
    .slice(0, limit);
  const groups = new Map<string, {
    key: string;
    name: string;
    orderIndex: number;
    sessions: SessionLibrarySession[];
  }>();

  for (const row of selected) {
    const existing = groups.get(row.trackKey);
    const session = Object.freeze({
      id: row.id,
      title: row.title,
      videoId: row.videoId,
    });
    if (existing) {
      existing.sessions.push(session);
      continue;
    }
    groups.set(row.trackKey, {
      key: row.trackKey,
      name: row.trackName,
      orderIndex: row.trackOrderIndex,
      sessions: [session],
    });
  }

  return Object.freeze(
    [...groups.values()].map((group) =>
      Object.freeze({
        ...group,
        sessions: Object.freeze([...group.sessions]),
      }),
    ),
  );
}

function databaseErrorCode(error: unknown): string | null {
  try {
    if (!isRecord(error) || !Object.prototype.hasOwnProperty.call(error, 'code')) {
      return null;
    }
    const code = Reflect.get(error, 'code');
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

async function querySessionLibrary(
  eventId: string,
  now: Date,
): Promise<readonly unknown[]> {
  return prisma.session.findMany({
    where: {
      eventId,
      isPublished: true,
      sessionType: { not: 'WORKSHOP' },
      recordingUrl: { not: null },
      event: {
        endDate: { lt: now },
        status: { in: ['PUBLISHED', 'COMPLETED'] },
        AND: [
          { OR: [{ scheduleStatus: null }, { scheduleStatus: 'PUBLISHED' }] },
          { OR: [{ visibility: null }, { visibility: 'PUBLIC' }] },
        ],
      },
    },
    select: SESSION_LIBRARY_SELECT,
    orderBy: [
      { track: { orderIndex: 'asc' } },
      { track: { name: 'asc' } },
      { trackId: 'asc' },
      { startTime: 'asc' },
      { slug: 'asc' },
      { id: 'asc' },
    ],
    // Flat ceiling, not a tight take of the visible card limit. The
    // pipeline filters ineligible rows (non-YouTube URLs, malformed
    // tracks, blank titles, ...) and re-sorts via comparePreparedSessions
    // before slicing, so take:limit would drop eligible cards that sit
    // after ineligible ones in DB order. Every request for a given
    // eventSlug therefore fetches the same MAX_SESSION_LIBRARY_LIMIT
    // rows. This is not bit-identical to an unbounded query: if more
    // than (MAX_SESSION_LIBRARY_LIMIT - limit) of the first
    // MAX_SESSION_LIBRARY_LIMIT DB-order rows are ineligible or
    // sort-diverge enough to push an eligible session past position
    // MAX_SESSION_LIBRARY_LIMIT, the homepage can under-fill relative
    // to unbounded. That trade-off is accepted.
    take: MAX_SESSION_LIBRARY_LIMIT,
  });
}

/** Query only portable event slugs inside the exact singleton organization. */
export const loadSessionLibraryData: SectionDataLoader = async (
  { orgId },
  configs = [],
) => {
  const empty = Object.freeze([]) as readonly SessionLibraryData[];
  if (!Array.isArray(configs)) {
    return { sessionLibraries: empty } satisfies Partial<SectionData>;
  }

  const requests: SessionLibraryConfig[] = [];
  const seenRequests = new Set<string>();
  for (const config of configs) {
    const parsed = parseSessionLibraryConfig(config);
    if (!parsed) continue;
    const key = JSON.stringify([parsed.eventSlug, parsed.limit]);
    if (seenRequests.has(key)) continue;
    seenRequests.add(key);
    requests.push(parsed);
  }
  if (requests.length === 0) {
    return { sessionLibraries: empty } satisfies Partial<SectionData>;
  }

  const now = new Date();
  const rowsBySlug = new Map<string, readonly unknown[] | null>();
  try {
    const resolveEventId = await createSessionLibraryEventResolver(orgId);
    if (!resolveEventId) {
      return { sessionLibraries: empty } satisfies Partial<SectionData>;
    }
    for (const request of requests) {
      if (rowsBySlug.has(request.eventSlug)) continue;
      const eventId = await resolveEventId(request.eventSlug);
      if (!eventId) {
        rowsBySlug.set(request.eventSlug, null);
        continue;
      }
      rowsBySlug.set(
        request.eventSlug,
        await querySessionLibrary(eventId, now),
      );
    }
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === 'P2021' || code === 'P2022') {
      log.warn('session library storage unavailable', { code });
      return {};
    }
    throw error;
  }

  const sessionLibraries = Object.freeze(
    requests.flatMap((request) => {
      const rows = rowsBySlug.get(request.eventSlug);
      return rows !== undefined && rows !== null
        ? [
            Object.freeze({
              eventSlug: request.eventSlug,
              limit: request.limit,
              groups: prepareSessionLibrary(rows, request.limit),
            }),
          ]
        : [];
    }),
  );
  return { sessionLibraries } satisfies Partial<SectionData>;
};

function normalizeRenderedSession(value: unknown): SessionLibrarySession | null {
  try {
    if (!isRecord(value)) return null;
    const id = nonEmptyBoundedString(value.id, MAX_ID_LENGTH);
    const title = nonEmptyBoundedString(value.title, 1_000);
    const videoId = nonEmptyBoundedString(value.videoId, 11);
    if (
      !id ||
      !title ||
      !videoId ||
      !YOUTUBE_VIDEO_ID.test(videoId)
    ) {
      return null;
    }
    return Object.freeze({ id, title, videoId });
  } catch {
    return null;
  }
}

function readSessionLibraryGroups(
  value: unknown,
  config: SessionLibraryConfig,
): readonly SessionLibraryGroup[] | null {
  try {
    if (!Array.isArray(value)) return null;
    const match = value.find(
      (candidate) =>
        isRecord(candidate) &&
        candidate.eventSlug === config.eventSlug &&
        candidate.limit === config.limit,
    );
    if (!isRecord(match) || !Array.isArray(match.groups)) return null;

    const groups: SessionLibraryGroup[] = [];
    const seenGroupKeys = new Set<string>();
    const seenSessionIds = new Set<string>();
    let remaining = config.limit;
    for (const candidate of match.groups) {
      if (remaining === 0 || !isRecord(candidate)) break;
      const key = nonEmptyBoundedString(candidate.key, MAX_ID_LENGTH);
      const name = nonEmptyBoundedString(candidate.name, 300);
      const orderIndex = candidate.orderIndex;
      if (
        !key ||
        !name ||
        typeof orderIndex !== 'number' ||
        !Number.isSafeInteger(orderIndex) ||
        seenGroupKeys.has(key) ||
        !Array.isArray(candidate.sessions)
      ) {
        continue;
      }

      const sessions: SessionLibrarySession[] = [];
      for (const rawSession of candidate.sessions) {
        if (remaining === 0) break;
        const session = normalizeRenderedSession(rawSession);
        if (!session || seenSessionIds.has(session.id)) continue;
        seenSessionIds.add(session.id);
        sessions.push(session);
        remaining -= 1;
      }
      if (sessions.length === 0) continue;
      seenGroupKeys.add(key);
      groups.push(
        Object.freeze({
          key,
          name,
          orderIndex,
          sessions: Object.freeze(sessions),
        }),
      );
    }
    return groups.length > 0 ? Object.freeze(groups) : null;
  } catch {
    return null;
  }
}

export function SessionLibrarySection({
  groups,
}: {
  groups: readonly SessionLibraryGroup[];
}) {
  const headingId = useId();
  if (groups.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <h2 id={headingId} className="sr-only">
        Session library
      </h2>
      <div className="mx-auto max-w-6xl space-y-16 px-4 sm:px-6 lg:px-8">
        {groups.map((group) => (
          <div key={group.key}>
            <h3 className="text-balance text-3xl font-medium text-white sm:text-4xl">
              {group.name}
            </h3>
            <ul className="mt-8 grid gap-8 md:grid-cols-2">
              {group.sessions.map((session) => (
                <li key={session.id}>
                  <article className="space-y-4 rounded-[18px] bg-white/[0.04] p-4 sm:p-5">
                    <h4 className="text-balance text-xl font-medium leading-snug text-white">
                      {session.title}
                    </h4>
                    <YouTubeClickToLoad
                      videoId={session.videoId}
                      title={session.title}
                    />
                  </article>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

export function renderSessionLibrary(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseSessionLibraryConfig(config);
  if (!parsed) return null;
  let groups: readonly SessionLibraryGroup[] | null;
  try {
    groups = readSessionLibraryGroups(ctx.sectionData.sessionLibraries, parsed);
  } catch {
    groups = null;
  }
  if (!groups) return null;
  return <SessionLibrarySection groups={groups} />;
}
