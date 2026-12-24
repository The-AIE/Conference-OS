/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindMany: vi.fn(),
  sessionFindFirst: vi.fn(),
  sessionFindMany: vi.fn(),
  userProfileFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    event: { findUnique: mocks.eventFindUnique, findMany: mocks.eventFindMany },
    session: { findFirst: mocks.sessionFindFirst, findMany: mocks.sessionFindMany },
    userProfile: { findMany: mocks.userProfileFindMany },
  },
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/components/speaker-card', () => ({
  SpeakerCard: (props: {
    speakerName: string;
    speakerPhoto: string | null;
    jobTitle: string | null;
    organization: string | null;
  }) =>
    createElement('article', {
      'data-card': [props.speakerName, props.speakerPhoto, props.jobTitle, props.organization].join('|'),
    }),
}));

import EventSpeakersPage from '../../src/app/(public)/events/[eventSlug]/speakers/page';
import {
  loadPastSpeakerSessionsPreview,
  loadSpeakerWallSessions,
} from '@/lib/public-preview-queries';
import { publicSpeakerPeerFake } from '../helpers/public-speaker-peer-fake';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import {
  buildDirectorySpeakers,
  type DirectorySessionInput,
} from '@/lib/speaker-directory';
import type { LinkedSpeakerProfile } from '@/lib/speaker-display';

const OWN_PHOTO = 'https://images.example.com/ada-own.png';
const adaProfile: LinkedSpeakerProfile = {
  avatarUrl: OWN_PHOTO,
  workplace: 'Own Company',
  jobTitle: 'Own Title',
  bio: 'Own bio',
  linkedinUrl: null,
  xHandle: 'ada_own',
  youtubeUrl: null,
  websiteUrl: null,
};

// #2001 round 1: two different people named Alex Smith, each with an account.
const alexAProfile: LinkedSpeakerProfile = {
  ...adaProfile,
  avatarUrl: 'https://images.example.com/alex-a.png',
  workplace: 'Alex A Co',
  jobTitle: 'Alex A Title',
  bio: 'Alex A bio',
  xHandle: 'alex_a',
};
const alexBProfile: LinkedSpeakerProfile = {
  ...adaProfile,
  avatarUrl: 'https://images.example.com/alex-b.png',
  workplace: 'Alex B Co',
  jobTitle: 'Alex B Title',
  bio: 'Alex B bio',
  xHandle: 'alex_b',
};
const PROFILES: Record<string, LinkedSpeakerProfile> = {
  user_ada: adaProfile,
  user_alex_a: alexAProfile,
  user_alex_b: alexBProfile,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userProfileFindMany.mockImplementation(
    async ({ where }: { where: { clerkUserId: { in: string[] } } }) =>
      where.clerkUserId.in
        .filter((id) => PROFILES[id])
        .map((id) => ({ clerkUserId: id, ...PROFILES[id]! })),
  );
});

type PastSessionFixture = Record<string, unknown> & {
  id: string;
  speakerName: string;
  speakerClerkUserId: string | null;
  eventId: string;
};

/**
 * #2001 round 2: a Postgres stand-in for the homepage session queries. It
 * honors the event, name and linked-account filters, `(speakerName, id)`
 * order, `distinct` on any fields, `take` and `select` — so a loader that
 * checks name conflicts only across the one row `distinct` keeps fails here
 * the way it fails against a real database.
 */
