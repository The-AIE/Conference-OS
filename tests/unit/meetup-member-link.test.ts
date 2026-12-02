/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  updateUserMetadata: vi.fn(),
  getUserList: vi.fn(),
  tryAwardKarma: vi.fn(),
  karmaLedgerFindMany: vi.fn(),
  fetchGroupMembers: vi.fn(),
  fetchMemberAttendance: vi.fn(),
  findGroupMemberByEmail: vi.fn(),
  isMeetupProConfigured: vi.fn(),
}));

vi.mock('@clerk/backend', () => ({
  createClerkClient: () => ({
    users: {
      getUser: mocks.getUser,
      updateUserMetadata: mocks.updateUserMetadata,
      getUserList: mocks.getUserList,
    },
  }),
}));

vi.mock('@/lib/auth', () => ({
  isClerkConfigured: true,
}));

vi.mock('@/lib/karma', () => ({
  tryAwardKarma: mocks.tryAwardKarma,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    karmaLedgerEntry: {
      findMany: mocks.karmaLedgerFindMany,
    },
  },
}));

vi.mock('@/lib/meetup', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await vi.importActual<typeof import('../../src/lib/meetup')>(
    '../../src/lib/meetup'
  );
  return {
    ...actual,
    fetchGroupMembers: mocks.fetchGroupMembers,
    fetchMemberAttendance: mocks.fetchMemberAttendance,
    findGroupMemberByEmail: mocks.findGroupMemberByEmail,
    isMeetupProConfigured: mocks.isMeetupProConfigured,
  };
});

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import {
  awardMeetupKarmaForState,
  parseMeetupLinkState,
  toMeetupLinkPublicView,
  updateUserMeetupLink,
  type MeetupLinkState,
} from '../../src/lib/meetup-member-link';
import {
  isMeetupProConfigured,
  meetupGraphql,
  parseMeetupProfileUrl,
  resolveMeetupAccessToken,
} from '../../src/lib/meetup';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isMeetupProConfigured.mockReturnValue(false);
  mocks.tryAwardKarma.mockResolvedValue({ awarded: false, reason: 'already_awarded', activityKey: 'x' });
  mocks.karmaLedgerFindMany.mockResolvedValue([]);
  mocks.updateUserMetadata.mockResolvedValue({});
  mocks.getUser.mockResolvedValue({ privateMetadata: {} });
});

describe('parseMeetupProfileUrl', () => {
  it('parses member profile URLs', () => {
    expect(parseMeetupProfileUrl('https://www.meetup.com/members/12345678/')).toEqual({
      memberId: '12345678',
      profileUrl: 'https://www.meetup.com/members/12345678/',
    });
    expect(parseMeetupProfileUrl('https://meetup.com/members/99')).toEqual({
      memberId: '99',
      profileUrl: 'https://www.meetup.com/members/99/',
    });
  });

  it('rejects non-member URLs', () => {
    expect(parseMeetupProfileUrl('https://www.meetup.com/example-conf-live/')).toBeNull();
    expect(parseMeetupProfileUrl('https://example.com/members/1')).toBeNull();
    expect(parseMeetupProfileUrl('')).toBeNull();
    expect(parseMeetupProfileUrl(null)).toBeNull();
  });
});

