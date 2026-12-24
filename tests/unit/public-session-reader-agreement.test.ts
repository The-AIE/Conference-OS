/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #819 reader coverage: every public reader of session published state answers
 * from one fixture store, so a publish, an unpublish or a schedule returned to
 * draft must move all of them together. The readers are the public schedule, the
 * session page, the embed, the track pages, public search, the v1 event API, the
 * event speakers page, the site-wide speaker directory and the speaker share
 * loader. Expected sets come from one reference predicate, not from any reader.
 */
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => {
  const { readerPrisma } = await import('../helpers/public-reader-fake');
  return { prisma: readerPrisma };
});
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ origin: 'https://partner.example' }),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/api-auth', () => ({
  validateApiKey: async () => ({ eventId: null }),
  apiResponse: (data: unknown) => Response.json({ success: true, data }),
  apiError: (message: string, status = 400) =>
    Response.json({ success: false, error: message }, { status }),
}));
vi.mock('@/components/speaker-card', () => ({
  SpeakerCard: (props: { talks?: Array<{ title: string }> }) =>
    createElement('article', {
      'data-talks': (props.talks ?? []).map((talk) => talk.title).join('|'),
    }),
}));

import {
  emptyTables,
  readerTables,
  setReaderTables,
  updateReaderRow,
  readerPrisma,
  type ReaderTables,
  type Row,
} from '../helpers/public-reader-fake';
import { isPublicSession } from '@/lib/search/scope';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';
import { getPublishedTrackSessions } from '@/lib/public-event-contract';
import { searchPublicContent, type PublicSearchDb } from '@/lib/search';
import { fetchAllPublishedSpeakerSessions } from '@/lib/speaker-directory';
import { findAccessibleSpeakerSessionUncached } from '@/lib/public-speaker-session';
import SchedulePage from '../../src/app/(public)/events/[eventSlug]/schedule/page';
import ScheduleClient from '../../src/app/(public)/events/[eventSlug]/schedule/schedule-client';
import { generateMetadata as sessionPageMetadata } from '../../src/app/(public)/events/[eventSlug]/schedule/[sessionId]/page';
import EmbedSchedulePage from '../../src/app/(embed)/embed/[token]/schedule/page';
import { EmbedScheduleView } from '../../src/app/(embed)/embed/[token]/schedule/embed-schedule-view';
import TracksIndexPage from '../../src/app/(public)/events/[eventSlug]/tracks/page';
import EventSpeakersPage from '../../src/app/(public)/events/[eventSlug]/speakers/page';
import { GET as getEventApi } from '../../src/app/api/v1/events/[slug]/route';

const SLUG = 'agree-conf';
const EVENT_ID = 'evt-agree';
const EMBED_TOKEN = 'embed-token-agreement-0001';
const EVENT_START = new Date('2027-05-10T08:00:00Z');
const EVENT_END = new Date('2027-05-12T20:00:00Z');

function hoursIntoEvent(hours: number) {
  return new Date(EVENT_START.getTime() + hours * 3_600_000);
}

function sessionRow(
  id: string,
  options: {
    isPublished: boolean;
    trackId?: string | null;
    sessionType?: string;
    speakerName?: string | null;
    hour?: number;
  },
): Row {
  const hour = options.hour ?? 1;
  return {
    id,
    eventId: EVENT_ID,
    trackId: options.trackId ?? null,
    roomId: null,
    // Every title contains the search term so search can be compared directly.
    title: `Agreement ${id}`,
    slug: null,
    description: null,
    speakerName: options.speakerName === undefined ? `Speaker ${id}` : options.speakerName,
    speakerTitle: null,
    speakerCompany: null,
    speakerBio: null,
    speakerPhoto: null,
    speakerXHandle: null,
    speakerLinkedin: null,
    speakerClerkUserId: null,
    startTime: hoursIntoEvent(hour),
    endTime: hoursIntoEvent(hour + 1),
    capacityOverride: null,
    signupsEnabled: null,
    sessionType: options.sessionType ?? 'TALK',
    tags: [],
    isPublished: options.isPublished,
    isFeatured: false,
    featuredOrder: null,
  };
}

