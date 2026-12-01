/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { attendeeStatusCases, matchesRegistrationWhere } from '../fixtures/active-attendee';
import type * as EventMemberModule from '@/lib/event-member';
import { describe, expect, it, vi } from 'vitest';
import { getEventMemberAccess } from '@/lib/event-member';

vi.mock('@/lib/event-member', async (importOriginal) => ({
  ...await importOriginal<typeof EventMemberModule>(),
  getEventMemberAccess: vi.fn(async () => null),
}));
import {
  browseDirectory,
  cardMatchesDirectoryQuery,
  filterDirectoryCards,
  normalizeDirectoryQuery,
  sanitizeCardForClient,
} from '@/lib/directory';
import {
  defaultFieldVisibility,
  projectPublicDirectoryCard,
  type DirectoryProfileDb,
  type DirectoryProfileRecord,
  type DirectoryPublicCard,
  type RegistrationDirectorySource,
} from '@/lib/directory-profile';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
} from '@/lib/event-features';

function card(partial: Partial<DirectoryPublicCard> & { profileId: string }): DirectoryPublicCard {
  return {
    displayName: null,
    photoUrl: null,
    company: null,
    title: null,
    bio: null,
    interests: null,
    socials: null,
    contactAllowed: false,
    ...partial,
  };
}

const registration: RegistrationDirectorySource = {
  id: 'reg_1',
  eventId: 'evt_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  organization: 'Analytical Engines',
  jobTitle: 'Mathematician',
  avatarUrl: null,
};

function makeProfile(
  overrides: Partial<DirectoryProfileRecord> = {}
): DirectoryProfileRecord {
  return {
    id: 'dp_1',
    registrationId: 'reg_1',
    eventId: 'evt_1',
    visible: true,
    fieldVisibility: {
      ...defaultFieldVisibility(),
      name: true,
      company: true,
      interests: true,
    },
    contactPolicy: 'NOBODY',
    bio: null,
    interests: ['math', 'poetry'],
    photoUrl: null,
    xHandle: null,
    linkedinUrl: null,
    websiteUrl: null,
    githubUrl: null,
    ...overrides,
  };
}

describe('normalizeDirectoryQuery', () => {
  it('trims and caps length', () => {
    expect(normalizeDirectoryQuery('  hello  ')).toBe('hello');
    expect(normalizeDirectoryQuery(null)).toBe('');
    expect(normalizeDirectoryQuery(12)).toBe('');
    expect(normalizeDirectoryQuery('x'.repeat(200)).length).toBe(120);
  });
});

describe('cardMatchesDirectoryQuery — visibility-safe search', () => {
  it('matches projected name, company, title, and interests', () => {
    const c = card({
      profileId: 'r1',
      displayName: 'Ada Lovelace',
      company: 'Analytical Engines',
      title: 'Mathematician',
      interests: ['math', 'poetry'],
    });
    expect(cardMatchesDirectoryQuery(c, 'lovelace')).toBe(true);
    expect(cardMatchesDirectoryQuery(c, 'engines')).toBe(true);
    expect(cardMatchesDirectoryQuery(c, 'math')).toBe(true);
    expect(cardMatchesDirectoryQuery(c, 'mathematician')).toBe(true);
    expect(cardMatchesDirectoryQuery(c, 'missing')).toBe(false);
  });

  it('does not match when name/company/interests are hidden (null)', () => {
    // Owner has name "Ada" in registration but did not toggle name/company/interests.
    const hidden = card({
      profileId: 'r1',
      displayName: null,
      company: null,
      interests: null,
      bio: 'I am Ada and I work at Analytical Engines doing math',
    });
    expect(cardMatchesDirectoryQuery(hidden, 'ada')).toBe(false);
    expect(cardMatchesDirectoryQuery(hidden, 'engines')).toBe(false);
    expect(cardMatchesDirectoryQuery(hidden, 'math')).toBe(false);
    // Bio is not a search field for this issue (name/company/interests only).
    expect(cardMatchesDirectoryQuery(hidden, 'work at')).toBe(false);
  });

  it('empty query matches all', () => {
    const c = card({ profileId: 'r1', displayName: 'X' });
    expect(cardMatchesDirectoryQuery(c, '')).toBe(true);
    expect(cardMatchesDirectoryQuery(c, '   ')).toBe(true);
  });
});