function mockPastSessionTable(table: PastSessionFixture[]) {
  mocks.sessionFindMany.mockImplementation(
    async (args: {
      where?: {
        eventId?: { in: string[] };
        speakerName?: { in?: string[]; notIn?: string[] };
        speakerClerkUserId?: { not: null };
        speakerPhoto?: { not: null };
      };
      select?: Record<string, unknown>;
      distinct?: string[];
      take?: number;
    }) => {
      const where = args.where ?? {};
      const seen = new Set<string>();
      return table
        .filter((row) => !where.eventId || where.eventId.in.includes(row.eventId))
        .filter((row) => !where.speakerName?.in || where.speakerName.in.includes(row.speakerName))
        .filter((row) => !where.speakerName?.notIn || !where.speakerName.notIn.includes(row.speakerName))
        .filter((row) => !where.speakerClerkUserId || row.speakerClerkUserId !== null)
        .filter((row) => !where.speakerPhoto || row.speakerPhoto !== null)
        .sort((a, b) => a.speakerName.localeCompare(b.speakerName) || a.id.localeCompare(b.id))
        .filter((row) => {
          if (!args.distinct) return true;
          const key = JSON.stringify(args.distinct.map((field) => row[field]));
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, args.take)
        .map((row) =>
          Object.fromEntries(Object.keys(args.select ?? row).map((key) => [key, row[key]])),
        );
    },
  );
}

describe('site speaker directory (#2001)', () => {
  const event = { name: 'Example Conf 2026', slug: 'example-conf-2026', startDate: new Date('2026-03-23') };
  const sessions: DirectorySessionInput[] = [
    {
      id: 's1',
      title: 'Linked talk',
      speakerName: 'Alex Rivera',
      speakerPhoto: 'https://cdn.example.com/ada.jpg',
      speakerClerkUserId: 'user_ada',
      sessionType: 'TALK',
      event,
      cfpSubmission: {
        organization: 'Imported Co',
        jobTitle: 'Imported Title',
        photoUrl: null,
        linkedinUrl: 'https://example.org/in/alex-rivera',
        xHandle: null,
        youtubeUrl: null,
        websiteUrl: null,
      },
    },
    {
      id: 's2',
      title: 'Unlinked talk',
      speakerName: 'Jordan Chen',
      speakerPhoto: 'https://cdn.example.com/grace.jpg',
      sessionType: 'TALK',
      event,
      cfpSubmission: null,
    },
  ];

  it("shows a linked speaker's own fields and leaves unlinked speakers unchanged", () => {
    const profiles = new Map([['user_ada', adaProfile]]);
    const linked = buildDirectorySpeakers(sessions, profiles);
    const unlinked = buildDirectorySpeakers(sessions);

    expect(linked[0]).toMatchObject({
      name: 'Alex Rivera',
      photo: OWN_PHOTO,
      organization: 'Own Company',
      jobTitle: 'Own Title',
      linkedinUrl: 'https://example.org/in/alex-rivera',
      xHandle: 'ada_own',
    });
    expect(unlinked[0]).toMatchObject({ photo: 'https://cdn.example.com/ada.jpg', organization: 'Imported Co' });
    expect(linked[1]).toEqual(unlinked[1]);
  });
});

describe('event speakers page (#2001)', () => {
  const row = (
    id: string,
    speakerName: string,
    speakerClerkUserId: string | null,
    cfpSubmission: { organization: string; jobTitle: string },
  ) => ({
    id,
    title: `${speakerName} talk`,
    sessionType: 'TALK',
    startTime: new Date('2026-03-23T14:00:00Z'),
    endTime: new Date('2026-03-23T15:00:00Z'),
    speakerName,
    speakerPhoto: `https://cdn.example.com/${id}.jpg`,
    speakerClerkUserId,
    room: null,
    cfpSubmission: { ...cfpSubmission, clerkUserId: speakerClerkUserId },
  });

  const renderPage = async (sessions: ReturnType<typeof row>[]) => {
    mocks.eventFindUnique.mockResolvedValue({
      slug: 'example-conf-2026',
      name: 'Example Conf 2026',
      status: 'PUBLISHED',
      scheduleStatus: 'PUBLISHED',
      startDate: new Date('2026-03-23T00:00:00Z'),
      endDate: new Date('2026-03-25T00:00:00Z'),
      features: null,
      sessions,
    });
    return renderToStaticMarkup(
      await EventSpeakersPage({ params: Promise.resolve({ eventSlug: 'example-conf-2026' }) }),
    );
  };

  it("renders a linked speaker's profile values and an unlinked speaker's snapshot", async () => {
    const markup = await renderPage([
      row('s1', 'Alex Rivera', 'user_ada', { organization: 'Imported Co', jobTitle: 'Imported Title' }),
      row('s2', 'Jordan Chen', null, { organization: 'Acme Corp', jobTitle: 'Engineer' }),
    ]);
    expect(markup).toContain('data-card="Alex Rivera|https://cdn.example.com/s1.jpg|Imported Title|Imported Co"');
    expect(markup).toContain('data-card="Jordan Chen|https://cdn.example.com/s2.jpg|Engineer|Acme Corp"');
    expect(mocks.userProfileFindMany).toHaveBeenCalledTimes(1);
  });

  it.each([null, 'user_old'])('withholds same-name proposal details from a replacement account (owner %s)', async (clerkUserId) => {
    const talk = row('s1', 'Alex Rivera', 'user_new', {
      organization: 'Previous Company', jobTitle: 'Previous Title',
    });
    const markup = await renderPage([{
      ...talk,
      cfpSubmission: { ...talk.cfpSubmission, clerkUserId },
    }]);
    expect(markup).not.toContain('Previous Company');
    expect(markup).not.toContain('Previous Title');
    expect(markup).toContain('Alex Rivera');
  });

  it('uses only the sole linked account for roster details in either order', async () => {
    const unlinked = row('s1', 'Jordan Chen', null, { organization: 'Other Co', jobTitle: 'Other' });
    const linked = row('s2', 'Jordan Chen', 'user_jordan', { organization: 'Acme Corp', jobTitle: 'Engineer' });
    for (const rows of [[unlinked, linked], [linked, unlinked]]) {
      const markup = await renderPage(rows);
      expect(markup).toContain('data-card="Jordan Chen|https://cdn.example.com/s2.jpg|Engineer|Acme Corp"');
      expect(markup).not.toContain('Other Co');
    }
  });

  it('makes no profile query when no speaker is linked', async () => {
    const markup = await renderPage([
      row('s2', 'Jordan Chen', null, { organization: 'Acme Corp', jobTitle: 'Engineer' }),
    ]);
    expect(markup).toContain('data-card="Jordan Chen|https://cdn.example.com/s2.jpg|Engineer|Acme Corp"');
    expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
  });
});

describe('speaker profile page lookup (#2001)', () => {
  const event = {
    id: 'event-profile',
    name: 'Example Conf 2026',
    status: 'PUBLISHED',
    slug: 'example-conf-2026',
    hashtag: null,
    xHandle: null,
    timezone: 'America/New_York',
    scheduleStatus: 'PUBLISHED',
  };
  const snapshotRow = (id: string, speakerName: string, speakerClerkUserId: string | null) => ({
    id,
    title: 'Talk',
    description: null,
    sessionType: 'TALK',
    speakerName,
    speakerTitle: 'Imported Title',
    speakerCompany: 'Imported Co',
    speakerBio: 'Imported bio',
    speakerPhoto: 'https://cdn.example.com/p.jpg',
    speakerXHandle: '@imported',
    speakerLinkedin: 'https://linkedin.com/in/imported',
    speakerClerkUserId,
    startTime: new Date('2026-03-23T14:00:00Z'),
    endTime: new Date('2026-03-23T15:00:00Z'),
    room: null,
    event,
  });
  const imported = {
    photo: 'https://cdn.example.com/p.jpg',
    company: 'Imported Co',
    jobTitle: 'Imported Title',
    bio: 'Imported bio',
    linkedinUrl: 'https://linkedin.com/in/imported',
    xHandle: '@imported',
    youtubeUrl: null,
    websiteUrl: null,
  };

  beforeEach(() => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    mocks.eventFindUnique.mockResolvedValue(event);
  });

  it('uses the linked profile field by field', async () => {
    mocks.sessionFindMany.mockResolvedValue([snapshotRow('s1', 'Alex Rivera', 'user_ada')]);
    const profile = await findPublicEventSpeaker('example-conf-2026', 'alex-rivera');
    expect(profile?.display).toEqual({
      ...imported,
    });
  });

  it('keeps the imported snapshot for an unlinked speaker without a profile query', async () => {
    mocks.sessionFindMany.mockResolvedValue([snapshotRow('s2', 'Jordan Chen', null)]);
    const profile = await findPublicEventSpeaker('example-conf-2026', 'jordan-chen');
    expect(profile?.display).toEqual(imported);
    expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
  });
});

