/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { publicSpeakerPeerFake } from '../helpers/public-speaker-peer-fake';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  eventFindUnique: vi.fn(),
  queryRaw: vi.fn(),
  sessionFindFirst: vi.fn(),
  sessionFindMany: vi.fn(),
  userProfileFindMany: vi.fn(),
}));

vi.mock('@/lib/public-event-access', async (original) => ({
  ...await original<typeof PublicAccess>(), resolvePublicEventAccess: mocks.access,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    event: { findUnique: mocks.eventFindUnique },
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
    talks?: Array<{ title: string }>;
  }) =>
    createElement('article', {
      'data-card': [props.speakerName, props.speakerPhoto, props.jobTitle, props.organization].join('|'),
      'data-talks': (props.talks ?? []).map((talk) => talk.title).join('|'),
    }),
}));

import EventSpeakersPage from '../../src/app/(public)/events/[eventSlug]/speakers/page';
import type * as PublicAccess from '@/lib/public-event-access';
import { findAccessibleSpeakerSessionUncached, findPublicSpeakerSessionUncached, findPublicEventSpeaker } from '@/lib/public-speaker-session';
import {
  directorySpeakerIdentities,
  peopleOnSession,
  orderedSpeakerRows,
} from '@/lib/public-speaker-people';
import { slugify } from '@/lib/slug';
import type { LinkedSpeakerProfile } from '@/lib/speaker-display';

const EVENT_START = new Date('2026-03-23T00:00:00Z');
const EVENT_END = new Date('2026-03-25T23:00:00Z');

const adaProfile: LinkedSpeakerProfile = {
  avatarUrl: 'https://images.example.com/ada-own.png',
  workplace: 'Own Company',
  jobTitle: 'Own Title',
  bio: 'Own bio',
  linkedinUrl: null,
  xHandle: 'ada_own',
  youtubeUrl: null,
  websiteUrl: null,
};
const graceProfile: LinkedSpeakerProfile = {
  ...adaProfile,
  avatarUrl: 'https://images.example.com/grace-own.png',
  workplace: 'Grace Own Co',
  jobTitle: 'Grace Own Title',
  bio: 'Grace own bio',
  xHandle: 'grace_own',
};
const PROFILES: Record<string, LinkedSpeakerProfile> = {
  user_ada: adaProfile,
  user_grace: graceProfile,
};

type SpeakerRow = {
  name: string;
  title?: string | null;
  company?: string | null;
  imageUrl?: string | null;
  linkedinUrl?: string | null;
  bio?: string | null;
  displayOrder?: number;
  clerkUserId?: string | null;
};

type EventFixture = {
  visibility?: string;
  id: string;
  status: string;
  name: string;
  slug: string;
  hashtag: null;
  xHandle: null;
  timezone: string;
  scheduleStatus: 'PUBLISHED' | 'DRAFT';
  startDate: Date;
  endDate: Date;
};

type SessionFixture = {
  eventId: string;
  id: string;
  title: string;
  description: null;
  sessionType: string;
  isPublished: boolean;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerBio: string | null;
  speakerPhoto: string | null;
  speakerXHandle: string | null;
  speakerLinkedin: string | null;
  speakerClerkUserId: string | null;
  startTime: Date;
  endTime: Date;
  room: null;
  speakers: SpeakerRow[];
  event: EventFixture;
};

function eventFor(
  slug: string,
  scheduleStatus: EventFixture['scheduleStatus'] = 'PUBLISHED',
): EventFixture {
  return {
    id: slug,
    status: 'PUBLISHED',
    name: 'Example Conf 2026',
    slug,
    hashtag: null,
    xHandle: null,
    timezone: 'America/New_York',
    scheduleStatus,
    startDate: EVENT_START,
    endDate: EVENT_END,
  };
}

function session(
  slug: string,
  overrides: Partial<SessionFixture> & Pick<SessionFixture, 'id'>,
): SessionFixture {
  return {
    eventId: slug,
    title: 'Talk',
    description: null,
    sessionType: 'TALK',
    isPublished: true,
    speakerName: null,
    speakerTitle: null,
    speakerCompany: null,
    speakerBio: null,
    speakerPhoto: null,
    speakerXHandle: null,
    speakerLinkedin: null,
    speakerClerkUserId: null,
    startTime: new Date('2026-03-23T14:00:00Z'),
    endTime: new Date('2026-03-23T15:00:00Z'),
    room: null,
    speakers: [],
    ...overrides,
    event: overrides.event ?? eventFor(slug),
  };
}

type Where = {
  id?: string;
  isPublished?: boolean;
  speakerName?: string | { not?: null };
  sessionType?: { notIn?: string[] };
  event?: { slug?: string };
  OR?: Array<{ speakerName?: { not?: null }; speakers?: { some?: object } }>;
};

function matches(row: SessionFixture, where: Where = {}): boolean {
  if (where.id && row.id !== where.id) return false;
  if (where.isPublished === true && !row.isPublished) return false;
  if (where.sessionType?.notIn?.includes(row.sessionType)) return false;
  if (where.event?.slug && row.event.slug !== where.event.slug) return false;
  if (typeof where.speakerName === 'string' && row.speakerName !== where.speakerName) return false;
  if (
    where.speakerName &&
    typeof where.speakerName === 'object' &&
    where.speakerName.not === null &&
    row.speakerName == null
  ) {
    return false;
  }
  if (where.OR) {
    const ok = where.OR.some((clause) => {
      if (clause.speakerName?.not === null) return row.speakerName != null;
      if (clause.speakers && 'some' in clause.speakers) {
        return row.speakers.some((speaker) => speaker.name.trim());
      }
      return false;
    });
    if (!ok) return false;
  }
  return true;
}

