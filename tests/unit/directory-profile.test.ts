/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from 'vitest';
import {
  canContactDirectoryProfile,
  defaultFieldVisibility,
  directoryListingWhere,
  evaluateContactPolicy,
  listPublicDirectoryCards,
  mergeFieldVisibility,
  parseFieldVisibility,
  projectPublicDirectoryCard,
  sanitizeDirectoryUpdate,
  toOwnerView,
  upsertDirectoryProfile,
  type DirectoryProfileDb,
  type DirectoryProfileRecord,
  type RegistrationDirectorySource,
} from '@/lib/directory-profile';
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
  mergeEventFeatures,
  parseEventFeatures,
} from '@/lib/event-features';

const registration: RegistrationDirectorySource = {
  id: 'reg_1',
  eventId: 'evt_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  organization: 'Analytical Engines',
  jobTitle: 'Mathematician',
  avatarUrl: 'https://cdn.example.com/ada-reg.png',
  xHandle: 'ada_reg',
  linkedinUrl: 'https://linkedin.com/in/ada',
};

function makeProfile(
  overrides: Partial<DirectoryProfileRecord> = {}
): DirectoryProfileRecord {
  return {
    id: 'dp_1',
    registrationId: 'reg_1',
    eventId: 'evt_1',
    visible: false,
    fieldVisibility: {},
    contactPolicy: 'NOBODY',
    bio: 'First programmer.',
    interests: ['math', 'poetry'],
    photoUrl: 'https://cdn.example.com/ada.png',
    xHandle: 'adalovelace',
    linkedinUrl: 'https://linkedin.com/in/ada',
    websiteUrl: 'https://ada.dev',
    githubUrl: 'https://github.com/ada',
    ...overrides,
  };
}

describe('default-off posture', () => {
  it('defaults every fieldVisibility key to false', () => {
    const defaults = defaultFieldVisibility();
    expect(defaults).toEqual({
      name: false,
      photo: false,
      company: false,
      title: false,
      bio: false,
      interests: false,
      socials: false,
    });
  });

  it('parseFieldVisibility treats missing/empty JSON as all hidden', () => {
    expect(parseFieldVisibility(null)).toEqual(defaultFieldVisibility());
    expect(parseFieldVisibility(undefined)).toEqual(defaultFieldVisibility());
    expect(parseFieldVisibility({})).toEqual(defaultFieldVisibility());
    expect(parseFieldVisibility('nope')).toEqual(defaultFieldVisibility());
  });

  it('owner view defaults visible=false and contactPolicy=NOBODY when no row', () => {
    const view = toOwnerView(null, registration);
    expect(view.visible).toBe(false);
    expect(view.contactPolicy).toBe('NOBODY');
    expect(view.fieldVisibility).toEqual(defaultFieldVisibility());
    expect(view.bio).toBeNull();
    expect(view.interests).toEqual([]);
  });

  it('projectPublicDirectoryCard returns null when not visible', () => {
    const card = projectPublicDirectoryCard(makeProfile({ visible: false }), registration);
    expect(card).toBeNull();
  });
});