describe('MEETUP_ACCESS_TOKEN env gate', () => {
  it('treats missing and placeholder tokens as unconfigured', () => {
    expect(resolveMeetupAccessToken({})).toBeNull();
    expect(resolveMeetupAccessToken({ MEETUP_ACCESS_TOKEN: '' })).toBeNull();
    expect(
      resolveMeetupAccessToken({ MEETUP_ACCESS_TOKEN: 'placeholder' })
    ).toBeNull();
    expect(
      resolveMeetupAccessToken({ MEETUP_ACCESS_TOKEN: 'real-token-abc' })
    ).toBe('real-token-abc');
  });

  it('meetupGraphql short-circuits without network when unconfigured', async () => {
    const fetchImpl = vi.fn();
    const result = await meetupGraphql(
      'query { self { id } }',
      {},
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    expect(result).toEqual({ ok: false, reason: 'not_configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['https://install.example/', 'Mozilla/5.0 (compatible; ConferenceOS/1.0; +https://install.example)'],
    ['', 'Mozilla/5.0 (compatible; ConferenceOS/1.0)'],
    ['https://install.example/path', 'Mozilla/5.0 (compatible; ConferenceOS/1.0)'],
  ])('identifies GraphQL with only the configured public origin (%s)', async (origin, expected) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: { self: { id: '1' } } }));
    const result = await meetupGraphql('query { self { id } }', {}, {
      env: { MEETUP_ACCESS_TOKEN: 'test-token', NEXT_PUBLIC_APP_URL: origin, VERCEL_PROJECT_PRODUCTION_URL: 'fallback.example' },
      fetchImpl,
    });
    expect(result).toEqual({ ok: true, data: { self: { id: '1' } } });
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('User-Agent')).toBe(expected);
  });

  it('meetupGraphql posts bearer token and returns data', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { self: { id: '1' } } }),
    });
    const result = await meetupGraphql(
      'query { self { id } }',
      {},
      {
        env: { MEETUP_ACCESS_TOKEN: 'secret-token' },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }
    );
    expect(result).toEqual({ ok: true, data: { self: { id: '1' } } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer secret-token');
  });
});

describe('parseMeetupLinkState / consent-aware public view', () => {
  it('defaults empty state', () => {
    expect(parseMeetupLinkState(null)).toMatchObject({
      displayConsent: false,
      memberId: null,
      meetupsAttended: null,
    });
  });

  it('does not expose profile without consent + basis', () => {
    const state: MeetupLinkState = {
      v: 1,
      memberId: '99',
      profileUrl: 'https://www.meetup.com/members/99/',
      displayConsent: false,
      linkBasis: 'user_provided',
      isGroupMember: true,
      meetupsAttended: 3,
      attendedEventIds: ['e1'],
      linkedAt: '2026-01-01T00:00:00.000Z',
      lastSyncedAt: null,
    };
    const view = toMeetupLinkPublicView(state, true);
    expect(view.showOnProfile).toBe(false);
    expect(view.profileUrl).toBeNull();
    expect(view.meetupsAttended).toBeNull();
  });

  it('exposes profile when consent + basis + membership', () => {
    const state: MeetupLinkState = {
      v: 1,
      memberId: '99',
      profileUrl: 'https://www.meetup.com/members/99/',
      displayConsent: true,
      linkBasis: 'email_match',
      isGroupMember: true,
      meetupsAttended: 4,
      attendedEventIds: [],
      linkedAt: '2026-01-01T00:00:00.000Z',
      lastSyncedAt: '2026-01-02T00:00:00.000Z',
    };
    const view = toMeetupLinkPublicView(state, true);
    expect(view.showOnProfile).toBe(true);
    expect(view.profileUrl).toBe('https://www.meetup.com/members/99/');
    expect(view.meetupsAttended).toBe(4);
  });
});

describe('awardMeetupKarmaForState', () => {
  it('awards meetup_member once and attendance per new event id when Pro on', async () => {
    mocks.tryAwardKarma
      .mockResolvedValueOnce({
        awarded: true,
        entryId: 'm1',
        points: 25,
        activityKey: 'meetup_member',
      })
      .mockResolvedValueOnce({
        awarded: true,
        entryId: 'a1',
        points: 5,
        activityKey: 'meetup_attendance',
      })
      .mockResolvedValueOnce({
        awarded: true,
        entryId: 'a2',
        points: 5,
        activityKey: 'meetup_attendance',
      });
    mocks.karmaLedgerFindMany.mockResolvedValue([
      { metadata: { meetupEventId: 'already' } },
    ]);

    const result = await awardMeetupKarmaForState(
      'user_1',
      {
        v: 1,
        memberId: '99',
        profileUrl: 'https://www.meetup.com/members/99/',
        displayConsent: true,
        linkBasis: 'email_match',
        isGroupMember: true,
        meetupsAttended: 3,
        attendedEventIds: ['already', 'e2', 'e3', 'count:1'],
        linkedAt: null,
        lastSyncedAt: null,
      },
      { proConfigured: true }
    );

    expect(result.memberAwarded).toBe(true);
    expect(result.attendanceAwards).toBe(2);
    expect(mocks.tryAwardKarma).toHaveBeenCalledWith(
      'user_1',
      'meetup_member',
      expect.objectContaining({
        metadata: expect.objectContaining({ meetupMemberId: '99' }),
      })
    );
    const attendanceCalls = mocks.tryAwardKarma.mock.calls.filter(
      (c) => c[1] === 'meetup_attendance'
    );
    expect(attendanceCalls).toHaveLength(2);
    expect(attendanceCalls.map((c) => c[2].metadata.meetupEventId).sort()).toEqual(
      ['e2', 'e3']
    );
  });

  it('awards nothing when Meetup Pro is unconfigured (no self-serve karma)', async () => {
    const result = await awardMeetupKarmaForState(
      'user_1',
      {
        v: 1,
        memberId: '99',
        profileUrl: 'https://www.meetup.com/members/99/',
        displayConsent: true,
        linkBasis: 'user_provided',
        isGroupMember: true,
        meetupsAttended: 9,
        attendedEventIds: ['e1', 'count:1'],
        linkedAt: null,
        lastSyncedAt: null,
      },
      { proConfigured: false }
    );
    expect(result).toEqual({ memberAwarded: false, attendanceAwards: 0 });
    expect(mocks.tryAwardKarma).not.toHaveBeenCalled();
  });
});