let table: SessionFixture[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  table = [];
  mocks.queryRaw.mockImplementation(async (query) => publicSpeakerPeerFake(query, table, table.map(({ event }) => event)));
  mocks.sessionFindFirst.mockImplementation(
    async ({ where }: { where: Where }) => table.find((row) => matches(row, where)) ?? null,
  );
  mocks.sessionFindMany.mockImplementation(async ({ where }: { where?: Where }) =>
    table
      .filter((row) => matches(row, where))
      .sort((a, b) => a.startTime.getTime() - b.startTime.getTime()),
  );
  mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { slug: string } }) => {
    const row = table.find((session) => session.event.slug === where.slug);
    return row?.event ?? null;
  });
  mocks.userProfileFindMany.mockImplementation(
    async ({ where }: { where: { clerkUserId: { in: string[] } } }) =>
      where.clerkUserId.in
        .filter((id) => PROFILES[id])
        .map((id) => ({ clerkUserId: id, ...PROFILES[id]! })),
  );
});

describe('speaker people (#2258)', () => {
  it('uses the flat name only when the session has no named rows', () => {
    expect(
      peopleOnSession({
        speakerName: 'Grace Hopper',
        speakerTitle: 'Rear Admiral',
        speakers: [],
      }).map((person) => person.name),
    ).toEqual(['Grace Hopper']);
  });

  it('orders rows by displayOrder and drops a repeated name and the joined flat name', () => {
    const people = peopleOnSession({
      speakerName: 'Achin Gupta & Divya Mahajan',
      speakers: [
        { name: 'Achin Gupta', displayOrder: 1 },
        { name: 'Divya Mahajan', displayOrder: 0 },
        { name: 'Achin Gupta', displayOrder: 2 },
      ],
    });
    expect(people.map((person) => person.name)).toEqual(['Divya Mahajan', 'Achin Gupta']);
  });

  it('keeps one person when the row and the flat name are the same', () => {
    expect(
      peopleOnSession({
        speakerName: 'Achin Gupta',
        speakers: [{ name: 'Achin Gupta', displayOrder: 0 }],
      }),
    ).toHaveLength(1);
  });

  it('keeps owned snapshot title and organization before CFP on a flat directory card', () => {
    expect(
      directorySpeakerIdentities({
        speakerName: 'Grace Hopper',
        speakerTitle: 'Rear Admiral',
        speakerCompany: 'US Navy',
        speakerPhoto: 'https://cdn.example.com/grace.jpg',
        cfpSubmission: { jobTitle: 'CFP Title', organization: 'Navy' },
      }),
    ).toEqual([
      {
        name: 'Grace Hopper',
        photo: 'https://cdn.example.com/grace.jpg',
        jobTitle: 'Rear Admiral',
        organization: 'US Navy',
        clerkUserId: null,
      },
    ]);
  });
});