function trackRow(id: string, name: string, listed: boolean): Row {
  return {
    id,
    eventId: EVENT_ID,
    roomId: null,
    name,
    description: null,
    color: null,
    icon: null,
    orderIndex: 0,
    marketingDescription: null,
    listed,
  };
}

function world(extraSessions: Row[] = []): ReaderTables {
  const tables = emptyTables();
  tables.event = [{
    id: EVENT_ID,
    slug: SLUG,
    name: 'Agreement Conf',
    description: null,
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    scheduleStatus: 'PUBLISHED',
    accessPasswordHash: null,
    startDate: EVENT_START,
    endDate: EVENT_END,
    timezone: 'UTC',
    features: null,
    cfpOpen: false,
    venueId: null,
  }];
  tables.track = [
    trackRow('trk-builders', 'Agreement Builders', true),
    // #1983: an unlisted track stays on the schedule, only off the homepage list.
    trackRow('trk-keynotes', 'Agreement Keynotes', false),
  ];
  tables.session = [
    sessionRow('s-builders', { isPublished: true, trackId: 'trk-builders', hour: 1 }),
    sessionRow('s-keynote', { isPublished: true, trackId: 'trk-keynotes', sessionType: 'KEYNOTE', hour: 2 }),
    sessionRow('s-untracked', { isPublished: true, hour: 3 }),
    sessionRow('s-break', { isPublished: true, sessionType: 'BREAK', speakerName: null, hour: 4 }),
    sessionRow('s-held', { isPublished: false, trackId: 'trk-builders', hour: 5 }),
    sessionRow('s-held-keynote', { isPublished: false, trackId: 'trk-keynotes', sessionType: 'KEYNOTE', hour: 6 }),
    ...extraSessions,
  ];
  tables.embedConfig = [{
    id: 'embed-1',
    token: EMBED_TOKEN,
    eventId: EVENT_ID,
    kind: 'SCHEDULE',
    enabled: true,
    allowedDomains: ['partner.example'],
    allowedCidrs: [],
  }];
  return tables;
}

// ─── Reference predicate (the one shared notion of "public") ────────────────

function eventRow() {
  return readerTables().event.find((row) => row.id === EVENT_ID)!;
}

function expectedPublicIds(): string[] {
  const event = eventRow();
  return readerTables().session
    .filter((session) =>
      isPublicSession({
        isPublished: session.isPublished as boolean,
        eventStatus: event.status as string,
        scheduleStatus: event.scheduleStatus as string | null,
      }) &&
      isSessionWithinEventWindow(
        session.startTime as Date,
        session.endTime as Date,
        event.startDate as Date,
        event.endDate as Date,
      ))
    .map((session) => session.id as string)
    .sort();
}

/** Speaker readers also drop breaks and talks without a named speaker. */
function expectedSpeakerIds(): string[] {
  const excluded: readonly string[] = PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES;
  const byId = new Map(readerTables().session.map((session) => [session.id as string, session]));
  return expectedPublicIds().filter((id) => {
    const session = byId.get(id)!;
    return !excluded.includes(session.sessionType as string) &&
      typeof session.speakerName === 'string' && session.speakerName.trim() !== '';
  });
}

function expectedTrackedIds(trackId: string): string[] {
  const byId = new Map(readerTables().session.map((session) => [session.id as string, session]));
  return expectedPublicIds().filter((id) => byId.get(id)!.trackId === trackId);
}

// ─── Readers ────────────────────────────────────────────────────────────────

const sorted = (ids: Iterable<string>) => [...ids].sort();
const allSessionIds = () => readerTables().session.map((session) => session.id as string);
const params = Promise.resolve({ eventSlug: SLUG });