describe('updateUserMeetupLink', () => {
  it('stores user-provided profile URL with consent but awards no karma when Pro off', async () => {
    mocks.getUser.mockResolvedValue({ privateMetadata: {} });
    mocks.isMeetupProConfigured.mockReturnValue(false);

    const { view, state } = await updateUserMeetupLink(
      'user_1',
      {
        displayConsent: true,
        profileUrl: 'https://www.meetup.com/members/555/',
      },
      { email: 'a@example.com', env: {} }
    );

    expect(state.memberId).toBe('555');
    expect(state.linkBasis).toBe('user_provided');
    expect(state.displayConsent).toBe(true);
    expect(state.isGroupMember).toBeNull();
    expect(view.showOnProfile).toBe(true);
    expect(mocks.updateUserMetadata).toHaveBeenCalled();
    expect(mocks.tryAwardKarma).not.toHaveBeenCalled();
    expect(isMeetupProConfigured).toHaveBeenCalled();
  });

  it('rejects invalid Meetup profile URL', async () => {
    await expect(
      updateUserMeetupLink(
        'user_1',
        {
          displayConsent: true,
          profileUrl: 'https://example.com/not-meetup',
        },
        { env: {} }
      )
    ).rejects.toThrow(/Meetup profile URL/);
  });

  it('matches by email when Pro configured and no URL', async () => {
    mocks.getUser.mockResolvedValue({ privateMetadata: {} });
    mocks.isMeetupProConfigured.mockReturnValue(true);
    mocks.findGroupMemberByEmail.mockResolvedValue({
      memberId: '777',
      name: 'Pat',
      email: 'pat@example.com',
      profileUrl: 'https://www.meetup.com/members/777/',
    });
    mocks.fetchMemberAttendance.mockResolvedValue({
      ok: true,
      data: {
        memberId: '777',
        attendedCount: 2,
        eventIds: ['evt_a', 'evt_b'],
      },
    });
    mocks.tryAwardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'x',
      points: 5,
      activityKey: 'meetup_attendance',
    });

    const { state, view } = await updateUserMeetupLink(
      'user_1',
      { displayConsent: true, profileUrl: null },
      {
        email: 'pat@example.com',
        env: { MEETUP_ACCESS_TOKEN: 'tok' },
        members: [
          {
            memberId: '777',
            name: 'Pat',
            email: 'pat@example.com',
            profileUrl: 'https://www.meetup.com/members/777/',
          },
        ],
      }
    );

    // refreshMeetupLinkState uses findGroupMemberByEmail only when memberId missing;
    // with members list it verifies membership directly after email match.
    expect(state.memberId).toBe('777');
    expect(state.isGroupMember).toBe(true);
    expect(state.meetupsAttended).toBe(2);
    expect(state.attendedEventIds).toEqual(
      expect.arrayContaining(['evt_a', 'evt_b'])
    );
    expect(view.showOnProfile).toBe(true);
    expect(view.meetupsAttended).toBe(2);
  });
});