describe('public speaker resolution (#2258)', () => {
  it('resolves a flat-name session with no rows from the session fields', async () => {
    table = [
      session('flat-event', {
        id: 'sess-grace',
        title: 'Compilers',
        speakerName: 'Grace Hopper',
        speakerTitle: 'Rear Admiral',
        speakerCompany: 'US Navy',
        speakerBio: 'Grace bio',
        speakerPhoto: 'https://cdn.example.com/grace.jpg',
        speakers: [],
      }),
    ];
    const profile = await findPublicEventSpeaker('flat-event', 'grace-hopper');
    expect(profile?.speakerName).toBe('Grace Hopper');
    expect(profile?.sessions.map((item) => item.id)).toEqual(['sess-grace']);
    expect(profile?.display).toMatchObject({
      jobTitle: 'Rear Admiral',
      company: 'US Navy',
      bio: 'Grace bio',
      photo: 'https://cdn.example.com/grace.jpg',
    });
  });

  it('resolves each row and does not resolve the joined speakerName slug', async () => {
    table = [
      session('pair-event', {
        id: 'sess-pair',
        title: 'Two-speaker talk',
        speakerName: 'Achin Gupta & Divya Mahajan',
        speakers: [
          { name: 'Achin Gupta', displayOrder: 0, title: 'Achin Title' },
          { name: 'Divya Mahajan', displayOrder: 1, title: 'Divya Title' },
        ],
      }),
    ];
    expect(slugify('Achin Gupta & Divya Mahajan')).toBe('achin-gupta-divya-mahajan');

    const achin = await findPublicEventSpeaker('pair-event', 'achin-gupta');
    const divya = await findPublicEventSpeaker('pair-event', 'divya-mahajan');
    const joined = await findPublicEventSpeaker('pair-event', 'achin-gupta-divya-mahajan');

    expect(achin?.speakerName).toBe('Achin Gupta');
    expect(achin?.sessions.map((item) => item.id)).toEqual(['sess-pair']);
    expect(divya?.speakerName).toBe('Divya Mahajan');
    expect(divya?.sessions.map((item) => item.id)).toEqual(['sess-pair']);
    expect(joined).toBeNull();
  });

  it('lists both talks for one person, earliest start first', async () => {
    table = [
      session('repeat-event', {
        id: 'sess-late',
        title: 'Afternoon',
        speakerName: 'Achin Gupta',
        startTime: new Date('2026-03-23T18:00:00Z'),
        endTime: new Date('2026-03-23T19:00:00Z'),
        speakers: [{ name: 'Achin Gupta', displayOrder: 0 }],
      }),
      session('repeat-event', {
        id: 'sess-early',
        title: 'Morning',
        speakerName: 'Achin Gupta & Divya Mahajan',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakers: [
          { name: 'Achin Gupta', displayOrder: 0 },
          { name: 'Divya Mahajan', displayOrder: 1 },
        ],
      }),
      session('repeat-event', {
        id: 'sess-flat',
        title: 'Flat encore',
        speakerName: 'Achin Gupta',
        startTime: new Date('2026-03-24T14:00:00Z'),
        endTime: new Date('2026-03-24T15:00:00Z'),
        speakers: [],
      }),
    ];
    const profile = await findPublicEventSpeaker('repeat-event', 'achin-gupta');
    expect(profile?.sessions.map((item) => item.title)).toEqual([
      'Morning',
      'Afternoon',
      'Flat encore',
    ]);
    const divya = await findPublicEventSpeaker('repeat-event', 'divya-mahajan');
    expect(divya?.sessions.map((item) => item.id)).toEqual(['sess-early']);
  });

  it('prefers row fields and falls back to flat speaker fields when the row field is null', async () => {
    table = [
      session('precedence-event', {
        id: 'sess-row',
        speakerName: 'Achin Gupta',
        speakerTitle: 'Flat Title',
        speakerCompany: 'Flat Co',
        speakerBio: 'Flat bio',
        speakerPhoto: 'https://images.example.com/flat.png',
        speakerLinkedin: 'https://www.linkedin.com/in/flat',
        speakers: [
          {
            name: 'Achin Gupta',
            displayOrder: 0,
            title: 'Row Title',
            company: null,
            bio: 'Row bio',
            imageUrl: 'https://images.example.com/row.png',
            linkedinUrl: null,
          },
        ],
      }),
    ];
    const profile = await findPublicEventSpeaker('precedence-event', 'achin-gupta');
    expect(profile?.display).toMatchObject({
      jobTitle: 'Row Title',
      company: 'Flat Co',
      bio: 'Row bio',
      photo: 'https://images.example.com/row.png',
      linkedinUrl: 'https://www.linkedin.com/in/flat',
    });
  });

  it("uses a row's linked account, and shows snapshots when one name has two accounts", async () => {
    table = [
      session('linked-event', {
        id: 'sess-linked',
        speakerName: 'Ada Lovelace',
        speakerTitle: 'Row Title',
        speakerCompany: 'Row Co',
        speakerBio: 'Row bio',
        speakers: [
          {
            name: 'Ada Lovelace',
            displayOrder: 0,
            title: 'Row Title',
            company: 'Row Co',
            bio: 'Row bio',
            clerkUserId: 'user_ada',
          },
        ],
      }),
    ];
    const linked = await findPublicEventSpeaker('linked-event', 'ada-lovelace');
    expect(linked?.display).toMatchObject({
      photo: adaProfile.avatarUrl,
      company: 'Row Co',
      jobTitle: 'Row Title',
      bio: 'Row bio',
      xHandle: 'ada_own',
    });

    table = [
      session('conflict-event', {
        id: 'sess-a',
        title: 'A talk',
        speakerName: 'Alex Smith',
        speakerBio: 'Snapshot A',
        speakerCompany: 'Snapshot A Co',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakers: [
          { name: 'Alex Smith', displayOrder: 0, bio: 'Snapshot A', company: 'Snapshot A Co', clerkUserId: 'user_ada' },
        ],
      }),
      session('conflict-event', {
        id: 'sess-b',
        title: 'B talk',
        speakerName: 'Alex Smith',
        speakerBio: 'Snapshot B',
        startTime: new Date('2026-03-23T16:00:00Z'),
        endTime: new Date('2026-03-23T17:00:00Z'),
        speakers: [
          { name: 'Alex Smith', displayOrder: 0, bio: 'Snapshot B', clerkUserId: 'user_grace' },
        ],
      }),
    ];
    mocks.userProfileFindMany.mockClear();
    const conflict = await findPublicEventSpeaker('conflict-event', 'alex-smith');
    expect(conflict?.display).toMatchObject({ bio: 'Snapshot A', company: 'Snapshot A Co' });
    expect(JSON.stringify(conflict?.display)).not.toContain('Own Company');
    expect(JSON.stringify(conflict?.display)).not.toContain('Grace Own Co');
    expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
  });

  it("by session id, an unlinked row does not borrow a same-name peer's account", async () => {
    table = [
      session('own-link-event', {
        id: 'sess-unlinked',
        speakerName: 'Ada Lovelace',
        speakerBio: 'Early bio',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakers: [{ name: 'Ada Lovelace', displayOrder: 0, bio: 'Early bio', clerkUserId: null }],
      }),
      session('own-link-event', {
        id: 'sess-linked',
        speakerName: 'Ada Lovelace',
        startTime: new Date('2026-03-23T16:00:00Z'),
        endTime: new Date('2026-03-23T17:00:00Z'),
        speakers: [{ name: 'Ada Lovelace', displayOrder: 0, bio: 'Late bio', clerkUserId: 'user_ada' }],
      }),
    ];
    const byId = await findPublicEventSpeaker('own-link-event', 'sess-unlinked');
    expect(byId?.display).toMatchObject({ bio: 'Early bio' });
    expect(JSON.stringify(byId?.display)).not.toContain('Own bio');
    expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
  });

  it('by session id, a later unlinked appearance shows its own fields, not the earliest appearance', async () => {
    table = [
      session('own-snapshot-event', {
        id: 'sess-early',
        speakerName: 'Ada Lovelace',
        startTime: new Date('2026-03-23T10:00:00Z'),
        endTime: new Date('2026-03-23T11:00:00Z'),
        speakers: [{ name: 'Ada Lovelace', displayOrder: 0, title: 'Early Title', bio: 'Early bio', clerkUserId: null }],
      }),
      session('own-snapshot-event', {
        id: 'sess-late',
        speakerName: 'Ada Lovelace',
        startTime: new Date('2026-03-23T16:00:00Z'),
        endTime: new Date('2026-03-23T17:00:00Z'),
        speakers: [{ name: 'Ada Lovelace', displayOrder: 0, title: 'Late Title', bio: 'Late bio', clerkUserId: null }],
      }),
    ];
    const byId = await findPublicEventSpeaker('own-snapshot-event', 'sess-late');
    expect(byId?.display).toMatchObject({ jobTitle: 'Late Title', bio: 'Late bio' });
    expect(byId?.sessions.map((item) => item.id)).toEqual(['sess-early', 'sess-late']);
    expect(mocks.userProfileFindMany).not.toHaveBeenCalled();
  });

  it('resolves a two-row session id to the first row by displayOrder', async () => {
    table = [
      session('id-event', {
        id: 'sess-pair',
        speakerName: 'Achin Gupta & Divya Mahajan',
        speakers: [
          { name: 'Achin Gupta', displayOrder: 1, title: 'Achin Title' },
          { name: 'Divya Mahajan', displayOrder: 0, title: 'Divya Title' },
        ],
      }),
    ];
    const profile = await findPublicEventSpeaker('id-event', 'sess-pair');
    expect(profile?.speakerName).toBe('Divya Mahajan');
    expect(profile?.speakerSlug).toBe('divya-mahajan');
    expect(profile?.display).toMatchObject({ jobTitle: 'Divya Title' });
    expect(profile?.sessions.map((item) => item.id)).toEqual(['sess-pair']);
  });

  it('omits unpublished sessions, a draft schedule, break sessions, and out-of-window sessions', async () => {
    table = [
      session('gate-event', {
        id: 'sess-hidden',
        isPublished: false,
        speakerName: 'Hidden Person',
        speakers: [{ name: 'Hidden Person', displayOrder: 0 }],
      }),
      session('gate-event', {
        id: 'sess-break',
        sessionType: 'BREAK',
        speakerName: 'Break Person',
        speakers: [{ name: 'Break Person', displayOrder: 0 }],
      }),
      session('gate-event', {
        id: 'sess-late',
        title: 'After the event',
        speakerName: 'Late Person',
        startTime: new Date('2026-03-26T14:00:00Z'),
        endTime: new Date('2026-03-26T15:00:00Z'),
        speakers: [{ name: 'Late Person', displayOrder: 0 }],
      }),
      session('gate-event', {
        id: 'sess-live',
        title: 'Live talk',
        speakerName: 'Live Person',
        speakers: [{ name: 'Live Person', displayOrder: 0 }],
      }),
    ];
    expect(await findPublicEventSpeaker('gate-event', 'hidden-person')).toBeNull();
    expect(await findPublicEventSpeaker('gate-event', 'break-person')).toBeNull();
    expect(await findPublicEventSpeaker('gate-event', 'late-person')).toBeNull();
    expect(await findPublicEventSpeaker('gate-event', 'sess-late')).toBeNull();
    const live = await findPublicEventSpeaker('gate-event', 'live-person');
    expect(live?.sessions.map((item) => item.id)).toEqual(['sess-live']);

    table = [
      session('draft-event', {
        id: 'sess-draft',
        speakerName: 'Draft Person',
        speakers: [{ name: 'Draft Person', displayOrder: 0 }],
        event: eventFor('draft-event', 'DRAFT'),
      }),
    ];
    expect(await findPublicEventSpeaker('draft-event', 'draft-person')).toBeNull();
    expect(await findPublicEventSpeaker('draft-event', 'sess-draft')).toBeNull();
  });
});