describe('visibility matrix projection', () => {
  it('omits every field when visible but all toggles off', () => {
    const card = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: defaultFieldVisibility(),
      }),
      registration
    );
    expect(card).not.toBeNull();
    expect(card!.displayName).toBeNull();
    expect(card!.photoUrl).toBeNull();
    expect(card!.company).toBeNull();
    expect(card!.title).toBeNull();
    expect(card!.bio).toBeNull();
    expect(card!.interests).toBeNull();
    expect(card!.socials).toBeNull();
    // Never leak PII
    expect(JSON.stringify(card)).not.toMatch(/@|phone|email/i);
  });

  it('includes only fields toggled on', () => {
    const card = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: {
          name: true,
          photo: false,
          company: true,
          title: false,
          bio: true,
          interests: true,
          socials: false,
        },
      }),
      registration
    );
    expect(card!.displayName).toBe('Ada Lovelace');
    expect(card!.photoUrl).toBeNull();
    expect(card!.company).toBe('Analytical Engines');
    expect(card!.title).toBeNull();
    expect(card!.bio).toBe('First programmer.');
    expect(card!.interests).toEqual(['math', 'poetry']);
    expect(card!.socials).toBeNull();
  });

  it('photo uses profile photoUrl then registration avatar then oauth', () => {
    const withProfilePhoto = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: { ...defaultFieldVisibility(), photo: true },
        photoUrl: 'https://cdn.example.com/ada.png',
      }),
      registration
    );
    expect(withProfilePhoto!.photoUrl).toBe('https://cdn.example.com/ada.png');

    const withRegAvatar = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: { ...defaultFieldVisibility(), photo: true },
        photoUrl: null,
      }),
      registration
    );
    expect(withRegAvatar!.photoUrl).toBe('https://cdn.example.com/ada-reg.png');

    const withOauth = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: { ...defaultFieldVisibility(), photo: true },
        photoUrl: null,
      }),
      { ...registration, avatarUrl: null },
      { oauthAvatarUrl: 'https://img.clerk.com/ada' }
    );
    expect(withOauth!.photoUrl).toBe('https://img.clerk.com/ada');
  });

  it('socials projection never includes email or phone', () => {
    const card = projectPublicDirectoryCard(
      makeProfile({
        visible: true,
        fieldVisibility: { ...defaultFieldVisibility(), socials: true },
      }),
      registration
    );
    expect(card!.socials).toEqual({
      xHandle: 'adalovelace',
      linkedinUrl: 'https://linkedin.com/in/ada',
      websiteUrl: 'https://ada.dev',
      githubUrl: 'https://github.com/ada',
    });
    expect(card).not.toHaveProperty('email');
    expect(card).not.toHaveProperty('phone');
  });

  it('mergeFieldVisibility patches only provided keys', () => {
    const merged = mergeFieldVisibility(
      { name: true, bio: true },
      { photo: true, name: false }
    );
    expect(merged.name).toBe(false);
    expect(merged.photo).toBe(true);
    expect(merged.bio).toBe(true);
    expect(merged.company).toBe(false);
  });
});

describe('contact policy', () => {
  it('denies when profile missing, not visible, or NOBODY', () => {
    expect(canContactDirectoryProfile(null)).toBe(false);
    expect(
      canContactDirectoryProfile({ visible: false, contactPolicy: 'EVERYONE' })
    ).toBe(false);
    expect(
      canContactDirectoryProfile({ visible: true, contactPolicy: 'NOBODY' })
    ).toBe(false);
    expect(
      evaluateContactPolicy({ visible: true, contactPolicy: 'NOBODY' }).allowed
    ).toBe(false);
  });

  it('allows EVERYONE when listed', () => {
    expect(
      canContactDirectoryProfile({
        visible: true,
        contactPolicy: 'EVERYONE',
      })
    ).toBe(true);
  });

  it('MUTUAL_ONLY requires areMutual', () => {
    expect(
      canContactDirectoryProfile(
        { visible: true, contactPolicy: 'MUTUAL_ONLY' },
        { areMutual: false }
      )
    ).toBe(false);
    expect(
      canContactDirectoryProfile(
        { visible: true, contactPolicy: 'MUTUAL_ONLY' },
        { areMutual: true }
      )
    ).toBe(true);
  });

  it('unknown policy string fails closed to deny', () => {
    expect(
      canContactDirectoryProfile({
        visible: true,
        contactPolicy: 'SOMETHING_ELSE',
      })
    ).toBe(false);
  });
});

describe('directoryListingWhere', () => {
  it('requires eventId and visible true', () => {
    expect(directoryListingWhere('evt_1')).toEqual({
      eventId: 'evt_1',
      visible: true,
      registration: { eventId: 'evt_1', status: 'CONFIRMED' },
    });
  });
});

describe('sanitizeDirectoryUpdate', () => {
  it('rejects invalid contact policy', () => {
    const result = sanitizeDirectoryUpdate({
      // @ts-expect-error intentional invalid
      contactPolicy: 'OPEN',
    });
    expect(result.error).toMatch(/contact policy/i);
  });

  it('normalizes interests and strips blanks', () => {
    const result = sanitizeDirectoryUpdate({
      interests: ['  AI  ', 'ai', '', 'Open Source', 'Open Source'],
    });
    expect(result.error).toBeUndefined();
    expect(result.data.interests).toEqual(['AI', 'Open Source']);
  });

  it('strips @ from xHandle', () => {
    const result = sanitizeDirectoryUpdate({ xHandle: '@ada' });
    expect(result.data.xHandle).toBe('ada');
  });
});