async function scheduleReader() {
  const page = (await SchedulePage({ params })) as ReactElement<{
    sessions?: Array<{ id: string }>;
    tracks?: Array<{ id: string }>;
  }>;
  if (page.type !== ScheduleClient) return { sessions: [], tracks: [] };
  return {
    sessions: sorted(page.props.sessions!.map((session) => session.id)),
    tracks: sorted(page.props.tracks!.map((track) => track.id)),
  };
}

async function sessionPageReader() {
  const visible: string[] = [];
  for (const sessionId of allSessionIds()) {
    const metadata = await sessionPageMetadata({ params: Promise.resolve({ eventSlug: SLUG, sessionId }) });
    if (metadata.title !== 'Session') visible.push(sessionId);
  }
  return sorted(visible);
}

async function embedReader() {
  const page = (await EmbedSchedulePage({ params: Promise.resolve({ token: EMBED_TOKEN }) })) as ReactElement<{
    sessions?: Array<{ id: string }>;
  }>;
  if (page.type !== EmbedScheduleView) return [];
  return sorted(page.props.sessions!.map((session) => session.id));
}

async function trackPageReader(trackId: string) {
  const sessions = await getPublishedTrackSessions({
    eventId: EVENT_ID,
    trackId,
    scheduleStatus: eventRow().scheduleStatus as 'DRAFT' | 'PUBLISHED' | null,
  });
  return sorted(sessions.map((session) => session.id));
}

async function tracksIndexReader() {
  const markup = renderToStaticMarkup((await TracksIndexPage({ params })) as ReactElement);
  const prefix = `/events/${SLUG}/tracks/`;
  return sorted(new Set(
    [...markup.matchAll(/href="([^"]+)"/g)]
      .map((match) => match[1]!)
      .filter((href) => href.startsWith(prefix))
      .map((href) => href.slice(prefix.length)),
  ));
}

async function searchReader(limit = 50) {
  const response = await searchPublicContent(readerPrisma as unknown as PublicSearchDb, 'agreement', { limit });
  const items = (type: string) => response.groups.find((group) => group.type === type)?.items ?? [];
  return {
    sessions: sorted(items('session').map((item) => item.id)),
    sessionHrefs: items('session').map((item) => item.href),
    trackIds: sorted(items('track').map((item) => item.href.split('/').at(-1)!)),
  };
}

async function apiReader() {
  const response = await getEventApi(new NextRequest(`http://localhost/api/v1/events/${SLUG}`), {
    params: Promise.resolve({ slug: SLUG }),
  });
  const body = await response.json() as { data: { sessions: Array<{ id: string }> } };
  return sorted(body.data.sessions.map((session) => session.id));
}

async function eventSpeakersReader() {
  const markup = renderToStaticMarkup(await EventSpeakersPage({ params }));
  const titleToId = new Map(readerTables().session.map((session) => [session.title as string, session.id as string]));
  return sorted(new Set(
    [...markup.matchAll(/data-talks="([^"]*)"/g)]
      .flatMap((match) => match[1]!.split('|'))
      .filter(Boolean)
      .map((title) => titleToId.get(title) ?? `unknown:${title}`),
  ));
}

async function siteDirectoryReader() {
  return sorted((await fetchAllPublishedSpeakerSessions()).map((session) => session.id));
}

async function shareLoaderReader() {
  const visible: string[] = [];
  for (const sessionId of allSessionIds()) {
    if (await findAccessibleSpeakerSessionUncached(SLUG, sessionId, undefined)) visible.push(sessionId);
  }
  return sorted(visible);
}

/** One snapshot of every reader, so each assertion names the reader that drifted. */
async function readAll() {
  const schedule = await scheduleReader();
  const search = await searchReader();
  return {
    schedule: schedule.sessions,
    sessionPage: await sessionPageReader(),
    embed: await embedReader(),
    search: search.sessions,
    api: await apiReader(),
    eventSpeakers: await eventSpeakersReader(),
    siteDirectory: await siteDirectoryReader(),
    shareLoader: await shareLoaderReader(),
  };
}