describe('filterDirectoryCards', () => {
  it('sorts by display name and puts nameless last', () => {
    const cards = [
      card({ profileId: 'b', displayName: 'Zoe' }),
      card({ profileId: 'a', displayName: null }),
      card({ profileId: 'c', displayName: 'Ada' }),
    ];
    const sorted = filterDirectoryCards(cards, '');
    expect(sorted.map((c) => c.profileId)).toEqual(['c', 'b', 'a']);
  });

  it('filters with query without leaking hidden fields via projection', () => {
    const projected = projectPublicDirectoryCard(
      makeProfile({
        fieldVisibility: {
          ...defaultFieldVisibility(),
          name: false,
          company: false,
          interests: true,
        },
        interests: ['rust'],
      }),
      registration
    )!;
    // Hidden name "Ada" must not match.
    expect(filterDirectoryCards([projected], 'ada')).toHaveLength(0);
    // Visible interest still matches.
    expect(filterDirectoryCards([projected], 'rust')).toHaveLength(1);
    // Serialized card must not include email/phone.
    expect(JSON.stringify(projected)).not.toMatch(/email|phone|@/i);
  });
});

describe('sanitizeCardForClient', () => {
  it('only keeps public projection keys', () => {
    const dirty = {
      ...card({
        profileId: 'r1',
        displayName: 'Ada',
        contactAllowed: true,
      }),
      email: 'ada@example.com',
      phone: '+15551212',
    } as DirectoryPublicCard & { email: string; phone: string };

    const clean = sanitizeCardForClient(dirty);
    expect(clean).not.toHaveProperty('email');
    expect(clean).not.toHaveProperty('phone');
    expect(clean.displayName).toBe('Ada');
    expect(JSON.stringify(clean)).not.toMatch(/@|phone|email/i);
  });
});

