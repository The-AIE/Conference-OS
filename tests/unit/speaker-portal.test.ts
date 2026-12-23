/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSpeakerSuccessChecklist } from '@/lib/success-checklists';
import { buildSpeakerReadinessRows } from '@/lib/reports/program-report-rows';

type TalkRow = {
  id: string;
  eventId: string;
  clerkUserId: string | null;
  firstName: string;
  lastName: string;
  email: string;
  talkTitle: string;
  status: string;
  bio: string;
  photoUrl: string | null;
  slidesUrl: string | null;
  avNeeds: string | null;
  sessionId: string | null;
  coPresentersJson: string | null;
  updatedAt: Date;
  event: { name: string; slug: string; demoMode?: boolean; startDate: Date };
  session: {
    eventId: string;
    speakerName: string | null;
    speakerClerkUserId: string | null;
    startTime: Date;
    slidesUrl: string | null;
  } | null;
  commsLog: Array<{
    sentAt: Date | null;
    status: string;
    recipientEmail: string;
    eventId: string;
    commType: string;
  }>;
};

const mocks = vi.hoisted(() => ({
  rows: [] as TalkRow[],
  queryRaw: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  claim: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    cfpSubmission: {
      findMany: mocks.findMany,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock('@/lib/cfp-submission-claim', () => ({
  claimCfpSubmissionsForCurrentUser: mocks.claim,
}));

vi.mock('@/lib/speaker-public-share-kit', () => ({
  resolvePublicSpeakerShareKitHref: async () => null,
}));

import {
  loadSpeakerPortalTalks,
  speakerPortalSubmissionWhere,
} from '@/lib/speaker-portal';

const NOW = new Date('2027-03-10T12:00:00.000Z');
const SENT = new Date('2027-03-08T12:00:00.000Z');
const EXPIRED = new Date('2027-03-01T12:00:00.000Z');

const actor = {
  id: 'user-ada',
  email: 'ada@example.com',
  verifiedEmails: ['ada@example.com'],
};

function talk(overrides: Partial<TalkRow> & Pick<TalkRow, 'id'>): TalkRow {
  return {
    eventId: 'event-a',
    clerkUserId: actor.id,
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    talkTitle: 'Notes on the engine',
    status: 'ACCEPTED',
    bio: 'Mathematician',
    photoUrl: 'https://cdn.example/ada.jpg',
    slidesUrl: 'https://cdn.example/ada.pdf',
    avNeeds: 'HDMI',
    sessionId: null,
    coPresentersJson: null,
    updatedAt: new Date('2027-03-09T00:00:00.000Z'),
    event: {
      name: 'Harbor Forum',
      slug: 'harbor-forum',
      demoMode: false,
      startDate: new Date('2027-06-01T00:00:00.000Z'),
    },
    session: null,
    commsLog: [
      {
        sentAt: SENT,
        status: 'SENT',
        recipientEmail: 'ada@example.com',
        eventId: 'event-a',
        commType: 'CFP_ACCEPTED',
      },
    ],
    ...overrides,
  };
}

function matchesAccess(
  row: TalkRow,
  where: {
    status?: { in: string[] };
    clerkUserId?: string;
    OR?: Array<{ clerkUserId?: string | null; id?: { in: string[] } }>;
  },
): boolean {
  if (where.status?.in && !where.status.in.includes(row.status)) return false;
  if (where.clerkUserId) return row.clerkUserId === where.clerkUserId;
  if (where.OR) {
    return where.OR.some((clause) => {
      if (clause.clerkUserId && typeof clause.clerkUserId === 'string') {
        return row.clerkUserId === clause.clerkUserId;
      }
      if (clause.id?.in) {
        return clause.id.in.includes(row.id) && row.clerkUserId === null;
      }
      return false;
    });
  }
  return true;
}

describe('speaker portal talks (#818)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rows = [];
    mocks.queryRaw.mockImplementation(async (query: { values: unknown[] }) => {
      const emails = query.values.find(Array.isArray) as string[];
      return mocks.rows
        .filter((row) => emails.includes(row.email.trim().toLowerCase()))
        .map((row) => ({ id: row.id }));
    });
    mocks.findMany.mockImplementation(async (args: { where: Parameters<typeof matchesAccess>[1] }) =>
      mocks.rows.filter((row) => matchesAccess(row, args.where)),
    );
    mocks.updateMany.mockResolvedValue({ count: 0 });
  });

  it('shows every eligible talk across events with its own checklist, status, deadline, and headshot', async () => {
    mocks.rows = [
      talk({
        id: 'talk-a',
        talkTitle: 'Harbor keynote',
        status: 'CONFIRMED',
        photoUrl: 'https://cdn.example/harbor.jpg',
      }),
      talk({
        id: 'talk-b',
        eventId: 'event-b',
        talkTitle: 'Orbital workshop',
        status: 'ACCEPTED',
        event: {
          name: 'Orbital Summit',
          slug: 'orbital-summit',
          demoMode: false,
          startDate: new Date('2027-06-01T00:00:00.000Z'),
        },
        commsLog: [
          {
            sentAt: SENT,
            status: 'SENT',
            recipientEmail: 'ada@example.com',
            eventId: 'event-b',
            commType: 'CFP_ACCEPTED',
          },
        ],
      }),
    ];

    const talks = await loadSpeakerPortalTalks(actor, NOW);
    expect(talks).toHaveLength(2);
    expect(talks.map((row) => row.talkTitle).sort()).toEqual([
      'Harbor keynote',
      'Orbital workshop',
    ]);
    const harbor = talks.find((row) => row.id === 'talk-a')!;
    const orbital = talks.find((row) => row.id === 'talk-b')!;
    expect(harbor.event.name).toBe('Harbor Forum');
    expect(orbital.event.name).toBe('Orbital Summit');
    expect(harbor.status).toBe('CONFIRMED');
    expect(orbital.status).toBe('ACCEPTED');
    expect(harbor.photoUrl).toBe('https://cdn.example/harbor.jpg');
    expect(orbital.invitation.state).toBe('pending');
    expect(orbital.canRespond).toBe(true);
    expect(orbital.checklist.items.length).toBeGreaterThan(0);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it('includes a verified unclaimed talk and hides another account and unrelated email', async () => {
    mocks.rows = [
      talk({ id: 'owned', clerkUserId: actor.id }),
      talk({
        id: 'unclaimed',
        clerkUserId: null,
        talkTitle: 'Unclaimed lighting talk',
      }),
      talk({
        id: 'claimed-other',
        clerkUserId: 'user-other',
        talkTitle: 'Someone else',
      }),
      talk({
        id: 'unrelated',
        clerkUserId: null,
        email: 'other@example.com',
        talkTitle: 'Unrelated',
      }),
    ];

    const talks = await loadSpeakerPortalTalks(actor, NOW);
    expect(talks.map((row) => row.id).sort()).toEqual(['owned', 'unclaimed']);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('marks missing profile fields incomplete and agrees with the organizer report', async () => {
    const missing = talk({
      id: 'missing',
      status: 'ACCEPTED',
      bio: '   ',
      photoUrl: null,
      slidesUrl: null,
      avNeeds: null,
    });
    mocks.rows = [missing];

    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    const report = buildSpeakerReadinessRows([
      {
        id: missing.id,
        firstName: missing.firstName,
        lastName: missing.lastName,
        email: missing.email,
        talkTitle: missing.talkTitle,
        trackPreference: null,
        status: missing.status,
        bio: missing.bio,
        photoUrl: missing.photoUrl,
        slidesUrl: missing.slidesUrl,
        avNeeds: missing.avNeeds,
        sessionTrackName: null,
        sessionSlidesUrl: null,
      },
    ])[0]!;
    const items = Object.fromEntries(
      portal!.checklist.items.map((item) => [item.id, item.done]),
    );
    expect(items.submit_bio).toBe(false);
    expect(items.submit_photo).toBe(false);
    expect(report.bio).toBe('Missing');
    expect(report.photo).toBe('Missing');
    expect(report.ready).toBe('No');
    expect(items.confirm_participation).toBe(report.confirmed === 'Yes');
    expect(items.upload_slides).toBe(report.slides === 'Yes');
    expect(items.av_needs).toBe(report.avNeeds === 'Yes');
  });

  it('shows an expired invitation deadline without claiming the talk', async () => {
    mocks.rows = [
      talk({
        id: 'expired',
        commsLog: [
          {
            sentAt: EXPIRED,
            status: 'SENT',
            recipientEmail: 'ada@example.com',
            eventId: 'event-a',
            commType: 'CFP_ACCEPTED',
          },
        ],
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    expect(portal?.invitation.state).toBe('overdue');
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('does not use slides or schedule from a mislinked same-event session', async () => {
    mocks.rows = [
      talk({
        id: 'mislinked',
        slidesUrl: null,
        sessionId: 'sess-other',
        session: {
          eventId: 'event-a',
          speakerName: 'Grace Hopper',
          speakerClerkUserId: 'user-grace',
          startTime: new Date('2027-06-01T15:00:00.000Z'),
          slidesUrl: 'https://cdn.example/grace.pdf',
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    const items = Object.fromEntries(
      portal!.checklist.items.map((item) => [item.id, item.done]),
    );
    expect(items.upload_slides).toBe(false);
    expect(items.session_scheduled).toBe(false);

    const report = buildSpeakerReadinessRows([
      {
        id: 'mislinked',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        talkTitle: 'Notes on the engine',
        trackPreference: null,
        status: 'ACCEPTED',
        bio: 'Mathematician',
        photoUrl: 'https://cdn.example/ada.jpg',
        slidesUrl: null,
        avNeeds: 'HDMI',
        sessionTrackName: null,
        sessionSlidesUrl: null,
      },
    ])[0]!;
    expect(report.slides).toBe('Missing');
  });

  it('does not treat a replaced presenter session as this talk after unlink', async () => {
    mocks.rows = [
      talk({
        id: 'replaced',
        slidesUrl: null,
        sessionId: 'sess-reused',
        session: {
          eventId: 'event-a',
          speakerName: 'Replacement Person',
          speakerClerkUserId: 'user-new',
          startTime: new Date('2027-06-01T15:00:00.000Z'),
          slidesUrl: 'https://cdn.example/new.pdf',
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    const scheduled = portal!.checklist.items.find(
      (item) => item.id === 'session_scheduled',
    );
    expect(scheduled?.done).toBe(false);
  });

  it('builds the access filter from owned rows and verified unclaimed ids only', async () => {
    mocks.queryRaw.mockResolvedValue([{ id: 'unclaimed' }]);
    await expect(speakerPortalSubmissionWhere(actor)).resolves.toEqual({
      OR: [
        { clerkUserId: actor.id },
        { id: { in: ['unclaimed'] }, clerkUserId: null },
      ],
    });
  });

  it('drops an unclaimed talk when the stored email no longer matches a verified address', async () => {
    mocks.rows = [
      talk({
        id: 'erased',
        clerkUserId: null,
        email: 'erased@erased.invalid',
      }),
    ];
    mocks.queryRaw.mockResolvedValue([{ id: 'erased' }]);
    await expect(loadSpeakerPortalTalks(actor, NOW)).resolves.toEqual([]);
  });

  it('keeps the response deadline but withholds the invitation link when the CFP email is unverified', async () => {
    mocks.rows = [
      talk({
        id: 'owned-unverified',
        email: 'invite@example.com',
        commsLog: [
          {
            sentAt: SENT,
            status: 'SENT',
            recipientEmail: 'invite@example.com',
            eventId: 'event-a',
            commType: 'CFP_ACCEPTED',
          },
        ],
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    expect(portal?.invitation.state).toBe('pending');
    expect(portal?.canRespond).toBe(false);
    expect(portal?.responseBlockedReason).toBe('unverified-email');
  });

  it('blocks demo invitation responses without asking the speaker to verify email', async () => {
    mocks.rows = [
      talk({
        id: 'demo-talk',
        event: {
          name: 'Harbor Forum',
          slug: 'harbor-forum',
          demoMode: true,
          startDate: new Date('2027-06-01T00:00:00.000Z'),
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    expect(portal?.invitation.state).toBe('pending');
    expect(portal?.canRespond).toBe(false);
    expect(portal?.responseBlockedReason).toBe('demo');
  });

  it('closes an accepted invitation after the event has started', async () => {
    mocks.rows = [
      talk({
        id: 'started',
        event: {
          name: 'Harbor Forum',
          slug: 'harbor-forum',
          demoMode: false,
          startDate: NOW,
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    expect(portal?.invitation.state).toBe('inactive');
    expect(portal?.canRespond).toBe(false);
  });

  it('keeps an unclaimed linked session bound after an organizer rename', async () => {
    mocks.rows = [
      talk({
        id: 'unclaimed-renamed',
        clerkUserId: null,
        slidesUrl: null,
        sessionId: 'sess-ada',
        session: {
          eventId: 'event-a',
          speakerName: 'Ada L.',
          speakerClerkUserId: actor.id,
          startTime: new Date('2027-06-01T15:00:00.000Z'),
          slidesUrl: 'https://cdn.example/session.pdf',
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    const items = Object.fromEntries(
      portal!.checklist.items.map((item) => [item.id, item.done]),
    );
    expect(items.upload_slides).toBe(true);
    expect(items.session_scheduled).toBe(true);
  });

  it('keeps a same-name session on an unclaimed talk when the session account differs', async () => {
    mocks.rows = [
      talk({
        id: 'unclaimed-other-account',
        clerkUserId: null,
        slidesUrl: null,
        sessionId: 'sess-ada',
        session: {
          eventId: 'event-a',
          speakerName: 'Ada Lovelace',
          speakerClerkUserId: 'user-other',
          startTime: new Date('2027-06-01T15:00:00.000Z'),
          slidesUrl: 'https://cdn.example/session.pdf',
        },
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    const items = Object.fromEntries(
      portal!.checklist.items.map((item) => [item.id, item.done]),
    );
    expect(items.upload_slides).toBe(true);
    expect(items.session_scheduled).toBe(true);
  });

  it('withholds the invitation link when the talk has another presenter', async () => {
    mocks.rows = [
      talk({
        id: 'co-presented',
        coPresentersJson: JSON.stringify([{ name: 'Grace Hopper' }]),
      }),
    ];
    const [portal] = await loadSpeakerPortalTalks(actor, NOW);
    expect(portal?.invitation.state).toBe('pending');
    expect(portal?.canRespond).toBe(false);
    expect(portal?.responseBlockedReason).toBe('organizer');
  });

  it('does not claim submissions when the speaker page loads', () => {
    const page = readFileSync(
      join(process.cwd(), 'src/app/(public)/speaker/page.tsx'),
      'utf8',
    );
    const portal = readFileSync(
      join(process.cwd(), 'src/lib/speaker-portal.ts'),
      'utf8',
    );
    expect(page).not.toContain('claimCfpSubmissionsForCurrentUser');
    expect(portal).not.toContain('claimCfpSubmissionsForCurrentUser');
    expect(portal).not.toContain('updateMany');
    expect(page).toContain('loadSpeakerPortalTalks');
  });
});

describe('portal checklist agrees with organizer readiness gaps', () => {
  it('uses the same confirmation, bio, photo, slides, and AV result', () => {
    const input = {
      status: 'CONFIRMED',
      bio: 'Bio',
      photoUrl: 'https://cdn.example/p.jpg',
      slidesUrl: null as string | null,
      avNeeds: 'HDMI',
      sessionSlidesUrl: 'https://cdn.example/s.pdf',
    };
    const checklist = buildSpeakerSuccessChecklist({
      eventSlug: 'harbor-forum',
      cfp: {
        status: input.status,
        bio: input.bio,
        photoUrl: input.photoUrl,
        slidesUrl: input.slidesUrl,
        avNeeds: input.avNeeds,
        sessionId: 'sess',
      },
      session: {
        startTime: new Date('2027-06-01T15:00:00.000Z'),
        slidesUrl: input.sessionSlidesUrl,
      },
    });
    const report = buildSpeakerReadinessRows([
      {
        id: 'talk',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        talkTitle: 'Talk',
        trackPreference: null,
        status: input.status,
        bio: input.bio,
        photoUrl: input.photoUrl,
        slidesUrl: input.slidesUrl,
        avNeeds: input.avNeeds,
        sessionTrackName: null,
        sessionSlidesUrl: input.sessionSlidesUrl,
      },
    ])[0]!;
    const done = Object.fromEntries(
      checklist.items.map((item) => [item.id, item.done]),
    );
    expect(done.confirm_participation).toBe(report.confirmed === 'Yes');
    expect(done.submit_bio).toBe(report.bio === 'Yes');
    expect(done.submit_photo).toBe(report.photo === 'Yes');
    expect(done.upload_slides).toBe(report.slides === 'Yes');
    expect(done.av_needs).toBe(report.avNeeds === 'Yes');
    expect(report.ready).toBe('Yes');
  });
});