function expectAgreement(snapshot: Awaited<ReturnType<typeof readAll>>) {
  const publicIds = expectedPublicIds();
  const speakerIds = expectedSpeakerIds();
  expect({
    schedule: snapshot.schedule,
    sessionPage: snapshot.sessionPage,
    embed: snapshot.embed,
    search: snapshot.search,
    api: snapshot.api,
    eventSpeakers: snapshot.eventSpeakers,
    siteDirectory: snapshot.siteDirectory,
    shareLoader: snapshot.shareLoader,
  }).toEqual({
    schedule: publicIds,
    sessionPage: publicIds,
    embed: publicIds,
    search: publicIds,
    api: publicIds,
    eventSpeakers: speakerIds,
    siteDirectory: speakerIds,
    shareLoader: speakerIds,
  });
}

describe('public session readers agree on published state (#819)', () => {
  beforeEach(() => setReaderTables(world()));

  it('every reader returns exactly the published sessions', async () => {
    expect(expectedPublicIds()).toEqual(['s-break', 's-builders', 's-keynote', 's-untracked']);
    expect(expectedSpeakerIds()).toEqual(['s-builders', 's-keynote', 's-untracked']);
    expectAgreement(await readAll());
  });

  it('a publish moves every reader together', async () => {
    updateReaderRow('session', 's-held', { isPublished: true });

    const snapshot = await readAll();
    expect(expectedPublicIds()).toContain('s-held');
    expectAgreement(snapshot);
  });

  it('an unpublish moves every reader together', async () => {
    updateReaderRow('session', 's-builders', { isPublished: false });
    updateReaderRow('session', 's-keynote', { isPublished: false });

    const snapshot = await readAll();
    expect(expectedPublicIds()).toEqual(['s-break', 's-untracked']);
    expectAgreement(snapshot);
  });

  it('returning the schedule to draft empties every reader', async () => {
    updateReaderRow('event', EVENT_ID, { scheduleStatus: 'DRAFT' });

    const snapshot = await readAll();
    expect(expectedPublicIds()).toEqual([]);
    expectAgreement(snapshot);
  });

  it.each([null, 'PUBLISHED'] as const)('treats a %s schedule state as public on every reader', async (scheduleStatus) => {
    updateReaderRow('event', EVENT_ID, { scheduleStatus });

    // Pin the expected set so the case fails if readers and predicate both hide a null schedule.
    expect(expectedPublicIds()).toEqual(['s-break', 's-builders', 's-keynote', 's-untracked']);
    expect(expectedSpeakerIds()).toEqual(['s-builders', 's-keynote', 's-untracked']);
    expectAgreement(await readAll());
  });

  it('every search hit links to a session page that resolves', async () => {
    const { sessionHrefs } = await searchReader();
    const pageIds = await sessionPageReader();

    expect(sessionHrefs.length).toBeGreaterThan(0);
    for (const href of sessionHrefs) {
      expect(href.startsWith(`/events/${SLUG}/schedule/`)).toBe(true);
      expect(pageIds).toContain(href.split('/').at(-1));
    }
  });
});