describe('homepage speaker loaders (#2001)', () => {
  const pastRow = (id: string, speakerName: string, speakerClerkUserId: string | null) => ({
    id,
    title: 'Talk',
    speakerName,
    speakerTitle: 'Imported Title',
    speakerCompany: 'Imported Co',
    speakerBlurb: 'Organizer blurb',
    speakerPhoto: `https://cdn.example.com/${id}.jpg`,
    speakerClerkUserId,
    event: { slug: 'example-conf-2025', scheduleStatus: 'PUBLISHED' },
  });

  it('grid and flip rows: a linked speaker shows profile photo, title and company', async () => {
    const grace = pastRow('s2', 'Jordan Chen', null);
    mocks.sessionFindMany.mockResolvedValue([pastRow('s1', 'Alex Rivera', 'user_ada'), grace]);
    const rows = await loadPastSpeakerSessionsPreview();
    expect(rows[0]).toMatchObject({
      speakerPhoto: OWN_PHOTO,
      speakerTitle: 'Own Title',
      speakerCompany: 'Own Company',
      speakerBlurb: 'Organizer blurb',
    });
    expect(rows[1]).toEqual(pastRow('s2', 'Jordan Chen', null));
    expect(mocks.userProfileFindMany).toHaveBeenCalledTimes(1);
  });

  it('wall rows: one profile query across every year', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e2025', startDate: new Date('2025-03-24T00:00:00Z') },
      { id: 'e2024', startDate: new Date('2024-03-24T00:00:00Z') },
    ]);
    mockPastSessionTable([
      { ...pastRow('s1', 'Alex Rivera', 'user_ada'), eventId: 'e2025' },
      { ...pastRow('s3', 'Jordan Chen', null), eventId: 'e2024' },
    ]);
    const years = await loadSpeakerWallSessions([], 24);
    expect(years.map((year) => year.year)).toEqual([2025, 2024]);
    expect(years[0]!.rows[0]).toMatchObject({ speakerPhoto: OWN_PHOTO, speakerCompany: 'Own Company' });
    expect(years[1]!.rows[0]).toEqual(pastRow('s3', 'Jordan Chen', null));
    expect(mocks.userProfileFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userProfileFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clerkUserId: { in: ['user_ada'] } } }),
    );
  });
});