describe('event speaker directory (#2258)', () => {
  const renderDirectory = async (
    slug: string,
    sessions: Array<Record<string, unknown>>,
    eventOverrides: Record<string, unknown> = {},
  ) => {
    mocks.eventFindUnique.mockResolvedValue({
      slug,
      name: 'Example Conf 2026',
      status: 'PUBLISHED',
      scheduleStatus: 'PUBLISHED',
      startDate: EVENT_START,
      endDate: EVENT_END,
      features: null,
      cfpOpen: false,
      sessions,
      ...eventOverrides,
    });
    return renderToStaticMarkup(
      await EventSpeakersPage({ params: Promise.resolve({ eventSlug: slug }) }),
    );
  };

  const cards = (markup: string) =>
    [...markup.matchAll(/data-card="([^"]*)"/g)].map((match) => match[1]);

  it('shows one card for a flat-name session and keeps the owned title', async () => {
    const markup = await renderDirectory('flat-dir', [
      {
        id: 'sess-grace',
        title: 'Compilers',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakerName: 'Grace Hopper',
        speakerTitle: 'Rear Admiral',
        speakerCompany: 'US Navy',
        speakerPhoto: 'https://cdn.example.com/grace.jpg',
        speakerClerkUserId: null,
        speakers: [],
        room: null,
        cfpSubmission: { jobTitle: 'CFP Title', organization: 'Navy' },
      },
    ]);
    expect(cards(markup)).toEqual([
      'Grace Hopper|https://cdn.example.com/grace.jpg|Rear Admiral|US Navy',
    ]);
    expect(markup).toContain('data-talks="Compilers"');
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          sessions: expect.objectContaining({
            where: expect.objectContaining({
              isPublished: true,
              sessionType: { notIn: ['BREAK', 'LUNCH', 'NETWORKING'] },
            }),
            include: expect.objectContaining({
              speakers: expect.anything(),
            }),
          }),
        }),
      }),
    );
  });

  it('splits a two-row session into two cards and keeps one card for a repeated person', async () => {
    const markup = await renderDirectory('pair-dir', [
      {
        id: 'sess-pair',
        title: 'Two-speaker talk',
        sessionType: 'KEYNOTE',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakerName: 'Achin Gupta & Divya Mahajan',
        speakerPhoto: 'https://images.example.com/session.png',
        speakerTitle: null,
        speakerCompany: null,
        speakerClerkUserId: null,
        room: { name: 'Main' },
        cfpSubmission: null,
        speakers: [
          {
            name: 'Achin Gupta',
            displayOrder: 0,
            title: 'Achin Title',
            company: 'Achin Co',
            imageUrl: 'https://images.example.com/achin.png',
            clerkUserId: null,
          },
          {
            name: 'Divya Mahajan',
            displayOrder: 1,
            title: null,
            company: null,
            imageUrl: null,
            clerkUserId: null,
          },
        ],
      },
      {
        id: 'sess-again',
        title: 'Achin returns',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T18:00:00Z'),
        endTime: new Date('2026-03-23T19:00:00Z'),
        speakerName: 'Achin Gupta',
        speakerPhoto: null,
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: null,
        speakers: [{ name: 'Achin Gupta', displayOrder: 0, title: 'Achin Title', company: 'Achin Co' }],
      },
    ]);
    expect(cards(markup)).toEqual([
      'Achin Gupta|https://images.example.com/achin.png|Achin Title|Achin Co',
      'Divya Mahajan|https://images.example.com/session.png||',
    ]);
    expect(markup).toContain('data-talks="Two-speaker talk|Achin returns"');
    expect(markup).toContain('data-talks="Two-speaker talk"');
    expect(markup).toContain('id="keynote-speakers-heading"');
    expect(markup).not.toContain('achin-gupta-divya-mahajan');
  });

  it('shows the linked profile for a row account and snapshots when the name has two accounts', async () => {
    const linked = await renderDirectory('linked-dir', [
      {
        id: 'sess-ada',
        title: 'Ada talk',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakerName: 'Ada Lovelace',
        speakerPhoto: 'https://cdn.example.com/ada.jpg',
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: { jobTitle: 'Imported Title', organization: 'Imported Co' },
        speakers: [
          {
            name: 'Ada Lovelace',
            displayOrder: 0,
            title: 'Row Title',
            company: 'Row Co',
            clerkUserId: 'user_ada',
          },
        ],
      },
    ]);
    expect(cards(linked)).toEqual([
      'Ada Lovelace|https://cdn.example.com/ada.jpg|Row Title|Row Co',
    ]);

    const conflict = await renderDirectory('conflict-dir', [
      {
        id: 'sess-a',
        title: 'A talk',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakerName: 'Alex Smith',
        speakerPhoto: 'https://cdn.example.com/a.jpg',
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: { jobTitle: 'Imported A', organization: 'Imported A Co' },
        speakers: [
          { name: 'Alex Smith', displayOrder: 0, title: 'Imported A', company: 'Imported A Co', clerkUserId: 'user_ada' },
        ],
      },
      {
        id: 'sess-b',
        title: 'B talk',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T16:00:00Z'),
        endTime: new Date('2026-03-23T17:00:00Z'),
        speakerName: 'Alex Smith',
        speakerPhoto: null,
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: null,
        speakers: [
          { name: 'Alex Smith', displayOrder: 0, title: 'Imported B', clerkUserId: 'user_grace' },
        ],
      },
    ]);
    expect(cards(conflict)).toEqual([
      'Alex Smith|https://cdn.example.com/a.jpg|Imported A|Imported A Co',
    ]);
    expect(conflict).not.toContain('Own Company');
    expect(conflict).not.toContain('Grace Own Co');
  });

  it('drops an out-of-window session and a draft schedule', async () => {
    const markup = await renderDirectory('window-dir', [
      {
        id: 'sess-live',
        title: 'Live talk',
        sessionType: 'TALK',
        startTime: new Date('2026-03-23T14:00:00Z'),
        endTime: new Date('2026-03-23T15:00:00Z'),
        speakerName: 'Live Person',
        speakerPhoto: null,
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: { jobTitle: 'Live Title', organization: 'Live Co' },
        speakers: [],
      },
      {
        id: 'sess-late',
        title: 'After the event',
        sessionType: 'TALK',
        startTime: new Date('2026-03-26T14:00:00Z'),
        endTime: new Date('2026-03-26T15:00:00Z'),
        speakerName: 'Late Person',
        speakerPhoto: null,
        speakerClerkUserId: null,
        room: null,
        cfpSubmission: { jobTitle: 'Late Title', organization: 'Late Co' },
        speakers: [],
      },
    ]);
    expect(cards(markup)).toEqual(['Live Person||Live Title|Live Co']);
    expect(markup).not.toContain('Late Person');

    const draft = await renderDirectory(
      'draft-dir',
      [
        {
          id: 'sess-draft',
          title: 'Draft talk',
          sessionType: 'TALK',
          startTime: new Date('2026-03-23T14:00:00Z'),
          endTime: new Date('2026-03-23T15:00:00Z'),
          speakerName: 'Draft Person',
          speakerPhoto: null,
          speakerClerkUserId: null,
          room: null,
          cfpSubmission: null,
          speakers: [],
        },
      ],
      { scheduleStatus: 'DRAFT' },
    );
    expect(cards(draft)).toEqual([]);
    expect(draft).toContain('No speakers are listed for this event.');
    expect(draft).not.toContain('announced after selections');
    expect(draft).not.toContain('Speakers will be announced soon.');
  });
});