describe('track visibility agrees with session publication (#819, #1983)', () => {
  beforeEach(() => setReaderTables(world()));

  it('an unlisted track keeps its published sessions on every schedule reader', async () => {
    const snapshot = await readAll();
    for (const reader of ['schedule', 'sessionPage', 'embed', 'search', 'api', 'eventSpeakers', 'shareLoader'] as const) {
      expect(snapshot[reader], reader).toContain('s-keynote');
    }
    expect(await trackPageReader('trk-keynotes')).toEqual(expectedTrackedIds('trk-keynotes'));
    expect(await trackPageReader('trk-keynotes')).toEqual(['s-keynote']);
  });

  it('each track page lists exactly its published sessions', async () => {
    for (const trackId of ['trk-builders', 'trk-keynotes']) {
      expect(await trackPageReader(trackId), trackId).toEqual(expectedTrackedIds(trackId));
    }
  });

  it('the schedule, tracks index and search list the same tracks', async () => {
    const tracksWithPublishedSessions = ['trk-builders', 'trk-keynotes'];

    expect((await scheduleReader()).tracks).toEqual(tracksWithPublishedSessions);
    expect(await tracksIndexReader()).toEqual(tracksWithPublishedSessions);
    expect((await searchReader()).trackIds).toEqual(tracksWithPublishedSessions);
  });

  it('unpublishing the last session in a track drops the track from the schedule and tracks index', async () => {
    updateReaderRow('session', 's-keynote', { isPublished: false });

    expect((await scheduleReader()).tracks).toEqual(['trk-builders']);
    expect(await tracksIndexReader()).toEqual(['trk-builders']);
    expect(await trackPageReader('trk-keynotes')).toEqual([]);
  });

  it('publishing a held session brings its track back on the schedule and tracks index', async () => {
    updateReaderRow('session', 's-keynote', { isPublished: false });
    updateReaderRow('session', 's-held-keynote', { isPublished: true });

    expect((await scheduleReader()).tracks).toEqual(['trk-builders', 'trk-keynotes']);
    expect(await tracksIndexReader()).toEqual(['trk-builders', 'trk-keynotes']);
    expect(await trackPageReader('trk-keynotes')).toEqual(['s-held-keynote']);
  });
});

describe('pagination never lets unpublished rows take public slots (#819)', () => {
  /** Published and held rows interleaved by start time and insertion order. */
  function crowdedWorld(publishedCount: number, heldCount: number) {
    const extra: Row[] = [];
    for (let index = 0; index < Math.max(publishedCount, heldCount); index += 1) {
      const suffix = String(index).padStart(3, '0');
      if (index < heldCount) {
        extra.push(sessionRow(`crowd-held-${suffix}`, { isPublished: false, trackId: 'trk-builders', hour: 7 + (index % 30) }));
      }
      if (index < publishedCount) {
        extra.push(sessionRow(`crowd-live-${suffix}`, { isPublished: true, trackId: 'trk-builders', hour: 7 + (index % 30) }));
      }
    }
    return world(extra);
  }

  it.each([
    { limit: 5, published: 30, held: 30 },
    { limit: 10, published: 30, held: 60 },
    { limit: 20, published: 80, held: 80 },
  ])('search fills $limit slots with published sessions only ($published published, $held held)', async ({ limit, published, held }) => {
    setReaderTables(crowdedWorld(published, held));
    const publicIds = new Set(expectedPublicIds());

    const { sessions } = await searchReader(limit);

    expect(sessions).toHaveLength(limit);
    expect(sessions.filter((id) => !publicIds.has(id))).toEqual([]);
  });

  it('search returns every published match when there are fewer than the limit', async () => {
    setReaderTables(crowdedWorld(3, 60));

    const { sessions } = await searchReader(20);

    expect(sessions).toEqual(expectedPublicIds());
  });

  it('a large published lineup reaches every unpaginated reader in full', async () => {
    setReaderTables(crowdedWorld(120, 120));
    const publicIds = expectedPublicIds();
    const speakerIds = expectedSpeakerIds();

    // Search is a bounded top-N reader (at most 60 rows fetched); its page is
    // covered above. Every other reader lists the whole lineup.
    const { search, ...unpaginated } = await readAll();
    expect(unpaginated).toEqual({
      schedule: publicIds,
      sessionPage: publicIds,
      embed: publicIds,
      api: publicIds,
      eventSpeakers: speakerIds,
      siteDirectory: speakerIds,
      shareLoader: speakerIds,
    });
    expect(search.filter((id) => !publicIds.includes(id))).toEqual([]);
    expect(await trackPageReader('trk-builders')).toEqual(expectedTrackedIds('trk-builders'));
  }, 30_000);
});