describe('two different "Alex Smith" accounts never borrow each other\'s profile (#2001 round 1)', () => {
  const event = {
    id: 'event-profile',
    name: 'Example Conf 2026',
    status: 'PUBLISHED',
    slug: 'example-conf-2026',
    hashtag: null,
    xHandle: null,
    timezone: 'America/New_York',
    scheduleStatus: 'PUBLISHED',
    startDate: new Date('2026-03-23T00:00:00Z'),
  };
  const ALEX_PROFILE_VALUES = [
    alexAProfile.avatarUrl,
    alexAProfile.workplace,
    alexAProfile.bio,
    alexBProfile.avatarUrl,
    alexBProfile.workplace,
    alexBProfile.bio,
  ] as string[];
  const expectNoAlexProfile = (value: unknown) => {
    const text = JSON.stringify(value);
    for (const leaked of ALEX_PROFILE_VALUES) expect(text).not.toContain(leaked);
  };

  it('site directory: a conflicting name group shows snapshots; one shared account still wins', () => {
    const session = (id: string, clerkUserId: string | null): DirectorySessionInput => ({
      id,
      title: `Talk ${id}`,
      speakerName: 'Alex Smith',
      speakerPhoto: `https://cdn.example.com/${id}.jpg`,
      speakerClerkUserId: clerkUserId,
      sessionType: 'TALK',
      event,
      cfpSubmission: null,
    });
    const profiles = new Map([
      ['user_alex_a', alexAProfile],
      ['user_alex_b', alexBProfile],
    ]);

    const conflicting = buildDirectorySpeakers(
      [session('a1', 'user_alex_a'), session('b1', 'user_alex_b')],
      profiles,
    );
    expect(conflicting).toHaveLength(1);
    expect(conflicting[0]).toMatchObject({ photo: 'https://cdn.example.com/a1.jpg', organization: null });
    expectNoAlexProfile(conflicting);

    const shared = buildDirectorySpeakers(
      [session('a1', 'user_alex_a'), session('a2', null), session('a3', 'user_alex_a')],
      profiles,
    );
    expect(shared[0]).toMatchObject({ photo: alexAProfile.avatarUrl, organization: 'Alex A Co' });
  });

  it('event speakers page: the card for a conflicting name group renders the snapshot', async () => {
    const row = (id: string, clerkUserId: string) => ({
      id,
      title: `Talk ${id}`,
      sessionType: 'TALK',
      startTime: new Date('2026-03-23T14:00:00Z'),
      endTime: new Date('2026-03-23T15:00:00Z'),
      speakerName: 'Alex Smith',
      speakerPhoto: `https://cdn.example.com/${id}.jpg`,
      speakerClerkUserId: clerkUserId,
      room: null,
      cfpSubmission: { clerkUserId, organization: `Imported ${id}`, jobTitle: `Imported title ${id}` },
    });
    mocks.eventFindUnique.mockResolvedValue({
      ...event,
      endDate: new Date('2026-03-25T00:00:00Z'),
      features: null,
      sessions: [row('a1', 'user_alex_a'), row('b1', 'user_alex_b')],
    });
    const markup = renderToStaticMarkup(
      await EventSpeakersPage({ params: Promise.resolve({ eventSlug: 'example-conf-2026' }) }),
    );
    expect(markup).toContain(
      'data-card="Alex Smith|https://cdn.example.com/a1.jpg|Imported title a1|Imported a1"',
    );
    expectNoAlexProfile(markup);
  });

  describe('speaker profile page', () => {
    const sessionRow = (id: string, clerkUserId: string | null) => ({
      id, eventId: event.id, isPublished: true,
      title: `Talk ${id}`,
      description: null,
      sessionType: 'TALK',
      speakerName: 'Alex Smith',
      speakerTitle: `Imported title ${id}`,
      speakerCompany: `Imported ${id}`,
      speakerBio: `Imported bio ${id}`,
      speakerPhoto: `https://cdn.example.com/${id}.jpg`,
      speakerXHandle: null,
      speakerLinkedin: null,
      speakerClerkUserId: clerkUserId,
      startTime: new Date('2026-03-23T14:00:00Z'),
      endTime: new Date('2026-03-23T15:00:00Z'),
      room: null,
      event,
    });
    const a1 = sessionRow('a1', 'user_alex_a');
    const b1 = sessionRow('b1', 'user_alex_b');
    const unlinked = sessionRow('u1', null);

    beforeEach(() => {
      mocks.eventFindUnique.mockResolvedValue(event);
      mocks.queryRaw.mockImplementation(async (query) => publicSpeakerPeerFake(query, [a1, b1, unlinked], [event]));
    });

    it('does not fill missing profile fields from a different same-name account', async () => {
      mocks.sessionFindFirst.mockResolvedValue(null);
      mocks.sessionFindMany.mockResolvedValue([{ ...a1, speakerCompany: null, speakerTitle: null }, b1]);
      const profile = await findPublicEventSpeaker('example-conf-2026', 'alex-smith');
      expect(profile?.display).toMatchObject({ company: null, jobTitle: null, bio: 'Imported bio a1' });
    });

    it('by name: two linked accounts show the snapshot only', async () => {
      mocks.sessionFindFirst.mockResolvedValue(null);
      mocks.sessionFindMany.mockResolvedValue([a1, b1]);
      const profile = await findPublicEventSpeaker('example-conf-2026', 'alex-smith');
      expect(profile?.display).toMatchObject({ bio: 'Imported bio a1', company: 'Imported a1' });
      expectNoAlexProfile(profile?.display);
    });

    it("by session id: B's session shows B's own profile, never A's", async () => {
      mocks.sessionFindFirst.mockResolvedValue(b1);
      mocks.sessionFindMany.mockResolvedValue([a1, b1]);
      const profile = await findPublicEventSpeaker('example-conf-2026', 'b1');
      expect(profile?.display).toMatchObject({
        bio: 'Imported bio b1',
        company: 'Imported b1',
        photo: 'https://cdn.example.com/b1.jpg',
      });
      expect(JSON.stringify(profile?.display)).not.toContain('Alex A');
    });

    it("by session id: an unlinked session never borrows a same-name peer's account", async () => {
      mocks.sessionFindFirst.mockResolvedValue(unlinked);
      mocks.sessionFindMany.mockResolvedValue([a1, unlinked]);
      const profile = await findPublicEventSpeaker('example-conf-2026', 'u1');
      expectNoAlexProfile(profile?.display);
      expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
    });
  });

  const pastRow = (id: string, clerkUserId: string) => ({
    id,
    title: `Talk ${id}`,
    speakerName: 'Alex Smith',
    speakerTitle: `Imported title ${id}`,
    speakerCompany: `Imported ${id}`,
    speakerBlurb: null,
    speakerPhoto: `https://cdn.example.com/${id}.jpg`,
    speakerClerkUserId: clerkUserId,
    event: { slug: 'example-conf-2025', scheduleStatus: 'PUBLISHED' },
  });

  it('homepage grid and flip rows: `distinct` keeps one Alex row, and the hidden second account still blocks the override (#2001 round 2)', async () => {
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('b1', 'user_alex_b'), eventId: 'e2025' },
    ]);
    const rows = await loadPastSpeakerSessionsPreview();
    expect(rows).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(rows);
    // Batched: the page query, one conflict query, one profile query.
    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.sessionFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        // #2001 round 3: every linked session in scope, no raw name filter.
        where: {
          isPublished: true,
          speakerClerkUserId: { not: null },
          event: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
        },
        distinct: ['speakerName', 'speakerClerkUserId'],
      }),
    );
    expect(mocks.userProfileFindMany).toHaveBeenCalledTimes(1);
  });

  it('homepage curated rows: the same hidden conflict keeps the snapshot (#2001 round 2)', async () => {
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('b1', 'user_alex_b'), eventId: 'e2024' },
    ]);
    const rows = await loadPastSpeakerSessionsPreview(['Alex Smith']);
    expect(rows).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(rows);
  });

  it('homepage rows: one account on every Alex row still shows that profile (#2001 round 2)', async () => {
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('a2', 'user_alex_a'), eventId: 'e2024' },
    ]);
    const [row] = await loadPastSpeakerSessionsPreview();
    expect(row).toMatchObject({
      id: 'a1',
      speakerPhoto: alexAProfile.avatarUrl,
      speakerCompany: alexAProfile.workplace,
    });
  });

  it('homepage wall rows: a name linked to two accounts across years keeps snapshots', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e2025', startDate: new Date('2025-03-24T00:00:00Z') },
      { id: 'e2024', startDate: new Date('2024-03-24T00:00:00Z') },
    ]);
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('b1', 'user_alex_b'), eventId: 'e2024' },
    ]);
    const years = await loadSpeakerWallSessions([], 24);
    expect(years[0]!.rows).toEqual([pastRow('a1', 'user_alex_a')]);
    expect(years[1]!.rows).toEqual([pastRow('b1', 'user_alex_b')]);
  });

  it('homepage grid, curated and wall rows: " alex  SMITH" on another account, with no photo, still blocks "Alex Smith"\'s profile (#2001 round 3)', async () => {
    // Account B's row is stored with other case and spacing and has no imported
    // photo: no tile query returns it, and a raw `speakerName IN (...)` misses
    // it. The wall groups both spellings as one person, so neither profile shows.
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e2025', startDate: new Date('2025-03-24T00:00:00Z') },
    ]);
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      {
        ...pastRow('b1', 'user_alex_b'),
        speakerName: ' alex  SMITH',
        speakerPhoto: null,
        eventId: 'e2025',
      },
    ]);

    const grid = await loadPastSpeakerSessionsPreview();
    expect(grid).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(grid);

    const curated = await loadPastSpeakerSessionsPreview(['Alex Smith']);
    expect(curated).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(curated);

    const wall = await loadSpeakerWallSessions([], 24);
    expect(wall[0]!.rows).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(wall);
  });

  it('homepage rows: the same account under both spellings still shows its profile (#2001 round 3)', async () => {
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('a2', 'user_alex_a'), speakerName: ' alex  SMITH', speakerPhoto: null, eventId: 'e2024' },
    ]);
    const [row] = await loadPastSpeakerSessionsPreview();
    expect(row).toMatchObject({ id: 'a1', speakerPhoto: alexAProfile.avatarUrl });
  });

  it('homepage wall rows: within one year `distinct` hides the second account, and the override is still blocked (#2001 round 2)', async () => {
    mocks.eventFindMany.mockResolvedValue([
      { id: 'e2025', startDate: new Date('2025-03-24T00:00:00Z') },
    ]);
    mockPastSessionTable([
      { ...pastRow('a1', 'user_alex_a'), eventId: 'e2025' },
      { ...pastRow('b1', 'user_alex_b'), eventId: 'e2025' },
    ]);
    const years = await loadSpeakerWallSessions([], 24);
    expect(years[0]!.rows).toEqual([pastRow('a1', 'user_alex_a')]);
    expectNoAlexProfile(years);
  });
});