describe('speakers page CFP invitation (#2079)', () => {
  const NOW = new Date('2026-10-15T15:00:00.000Z');
  const START = new Date('2027-04-20T15:00:00.000Z');
  const END = new Date('2027-04-22T22:00:00.000Z');
  const CLOSE = new Date('2027-01-01T00:00:00.000Z');
  const SLUG = 'northwind-summit';

  const talk = {
    id: 'sess-ada',
    title: 'Compilers',
    sessionType: 'TALK',
    startTime: new Date('2027-04-20T15:00:00.000Z'),
    endTime: new Date('2027-04-20T16:00:00.000Z'),
    speakerName: 'Ada Lovelace',
    speakerPhoto: null,
    speakerClerkUserId: null,
    speakers: [],
    room: null,
    cfpSubmission: null,
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function renderSpeakers(options: {
    sessions?: Array<Record<string, unknown>>;
    cfpOpen?: boolean;
    cfpCloseDate?: Date | null;
    status?: string;
    startDate?: Date;
    endDate?: Date;
    eventType?: string;
    broadside?: boolean;
  }) {
    mocks.eventFindUnique.mockResolvedValue({
      slug: SLUG,
      name: 'Northwind Summit',
      scheduleStatus: 'PUBLISHED',
      startDate: options.startDate ?? START,
      endDate: options.endDate ?? END,
      timezone: 'America/New_York',
      status: options.status ?? 'PUBLISHED',
      eventType: options.eventType ?? 'CONFERENCE',
      features: options.broadside ? { visual_template: 'broadside' } : null,
      cfpOpen: options.cfpOpen ?? false,
      cfpCloseDate: options.cfpCloseDate === undefined ? CLOSE : options.cfpCloseDate,
      sessions: options.sessions ?? [],
    });
    return renderToStaticMarkup(
      await EventSpeakersPage({ params: Promise.resolve({ eventSlug: SLUG }) }),
    );
  }

  function expectNoSubmitCta(markup: string) {
    expect(markup).not.toContain('Call for proposals is open');
    expect(markup).not.toContain('Submit a talk');
    expect(markup).not.toContain(`/events/${SLUG}/cfp`);
    expect(markup).not.toContain('href="/profile"');
    expect(markup).not.toContain('data-cfp-invitation');
  }

  it.each([false, true])('open with speakers=%s shows the invitation and both CTAs', async (withSpeakers) => {
    for (const broadside of [false, true]) {
      const markup = await renderSpeakers({
        cfpOpen: true,
        sessions: withSpeakers ? [talk] : [],
        broadside,
      });
      expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
      expect(markup).toContain('Call for proposals is open');
      expect(markup).toContain('best and brightest speakers for Northwind Summit');
      expect(markup).toContain('through December 2026');
      expect(markup).toContain('after the first of the year');
      expect(markup).toContain('The 2027 speaker lineup will be announced after selections.');
      expect(markup).toContain(`href="/events/${SLUG}/cfp"`);
      expect(markup).toContain('href="/profile"');
      expect(markup).toContain('Submit a talk');
      expect(markup).toContain('Create or manage your profile');
      expect(markup).not.toContain('Speak at Northwind Summit');
      expect(markup).not.toContain(`/events/${SLUG}/speak`);
      expect(markup).not.toContain('allthingsai.org');
      if (withSpeakers) {
        expect(markup).toContain('data-card="Ada Lovelace');
      } else {
        expect(markup).not.toContain('data-card=');
      }
    }
  });

  it('keeps the interest-list CTA and hides the submit CTA before the call opens', async () => {
    const markup = await renderSpeakers({ cfpOpen: false, cfpCloseDate: CLOSE });
    expectNoSubmitCta(markup);
    expect(markup).toContain(`href="/events/${SLUG}/speak"`);
    expect(markup).toContain('Get notified when the CFP opens');
    expect(markup).toContain('hasn&#x27;t opened yet');
    expect(markup).not.toContain('The call for speakers opens soon.');
    expect(markup).toContain('The 2027 speaker lineup will be announced after selections.');
  });

  it.each([
    ['closed toggle', { cfpOpen: false, cfpCloseDate: new Date('2020-01-01T00:00:00.000Z') }],
    ['expired close with cfpOpen', { cfpOpen: true, cfpCloseDate: new Date('2026-10-01T00:00:00.000Z') }],
    ['COMPLETED', { cfpOpen: true, status: 'COMPLETED' }],
    ['CANCELLED', { cfpOpen: true, status: 'CANCELLED' }],
    ['past endDate', { cfpOpen: true, endDate: new Date('2026-09-01T00:00:00.000Z') }],
  ] as const)('hides every CFP CTA when %s', async (_name, overrides) => {
    for (const broadside of [false, true]) {
      const markup = await renderSpeakers({ ...overrides, broadside, sessions: [talk] });
      expectNoSubmitCta(markup);
      expect(markup).not.toContain(`/events/${SLUG}/speak`);
      expect(markup).not.toContain('Get notified when the CFP opens');
      expect(markup).not.toContain('opens soon');
      expect(markup).not.toContain('announced after selections');
      if (_name === 'past endDate' || _name === 'CANCELLED') {
        expect(markup).not.toContain('data-card=');
        expect(markup).toContain('No speakers are listed for this event.');
      } else if (_name === 'COMPLETED') {
        expect(markup).toContain('data-card="Ada Lovelace');
        expect(markup).not.toContain('No speakers are listed for this event.');
      } else {
        expect(markup).toContain('data-card="Ada Lovelace');
        expect(markup).not.toContain('No speakers are listed for this event.');
      }
    }
  });

  describe('CFP-disabled event types keep the original empty state', () => {
    function expectNoCfpClaim(markup: string) {
      expectNoSubmitCta(markup);
      expect(markup).not.toContain(`/events/${SLUG}/speak`);
      expect(markup).not.toContain('announced after selections');
      expect(markup).not.toContain('Submit a talk');
    }

    it.each([
      ['cfpOpen false', false],
      ['cfpOpen true', true],
    ] as const)(
      'WEBINAR with %s and no sessions shows the original empty line on default and broadside',
      async (_label, cfpOpen) => {
        for (const broadside of [false, true]) {
          const markup = await renderSpeakers({
            cfpOpen,
            eventType: 'WEBINAR',
            broadside,
            sessions: [],
          });
          expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
          expect(markup).toContain('Speakers will be announced soon.');
          expect(markup).not.toContain('No speakers are listed for this event.');
          expectNoCfpClaim(markup);
        }
      },
    );

    it.each([
      ['cfpOpen false', false],
      ['cfpOpen true', true],
    ] as const)(
      'WEBINAR with %s and sessions shows cards without a lineup or empty line on default and broadside',
      async (_label, cfpOpen) => {
        for (const broadside of [false, true]) {
          const markup = await renderSpeakers({
            cfpOpen,
            eventType: 'WEBINAR',
            broadside,
            sessions: [talk],
          });
          expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
          expect(markup).toContain('data-card="Ada Lovelace');
          expect(markup).not.toContain('Speakers will be announced soon.');
          expect(markup).not.toContain('No speakers are listed for this event.');
          expectNoCfpClaim(markup);
        }
      },
    );

    it.each([
      ['COMPLETED', { status: 'COMPLETED' as const, cfpOpen: true }],
      ['CANCELLED', { status: 'CANCELLED' as const, cfpOpen: true }],
      ['event-ended', { cfpOpen: true, endDate: new Date('2026-09-01T00:00:00.000Z') }],
    ] as const)(
      'WEBINAR %s with no sessions keeps the original empty line on default and broadside',
      async (_reason, overrides) => {
        for (const broadside of [false, true]) {
          const markup = await renderSpeakers({
            ...overrides,
            eventType: 'WEBINAR',
            broadside,
            sessions: [],
          });
          expect(markup).toContain('Speakers will be announced soon.');
          expect(markup).not.toContain('No speakers are listed for this event.');
          expectNoCfpClaim(markup);
        }
      },
    );
  });

  describe('lineup line only while the roster is still unannounced', () => {
    const pastTalk = {
      ...talk,
      startTime: new Date('2026-03-23T14:00:00.000Z'),
      endTime: new Date('2026-03-23T15:00:00.000Z'),
    };
    const pastStart = new Date('2026-03-23T00:00:00.000Z');
    const pastEnd = new Date('2026-03-25T23:00:00.000Z');

    it.each([
      ['not-open', { cfpOpen: false, cfpCloseDate: CLOSE }],
      ['closed', { cfpOpen: false, cfpCloseDate: new Date('2020-01-01T00:00:00.000Z') }],
    ] as const)(
      'case 2: %s with no sessions shows the lineup line on default and broadside',
      async (_name, overrides) => {
        for (const broadside of [false, true]) {
          const markup = await renderSpeakers({ ...overrides, broadside, sessions: [] });
          expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
          expect(markup).toContain('The 2027 speaker lineup will be announced after selections.');
          expect(markup).not.toContain('No speakers are listed for this event.');
          expect(markup).not.toContain('Speakers will be announced soon.');
          expect(markup).not.toContain('data-card=');
        }
      },
    );

    it.each([
      ['not-open', { cfpOpen: false, cfpCloseDate: CLOSE }],
      ['closed', { cfpOpen: true, cfpCloseDate: new Date('2026-10-01T00:00:00.000Z') }],
    ] as const)(
      'case 3: %s with sessions omits the lineup line on default and broadside',
      async (_name, overrides) => {
        for (const broadside of [false, true]) {
          const markup = await renderSpeakers({ ...overrides, broadside, sessions: [talk] });
          expect(markup).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
          expect(markup).toContain('data-card="Ada Lovelace');
          expect(markup).not.toContain('announced after selections');
          expect(markup).not.toContain('No speakers are listed for this event.');
        }
      },
    );

    it.each(['event-completed', 'event-cancelled', 'event-ended'] as const)(
      'case 4: %s omits the lineup line with sessions and lists none without them',
      async (reason) => {
        const overrides =
          reason === 'event-completed'
            ? { status: 'COMPLETED' as const, cfpOpen: true }
            : reason === 'event-cancelled'
              ? { status: 'CANCELLED' as const, cfpOpen: true }
              : {
                  status: 'PUBLISHED' as const,
                  cfpOpen: true,
                  startDate: pastStart,
                  endDate: pastEnd,
                };
        for (const broadside of [false, true]) {
          const withSessions = await renderSpeakers({
            ...overrides,
            broadside,
            sessions: [reason === 'event-ended' ? pastTalk : talk],
          });
          expect(withSessions).toContain(broadside ? 'portrait-editorial' : 'flip-dense');
          if (reason === 'event-cancelled') {
            expect(withSessions).not.toContain('data-card="Ada Lovelace');
            expect(withSessions).toContain('No speakers are listed for this event.');
          } else {
            expect(withSessions).toContain('data-card="Ada Lovelace');
            expect(withSessions).not.toContain('No speakers are listed for this event.');
          }
          expect(withSessions).not.toContain('announced after selections');

          const empty = await renderSpeakers({ ...overrides, broadside, sessions: [] });
          expect(empty).not.toContain('announced after selections');
          expect(empty).toContain('No speakers are listed for this event.');
          expect(empty).not.toContain('Speakers will be announced soon.');
          expect(empty).not.toContain('data-card=');
        }
      },
    );
  });
});


it('orders equal display orders by UTF-8 bytes regardless of input or locale order', () => {
  const ids = ["\u{10000}", "\uE000", "a", "B"];
  const rows = ids.map((id) => ({ id, name: "Ada", title: id, displayOrder: 0 }));
  for (const input of [rows, [...rows].reverse(), [...rows].sort((a, b) => a.id.localeCompare(b.id))]) {
    expect(orderedSpeakerRows(input).map((row) => row.title)).toEqual(["B", "a", "\uE000", "\u{10000}"]);
    expect(peopleOnSession({ speakers: input })[0]?.jobTitle).toBe("B");
  }
  expect(rows.map((row) => row.id)).toEqual(ids);
  expect(orderedSpeakerRows([{ ...rows[0]!, displayOrder: -1 }, ...rows.slice(1)])[0]?.title).toBe("\u{10000}");
});


it('normalizes each loaded lineup once across every identity consumer without mutating direct session rows', async () => {
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  const sort = vi.spyOn(Array.prototype, 'sort');
  const sources = Array.from({ length: 80 }, (_, index) => session('bounded', { id: `session-${index}`,
    speakers: ['\u{10000}', '\uE000', 'a', 'B'].map((id) => ({ id, name: id === 'B' ? 'Ada' : `Person ${id}`, displayOrder: 0 })) }));
  const before = structuredClone(sources);
  for (let pass = 0; pass < 4; pass++) for (const source of sources) {
    expect(peopleOnSession(source).map(({ name }) => name)).toEqual(['Ada', 'Person a', 'Person \uE000', 'Person \u{10000}']);
    expect(directorySpeakerIdentities(source).map(({ name }) => name)).toEqual(peopleOnSession(source).map(({ name }) => name));
  }
  expect(encode).toHaveBeenCalledTimes(3840);
  expect(sort).toHaveBeenCalledTimes(960);
  encode.mockRestore(); sort.mockRestore();
  expect(sources).toEqual(before);
  table = [session('complete', { id: 'complete', speakers: [{ name: '---', displayOrder: -1 }, { name: 'Grace', displayOrder: 2 }, { name: 'Ada', displayOrder: 1 }] })];
  const selected = structuredClone(table[0].speakers);
  const direct = await findPublicSpeakerSessionUncached('complete', 'complete');
  expect(direct?.speakers).toEqual(selected);
  expect(peopleOnSession(direct!).map(({ name }) => name)).toEqual(['Ada', 'Grace']);
  expect(directorySpeakerIdentities(direct!).map(({ name }) => name)).toEqual(['Ada', 'Grace']);
  table[0].event.visibility = 'PRIVATE';
  mocks.access.mockResolvedValue({ ok: true, event: { id: 'complete', visibility: 'PRIVATE' } });
  const accessible = await findAccessibleSpeakerSessionUncached('complete', 'complete', 'fixture');
  expect(accessible?.speakers).toEqual(selected);
  expect(peopleOnSession(accessible!).map(({ name }) => name)).toEqual(['Ada', 'Grace']);
  expect(await findPublicSpeakerSessionUncached('complete', 'complete')).toBeNull();
});


it('handles missing IDs explicitly and invalidates derived order after caller edits', () => {
  const rows = [{ name: 'Missing' }, { id: 'a', name: 'Ada' }, { id: 'B', name: 'Grace' }];
  expect(orderedSpeakerRows(rows).map(({ name }) => name)).toEqual(['Missing', 'Grace', 'Ada']);
  orderedSpeakerRows(rows).reverse();
  expect(orderedSpeakerRows(rows).map(({ name }) => name)).toEqual(['Missing', 'Grace', 'Ada']);
  rows[2].id = 'z'; rows[0].name = '---';
  expect(orderedSpeakerRows(rows).map(({ name }) => name)).toEqual(['Ada', 'Grace']);
});

it('observes every current lineup eligibility and ordering input immediately', () => {
  const rows = [{ id: 'a', name: 'Ada', displayOrder: 0 }, { id: 'B', name: 'Grace', displayOrder: 0 }];
  expect(orderedSpeakerRows(rows)).toEqual([rows[1], rows[0]]);
  rows[0].displayOrder = -1;
  expect(orderedSpeakerRows(rows)).toEqual(rows);
  rows[0].name = '---';
  expect(orderedSpeakerRows(rows)).toEqual([rows[1]]);
  rows[0] = { id: '0', name: 'Ada', displayOrder: 0 };
  expect(orderedSpeakerRows(rows)).toEqual(rows);
  rows[1].id = '!';
  expect(orderedSpeakerRows(rows)).toEqual([rows[1], rows[0]]);
  rows.pop();
  expect(orderedSpeakerRows(rows)).toEqual(rows);
});
