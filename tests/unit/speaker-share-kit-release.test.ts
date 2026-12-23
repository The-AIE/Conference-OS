/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  cfpFindMany: vi.fn(),
  sessionFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  access: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cfpSubmission: { findMany: mocks.cfpFindMany },
    session: { findFirst: mocks.sessionFindFirst },
    event: { findUnique: mocks.eventFindUnique },
    userProfile: { findMany: async () => [] },
    $queryRaw: async () => [],
  },
}));

vi.mock('@/lib/public-event-access', async (original) => ({
  ...(await original<typeof PublicAccess>()),
  resolvePublicEventAccess: mocks.access,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

vi.mock('../../src/app/(public)/speaker/headshot-uploader', () => ({
  SpeakerHeadshotUploader: () => null,
}));

import SpeakerPage from '../../src/app/(public)/speaker/page';
import type * as PublicAccess from '@/lib/public-event-access';
import { findAccessibleSpeakerSessionUncached, findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';
import {
  resolvePublicSpeakerShareKitHref,
  viewerOwnsSpeakerTalk,
  viewerPresentsPublicSession,
} from '@/lib/speaker-public-share-kit';
import { buildSpeakerSuccessChecklist } from '@/lib/success-checklists';

const EVENT_START = new Date('2026-03-23T00:00:00Z');
const EVENT_END = new Date('2026-03-25T23:00:00Z');
const SHARE_HREF = '/events/example-conf/speakers/sess-ada/share';

const SPEAKER = {
  id: 'user_ada',
  email: 'ada@example.com',
  verifiedEmails: ['ada@example.com'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'speaker',
};

const ADMIN = {
  ...SPEAKER,
  id: 'user_admin',
  email: 'admin@example.com',
  verifiedEmails: ['admin@example.com'],
  firstName: 'Admin',
  lastName: 'User',
  role: 'admin',
};

type EventFixture = {
  id: string;
  status: string;
  visibility: 'PUBLIC' | 'PRIVATE';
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
  speakers: Array<{
    id: string;
    name: string;
    title: null;
    company: null;
    imageUrl: null;
    linkedinUrl: null;
    bio: null;
    displayOrder: number;
    clerkUserId: string | null;
  }>;
  event: EventFixture;
  cfpSubmission: null;
};

type SubmissionFixture = {
  id: string;
  talkTitle: string;
  status: string;
  bio: string | null;
  photoUrl: string | null;
  slidesUrl: string | null;
  avNeeds: string | null;
  sessionId: string | null;
  clerkUserId: string | null;
  email: string;
  firstName: string;
  lastName: string;
  eventId: string;
  event: { name: string; slug: string; demoMode: boolean; startDate: Date };
  session: {
    id: string;
    eventId: string;
    title: string;
    speakerName: string | null;
    speakerClerkUserId: string | null;
    startTime: Date;
    slidesUrl: string | null;
  } | null;
  commsLog: [];
};

function eventFor(
  slug: string,
  overrides: Partial<EventFixture> = {},
): EventFixture {
  return {
    id: `evt-${slug}`,
    status: 'PUBLISHED',
    visibility: 'PUBLIC',
    name: 'Example Conf',
    slug,
    hashtag: null,
    xHandle: null,
    timezone: 'UTC',
    scheduleStatus: 'PUBLISHED',
    startDate: EVENT_START,
    endDate: EVENT_END,
    ...overrides,
  };
}

function sessionFor(
  slug: string,
  overrides: Partial<SessionFixture> = {},
): SessionFixture {
  return {
    eventId: `evt-${slug}`,
    id: 'sess-ada',
    title: 'Analytical Engines',
    description: null,
    sessionType: 'TALK',
    isPublished: true,
    speakerName: 'Ada Lovelace',
    speakerTitle: null,
    speakerCompany: null,
    speakerBio: null,
    speakerPhoto: null,
    speakerXHandle: null,
    speakerLinkedin: null,
    speakerClerkUserId: SPEAKER.id,
    startTime: new Date('2026-03-23T14:00:00Z'),
    endTime: new Date('2026-03-23T15:00:00Z'),
    room: null,
    speakers: [],
    cfpSubmission: null,
    ...overrides,
    event: overrides.event ?? eventFor(slug),
  };
}

function submissionFor(
  overrides: Partial<SubmissionFixture> = {},
): SubmissionFixture {
  return {
    id: 'cfp-ada',
    talkTitle: 'Analytical Engines',
    status: 'CONFIRMED',
    bio: 'Notes on the engine.',
    photoUrl: 'https://cdn.example/ada.jpg',
    slidesUrl: 'https://cdn.example/ada.pdf',
    avNeeds: 'HDMI',
    sessionId: 'sess-ada',
    clerkUserId: SPEAKER.id,
    email: SPEAKER.email,
    firstName: SPEAKER.firstName ?? 'Ada',
    lastName: SPEAKER.lastName ?? 'Lovelace',
    eventId: 'evt-example-conf',
    event: {
      name: 'Example Conf',
      slug: 'example-conf',
      demoMode: false,
      startDate: EVENT_START,
    },
    session: {
      id: 'sess-ada',
      eventId: 'evt-example-conf',
      title: 'Analytical Engines',
      speakerName: 'Ada Lovelace',
      speakerClerkUserId: SPEAKER.id,
      startTime: new Date('2026-03-23T14:00:00Z'),
      slidesUrl: 'https://cdn.example/ada.pdf',
    },
    commsLog: [],
    ...overrides,
  };
}

type SessionWhere = {
  id?: string;
  isPublished?: boolean;
  event?: { slug?: string };
  sessionType?: { notIn?: string[] };
  OR?: Array<{ speakerName?: { not?: null }; speakers?: { some?: object } }>;
};

function sessionMatches(row: SessionFixture, where: SessionWhere = {}): boolean {
  if (where.id && row.id !== where.id) return false;
  if (where.isPublished === true && !row.isPublished) return false;
  if (where.event?.slug && row.event.slug !== where.event.slug) return false;
  if (where.sessionType?.notIn?.includes(row.sessionType)) return false;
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

let sessions: SessionFixture[] = [];
let submissions: SubmissionFixture[] = [];

function talkInput(submission: SubmissionFixture) {
  return {
    status: submission.status,
    clerkUserId: submission.clerkUserId,
    email: submission.email,
    firstName: submission.firstName,
    lastName: submission.lastName,
    sessionId: submission.sessionId,
    eventSlug: submission.event.slug,
  };
}

async function renderSpeakerPage(): Promise<string> {
  return renderToStaticMarkup(await SpeakerPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  sessions = [sessionFor('example-conf')];
  submissions = [submissionFor()];
  mocks.requirePageActor.mockResolvedValue(SPEAKER);
  mocks.cfpFindMany.mockImplementation(async () => submissions);
  mocks.sessionFindFirst.mockImplementation(
    async ({ where }: { where: SessionWhere }) =>
      sessions.find((row) => sessionMatches(row, where)) ?? null,
  );
  mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { slug: string } }) => {
    const row = sessions.find((session) => session.event.slug === where.slug);
    return row
      ? {
          id: row.event.id,
          slug: row.event.slug,
          status: row.event.status,
          visibility: row.event.visibility,
          accessPasswordHash: row.event.visibility === 'PRIVATE' ? 'hash' : null,
        }
      : null;
  });
  mocks.access.mockImplementation(async (slug: string) => {
    const row = sessions.find((session) => session.event.slug === slug);
    if (!row) return { ok: false, status: 404, error: 'Event not found' };
    return {
      ok: true,
      event: {
        id: row.event.id,
        slug: row.event.slug,
        status: row.event.status,
        visibility: row.event.visibility,
        accessPasswordHash: row.event.visibility === 'PRIVATE' ? 'hash' : null,
      },
    };
  });
});

describe('public speaker share kit release gate (#820)', () => {
  it('resolves a released public kit for the confirmed matching presenter', async () => {
    const session = await findPublicSpeakerSessionUncached('example-conf', 'sess-ada');
    expect(session?.id).toBe('sess-ada');
    expect(session?.event.slug).toBe('example-conf');

    await expect(
      resolvePublicSpeakerShareKitHref(SPEAKER, talkInput(submissions[0]!)),
    ).resolves.toBe(SHARE_HREF);

    const html = await renderSpeakerPage();
    expect(html).toContain(SHARE_HREF);
    expect(html).toContain('Open your public share kit');
    expect(mocks.sessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'sess-ada',
          isPublished: true,
          event: { slug: 'example-conf' },
        }),
      }),
    );
  });

  it('hides the optional share kit without changing readiness progress', async () => {
    const released = await renderSpeakerPage();
    expect(released).toContain(SHARE_HREF);

    sessions = [sessionFor('example-conf', { isPublished: false })];
    const hidden = await renderSpeakerPage();
    expect(hidden).not.toContain(SHARE_HREF);
    expect(hidden).not.toContain('Open your public share kit');

    const shownChecklist = buildSpeakerSuccessChecklist({
      eventSlug: 'example-conf',
      publicShareKitHref: SHARE_HREF,
      cfp: {
        status: 'CONFIRMED',
        bio: submissions[0]!.bio,
        photoUrl: submissions[0]!.photoUrl,
        slidesUrl: submissions[0]!.slidesUrl,
        avNeeds: submissions[0]!.avNeeds,
        sessionId: submissions[0]!.sessionId,
      },
      session: submissions[0]!.session,
    });
    const hiddenChecklist = buildSpeakerSuccessChecklist({
      eventSlug: 'example-conf',
      publicShareKitHref: null,
      cfp: {
        status: 'CONFIRMED',
        bio: submissions[0]!.bio,
        photoUrl: submissions[0]!.photoUrl,
        slidesUrl: submissions[0]!.slidesUrl,
        avNeeds: submissions[0]!.avNeeds,
        sessionId: submissions[0]!.sessionId,
      },
      session: submissions[0]!.session,
    });
    expect(shownChecklist.progressPercent).toBe(hiddenChecklist.progressPercent);
    expect(shownChecklist.requiredTotal).toBe(hiddenChecklist.requiredTotal);
    expect(shownChecklist.requiredDone).toBe(hiddenChecklist.requiredDone);
    expect(released).toContain(`${shownChecklist.requiredDone} of ${shownChecklist.requiredTotal} required done`);
    expect(hidden).toContain(`${hiddenChecklist.requiredDone} of ${hiddenChecklist.requiredTotal} required done`);
    expect(released).toContain(`(${shownChecklist.progressPercent}%)`);
    expect(hidden).toContain(`(${hiddenChecklist.progressPercent}%)`);
  });

  it.each([
    {
      name: 'private event',
      session: sessionFor('example-conf', {
        event: eventFor('example-conf', { visibility: 'PRIVATE' }),
      }),
    },
    {
      name: 'draft schedule',
      session: sessionFor('example-conf', {
        event: eventFor('example-conf', { scheduleStatus: 'DRAFT' }),
      }),
    },
    {
      name: 'unpublished session',
      session: sessionFor('example-conf', { isPublished: false }),
    },
    {
      name: 'different event',
      session: sessionFor('other-conf'),
      submission: submissionFor({
        event: {
          name: 'Example Conf',
          slug: 'example-conf',
          demoMode: false,
          startDate: EVENT_START,
        },
      }),
    },
  ])(
    'does not offer a public kit for a $name, even for a privileged viewer',
    async ({ session, submission }) => {
      sessions = [session];
      submissions = [submission ?? submissionFor()];

      expect(await findPublicSpeakerSessionUncached('example-conf', 'sess-ada')).toBeNull();

      mocks.requirePageActor.mockResolvedValue(ADMIN);
      submissions = [
        submissionFor({
          ...(submission ?? {}),
          clerkUserId: ADMIN.id,
          email: ADMIN.email,
        }),
      ];
      sessions = [
        {
          ...session,
          speakerClerkUserId: ADMIN.id,
        },
      ];

      if (
        session.event.visibility === 'PRIVATE' &&
        session.isPublished &&
        session.event.scheduleStatus !== 'DRAFT' &&
        session.event.slug === 'example-conf'
      ) {
        expect(
          await findAccessibleSpeakerSessionUncached('example-conf', 'sess-ada', 'unlock'),
        ).not.toBeNull();
      }
      expect(await findPublicSpeakerSessionUncached('example-conf', 'sess-ada')).toBeNull();

      await expect(
        resolvePublicSpeakerShareKitHref(ADMIN, talkInput(submissions[0]!)),
      ).resolves.toBeNull();

      const html = await renderSpeakerPage();
      expect(html).not.toContain('/share');
      expect(html).not.toContain('Open your public share kit');
    },
  );

  it('does not offer a public kit when the presenter does not match, even for a privileged viewer', async () => {
    sessions = [
      sessionFor('example-conf', {
        speakerClerkUserId: 'user_grace',
        speakerName: 'Grace Hopper',
      }),
    ];
    expect(await findPublicSpeakerSessionUncached('example-conf', 'sess-ada')).not.toBeNull();
    expect(
      viewerPresentsPublicSession(sessions[0]!, SPEAKER.id, 'Ada Lovelace'),
    ).toBe(false);

    mocks.requirePageActor.mockResolvedValue(ADMIN);
    submissions = [
      submissionFor({
        clerkUserId: ADMIN.id,
        email: ADMIN.email,
      }),
    ];

    await expect(
      resolvePublicSpeakerShareKitHref(ADMIN, talkInput(submissions[0]!)),
    ).resolves.toBeNull();
    await expect(
      resolvePublicSpeakerShareKitHref(SPEAKER, talkInput(submissionFor())),
    ).resolves.toBeNull();

    const html = await renderSpeakerPage();
    expect(html).not.toContain(SHARE_HREF);
    expect(html).not.toContain('Open your public share kit');
  });

  it('does not treat staff role as presenter ownership', async () => {
    expect(viewerOwnsSpeakerTalk(ADMIN, submissionFor())).toBe(false);
    await expect(
      resolvePublicSpeakerShareKitHref(ADMIN, talkInput(submissionFor())),
    ).resolves.toBeNull();
  });

  it('does not offer a public kit to a former presenter after an unlinked replacement', async () => {
    sessions = [
      sessionFor('example-conf', {
        speakerClerkUserId: null,
        speakerName: 'Grace Hopper',
      }),
    ];
    expect(await findPublicSpeakerSessionUncached('example-conf', 'sess-ada')).not.toBeNull();
    expect(
      viewerPresentsPublicSession(sessions[0]!, SPEAKER.id, 'Ada Lovelace'),
    ).toBe(false);
    await expect(
      resolvePublicSpeakerShareKitHref(SPEAKER, talkInput(submissionFor())),
    ).resolves.toBeNull();
    const html = await renderSpeakerPage();
    expect(html).toContain('Speaker readiness checklist');
    expect(html).not.toContain(SHARE_HREF);
    expect(html).not.toContain('Open your public share kit');
  });

  it('offers a public kit when an unclaimed talk matches a secondary verified email', async () => {
    const secondary = {
      ...SPEAKER,
      email: 'primary@example.com',
      verifiedEmails: ['primary@example.com', 'ada@example.com'],
    };
    mocks.requirePageActor.mockResolvedValue(secondary);
    submissions = [
      submissionFor({
        clerkUserId: null,
        email: 'ada@example.com',
      }),
    ];
    mocks.cfpFindMany.mockImplementation(async () => submissions);

    const html = await renderSpeakerPage();
    expect(html).toContain(SHARE_HREF);
    expect(html).toContain('Open your public share kit');
  });

  it('still offers a public kit when the current unlinked presenter name matches', async () => {
    sessions = [
      sessionFor('example-conf', {
        speakerClerkUserId: null,
        speakerName: 'Ada Lovelace',
      }),
    ];
    await expect(
      resolvePublicSpeakerShareKitHref(SPEAKER, talkInput(submissionFor())),
    ).resolves.toBe(SHARE_HREF);
    const html = await renderSpeakerPage();
    expect(html).toContain(SHARE_HREF);
  });

  it('keeps other talks visible when one optional kit lookup rejects', async () => {
    submissions = [
      submissionFor(),
      submissionFor({
        id: 'cfp-grace',
        talkTitle: 'Compilers',
        sessionId: 'sess-grace',
        firstName: 'Ada',
        lastName: 'Lovelace',
      }),
    ];
    sessions = [
      sessionFor('example-conf'),
      sessionFor('example-conf', {
        id: 'sess-grace',
        title: 'Compilers',
        speakerName: 'Ada Lovelace',
      }),
    ];
    mocks.sessionFindFirst.mockImplementation(
      async ({ where }: { where: SessionWhere }) => {
        if (where.id === 'sess-grace') throw new Error('lookup failed');
        return sessions.find((row) => sessionMatches(row, where)) ?? null;
      },
    );

    const html = await renderSpeakerPage();
    expect(html).toContain('Analytical Engines');
    expect(html).toContain('Compilers');
    expect(html).toContain(SHARE_HREF);
    expect(html).not.toContain('/events/example-conf/speakers/sess-grace/share');
  });

  it('does not offer a public kit until participation is confirmed', async () => {
    submissions = [submissionFor({ status: 'ACCEPTED' })];
    expect(await findPublicSpeakerSessionUncached('example-conf', 'sess-ada')).not.toBeNull();
    await expect(
      resolvePublicSpeakerShareKitHref(SPEAKER, talkInput(submissions[0]!)),
    ).resolves.toBeNull();
    const html = await renderSpeakerPage();
    expect(html).not.toContain(SHARE_HREF);
  });
});