describe('event speakers page CFP invitation keeps linked cards (#2079)', () => {
  const NOW = new Date('2026-10-15T15:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function renderInvitation(options: {
    cfpOpen: boolean;
    status?: string;
    broadside?: boolean;
    cfpCloseDate?: Date | null;
  }) {
    mocks.eventFindUnique.mockResolvedValue({
      slug: 'ata-2026',
      name: 'Northwind Summit',
      scheduleStatus: 'PUBLISHED',
      startDate: new Date('2027-04-20T15:00:00.000Z'),
      endDate: new Date('2027-04-22T22:00:00.000Z'),
      timezone: 'America/New_York',
      status: options.status ?? 'PUBLISHED',
      eventType: 'CONFERENCE',
      features: options.broadside ? { visual_template: 'broadside' } : null,
      cfpOpen: options.cfpOpen,
      cfpCloseDate: options.cfpCloseDate === undefined
        ? new Date('2027-01-01T00:00:00.000Z')
        : options.cfpCloseDate,
      sessions: [
        {
          id: 'sess-ada',
          title: 'Ada talk',
          sessionType: 'TALK',
          startTime: new Date('2027-04-20T15:00:00.000Z'),
          endTime: new Date('2027-04-20T16:00:00.000Z'),
          speakerName: 'Ada Lovelace',
          speakerPhoto: 'https://cdn.example.com/ada.jpg',
          speakerClerkUserId: 'user_ada',
          room: null,
          cfpSubmission: { clerkUserId: 'user_ada', organization: 'Imported Co', jobTitle: 'Imported Title' },
          speakers: [],
        },
      ],
    });
    return renderToStaticMarkup(
      await EventSpeakersPage({ params: Promise.resolve({ eventSlug: 'ata-2026' }) }),
    );
  }

  it('shows the invitation beside a linked speaker card on both templates', async () => {
    for (const broadside of [false, true]) {
      const markup = await renderInvitation({ cfpOpen: true, broadside });
      expect(markup).toContain('data-card="Ada Lovelace|https://cdn.example.com/ada.jpg|Imported Title|Imported Co"');
      expect(markup).toContain('Call for proposals is open');
      expect(markup).toContain('href="/events/ata-2026/cfp"');
      expect(markup).toContain('href="/profile"');
      expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
    }
  });

  it('hides the linked card and both CTAs when the event is cancelled', async () => {
    const markup = await renderInvitation({ cfpOpen: true, status: 'CANCELLED' });
    expect(markup).not.toContain('data-card="Ada Lovelace|https://cdn.example.com/ada.jpg|Imported Title|Imported Co"');
    expect(markup).not.toContain('Call for proposals is open');
    expect(markup).not.toContain('href="/events/ata-2026/cfp"');
    expect(markup).not.toContain('href="/profile"');
    expect(markup).not.toContain('href="/events/ata-2026/speak"');
  });
});