describe('browseDirectory', () => {
  it('lists only visible projected cards and filters server-side', async () => {
    const findMany = vi.fn(async () => [
      {
        ...makeProfile({
          visible: true,
          registrationId: 'reg_1',
          fieldVisibility: {
            ...defaultFieldVisibility(),
            name: true,
            company: true,
          },
        }),
        registration: { ...registration, id: 'reg_1' },
      },
      {
        ...makeProfile({
          visible: false,
          registrationId: 'reg_hidden',
        }),
        registration: {
          ...registration,
          id: 'reg_hidden',
          firstName: 'Hidden',
          lastName: 'Person',
        },
      },
      {
        ...makeProfile({
          visible: true,
          registrationId: 'reg_2',
          fieldVisibility: {
            ...defaultFieldVisibility(),
            name: true,
            company: true,
          },
        }),
        registration: {
          ...registration,
          id: 'reg_2',
          firstName: 'Grace',
          lastName: 'Hopper',
          organization: 'US Navy',
        },
      },
    ]);

    const db: DirectoryProfileDb = {
      directoryProfile: {
        findUnique: vi.fn(),
        findMany,
        upsert: vi.fn(),
      },
      registration: { findFirst: vi.fn(async () => registration) },
    };

    const viewer = { subjectId: 'user_viewer' };
    const all = await browseDirectory('evt_1', db, { q: '', viewer });
    expect(all.totalVisible).toBe(2);
    expect(all.cards).toHaveLength(2);
    expect(all.cards.map((c) => c.displayName)).toEqual([
      'Ada Lovelace',
      'Grace Hopper',
    ]);

    const navy = await browseDirectory('evt_1', db, { q: 'navy', viewer });
    expect(navy.totalVisible).toBe(2);
    expect(navy.cards).toHaveLength(1);
    expect(navy.cards[0].displayName).toBe('Grace Hopper');
    expect(JSON.stringify(navy.cards)).not.toMatch(/email|phone/i);
    expect(findMany).toHaveBeenCalled();
  });

  it('returns no cards and totalVisible 0 without a viewer subject', async () => {
    const findMany = vi.fn(async () => [
      {
        ...makeProfile({ visible: true, registrationId: 'reg_1' }),
        registration: { ...registration, id: 'reg_1' },
      },
    ]);
    const db: DirectoryProfileDb = {
      directoryProfile: {
        findUnique: vi.fn(),
        findMany,
        upsert: vi.fn(),
      },
      registration: { findFirst: vi.fn() },
    };

    const emptyViewer = await browseDirectory('evt_1', db, {
      q: '',
      viewer: null,
    });
    expect(emptyViewer).toEqual({ cards: [], totalVisible: 0, query: '' });

    const blankSubject = await browseDirectory('evt_1', db, {
      q: 'navy',
      viewer: { subjectId: '' },
    });
    expect(blankSubject).toEqual({ cards: [], totalVisible: 0, query: 'navy' });
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('feature flag still gates browse', () => {
  it('attendee_directory defaults off', () => {
    expect(isFeatureEnabled({ features: {} }, ATTENDEE_DIRECTORY_FLAG)).toBe(
      false
    );
    expect(
      isFeatureEnabled(
        { features: { attendee_directory: true } },
        ATTENDEE_DIRECTORY_FLAG
      )
    ).toBe(true);
  });
});


describe('directory eligibility (#530)', () => {
  it.each(['missing', 'PENDING', 'CANCELLED', 'REFUNDED', 'other-event', 'transferred-away'])(
    'denies a %s viewer without loading cards', async (state) => {
      const findMany = vi.fn(async () => [{ ...makeProfile(), registration }]);
      const eligible = { ...registration, clerkUserId: 'viewer', status: 'CONFIRMED' };
      const row = state === 'missing' ? null : {
        ...eligible,
        ...(state === 'other-event' ? { eventId: 'elsewhere' } : {}),
        ...(state === 'transferred-away' ? { clerkUserId: 'new-holder' } : {}),
        ...(['PENDING', 'CANCELLED', 'REFUNDED'].includes(state) ? { status: state } : {}),
      };
      const db: DirectoryProfileDb = {
        directoryProfile: { findUnique: vi.fn(), upsert: vi.fn(), findMany },
        registration: { findFirst: vi.fn(async ({ where }) =>
          row && matchesRegistrationWhere(row, where) ? row : null) },
      };
      expect(await browseDirectory('evt_1', db, { viewer: { subjectId: 'viewer' } }))
        .toEqual({ cards: [], totalVisible: 0, query: '' });
      expect(findMany).not.toHaveBeenCalled();
    }
  );

  it('allows event management staff without a registration', async () => {
    vi.mocked(getEventMemberAccess).mockResolvedValueOnce({
      kind: 'member', clerkUserId: 'staff', eventMemberRole: 'ADMIN', memberId: 'member',
    });
    const db: DirectoryProfileDb = {
      directoryProfile: { findUnique: vi.fn(), upsert: vi.fn(), findMany: vi.fn(async () => [{ ...makeProfile(), registration }]) },
      registration: { findFirst: vi.fn(async () => null) },
    };
    expect((await browseDirectory('evt_1', db, { viewer: { subjectId: 'staff' } })).cards).toHaveLength(1);
    expect(getEventMemberAccess).toHaveBeenCalledWith('evt_1');
  });
});


it('shows MUTUAL_ONLY contact access only after a two-way exchange for the viewer (#530)', async () => {
  const db: DirectoryProfileDb = {
    registration: { findFirst: vi.fn(async () => ({ ...registration, id: 'viewer-registration' })) },
    directoryProfile: {
      findUnique: vi.fn(), upsert: vi.fn(),
      findMany: vi.fn(async ({ include }) => {
        const select = (include?.registration as { select?: Record<string, unknown> })?.select;
        const history = select?.messagesSent && select?.messagesReceived
          ? { messagesSent: [{ id: 'sent' }], messagesReceived: [{ id: 'received' }] } : {};
        return [{ ...makeProfile({ contactPolicy: 'MUTUAL_ONLY' }), registration: { ...registration, ...history } }];
      }),
    },
  };
  const result = await browseDirectory('evt_1', db, { viewer: { subjectId: 'viewer' } });
  expect(result.cards[0]?.contactAllowed).toBe(true);
});

describe('active attendee browse matrix (#530)', () => {
  it.each(Object.entries(attendeeStatusCases))('%s browse eligibility is %s', async (status, allowed) => {
    const row = { ...registration, clerkUserId: 'viewer', status };
    const db: DirectoryProfileDb = {
      registration: { findFirst: vi.fn(async ({ where }) => matchesRegistrationWhere(row, where) ? row : null) },
      directoryProfile: {
        findUnique: vi.fn(), upsert: vi.fn(),
        findMany: vi.fn(async () => [{ ...makeProfile(), registration }]),
      },
    };
    const result = await browseDirectory('evt_1', db, { viewer: { subjectId: 'viewer' } });
    expect(result.cards.map(card => card.profileId)).toEqual(allowed ? ['dp_1'] : []);
    expect(result.totalVisible).toBe(allowed ? 1 : 0);
  });
});