describe('listPublicDirectoryCards', () => {
  it('never returns non-visible profiles even if db returns them', async () => {
    const db: DirectoryProfileDb = {
      directoryProfile: {
        findUnique: vi.fn(),
        findMany: vi.fn(async () => [
          {
            ...makeProfile({ visible: false }),
            registration,
          },
          {
            ...makeProfile({
              visible: true,
              registrationId: 'reg_2',
              fieldVisibility: {
                ...defaultFieldVisibility(),
                name: true,
              },
            }),
            registration: {
              ...registration,
              id: 'reg_2',
              firstName: 'Grace',
              lastName: 'Hopper',
            },
          },
        ]),
        upsert: vi.fn(),
      },
      registration: { findFirst: vi.fn() },
    };

    const cards = await listPublicDirectoryCards('evt_1', db);
    expect(cards).toHaveLength(1);
    expect(cards[0].displayName).toBe('Grace Hopper');
    expect(cards[0]).not.toHaveProperty('email');
  });
});

describe('upsertDirectoryProfile defaults', () => {
  it('creates with visible=false and NOBODY when partial save', async () => {
    const upsert = vi.fn(async ({ create }) => create as DirectoryProfileRecord);
    const db: DirectoryProfileDb = {
      directoryProfile: {
        findUnique: vi.fn(async () => null),
        findMany: vi.fn(),
        upsert,
      },
      registration: { findFirst: vi.fn() },
    };

    const result = await upsertDirectoryProfile(
      registration,
      { bio: 'Hello' },
      db
    );
    expect(result.ok).toBe(true);
    expect(upsert).toHaveBeenCalled();
    const create = upsert.mock.calls[0][0].create;
    expect(create.visible).toBe(false);
    expect(create.contactPolicy).toBe('NOBODY');
    expect(create.fieldVisibility).toEqual(defaultFieldVisibility());
    expect(create.bio).toBe('Hello');
  });
});

describe('feature flag attendee_directory', () => {
  it('defaults off when features missing', () => {
    expect(isFeatureEnabled(null, ATTENDEE_DIRECTORY_FLAG)).toBe(false);
    expect(isFeatureEnabled({}, ATTENDEE_DIRECTORY_FLAG)).toBe(false);
    expect(
      isFeatureEnabled({ features: null }, ATTENDEE_DIRECTORY_FLAG)
    ).toBe(false);
    expect(
      isFeatureEnabled({ features: {} }, ATTENDEE_DIRECTORY_FLAG)
    ).toBe(false);
  });

  it('is on only when explicitly true', () => {
    expect(
      isFeatureEnabled(
        { features: { attendee_directory: true } },
        ATTENDEE_DIRECTORY_FLAG
      )
    ).toBe(true);
    expect(
      isFeatureEnabled(
        { features: { attendee_directory: false } },
        ATTENDEE_DIRECTORY_FLAG
      )
    ).toBe(false);
    expect(
      isFeatureEnabled(
        { features: { attendee_directory: 'yes' } },
        ATTENDEE_DIRECTORY_FLAG
      )
    ).toBe(false);
  });

  it('parse/merge helpers ignore non-boolean values', () => {
    expect(parseEventFeatures({ a: true, b: 1, c: 'x' })).toEqual({ a: true });
    expect(
      mergeEventFeatures({ attendee_directory: false }, { attendee_directory: true })
    ).toEqual({ attendee_directory: true });
  });
});


describe('registration-filtered directory listings (#530)', () => {
  it('excludes cancelled, refunded, and pending rows before pagination', async () => {
    const db: DirectoryProfileDb = {
      registration: { findFirst: vi.fn() },
      directoryProfile: {
        findUnique: vi.fn(), upsert: vi.fn(),
        findMany: vi.fn(async ({ where }) => ['CONFIRMED', 'CANCELLED', 'REFUNDED', 'PENDING'].filter(status => {
          const filter = where.registration as { status?: string } | undefined;
          return !filter?.status || filter.status === status;
        }).map(status => ({ ...makeProfile({ id: status, visible: true }), registration }))),
      },
    };
    expect((await listPublicDirectoryCards('evt_1', db)).map(card => card.profileId)).toEqual(['CONFIRMED']);
  });
});
