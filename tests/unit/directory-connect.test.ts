/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from 'vitest';
import {
  areMutualConnections,
  buildDirectoryConnectPath,
  buildDirectoryConnectUrl,
  createDirectoryConnection,
  getOrCreateDisplayableConnectToken,
  isDirectoryConnectTokenShape,
  issueDirectoryConnectToken,
  resolveDirectoryConnectToken,
  type DirectoryConnectDb,
  type DirectoryConnectTokenRecord,
  type DirectoryConnectionRecord,
} from '@/lib/directory-connect';
import type { DirectoryProfileRecord } from '@/lib/directory-profile';
import { encodeQrMatrix, qrCodeSvg } from '@/lib/qr-svg';
import { evaluateContactPolicy } from '@/lib/attendee-messages';

function makeToken(
  overrides: Partial<DirectoryConnectTokenRecord> = {}
): DirectoryConnectTokenRecord {
  return {
    id: 'tok_1',
    eventId: 'evt_1',
    registrationId: 'reg_owner',
    token: issueDirectoryConnectToken(),
    active: true,
    revokedAt: null,
    createdAt: new Date('2026-07-01T00:00:00Z'),
    ...overrides,
  };
}

function makeProfile(
  overrides: Partial<DirectoryProfileRecord> = {}
): DirectoryProfileRecord {
  return {
    id: 'dp_1',
    registrationId: 'reg_owner',
    eventId: 'evt_1',
    visible: true,
    fieldVisibility: {
      name: true,
      photo: false,
      company: true,
      title: false,
      bio: true,
      interests: false,
      socials: false,
    },
    contactPolicy: 'EVERYONE',
    bio: 'Builder.',
    interests: ['ai'],
    photoUrl: null,
    xHandle: null,
    linkedinUrl: null,
    websiteUrl: null,
    githubUrl: null,
    ...overrides,
  };
}

describe('token shape and paths', () => {
  it('issues opaque base64url tokens without PII', () => {
    const token = issueDirectoryConnectToken();
    expect(isDirectoryConnectTokenShape(token)).toBe(true);
    expect(token).not.toMatch(/@/);
    expect(token).not.toMatch(/email/i);
  });

  it('builds event-scoped connect path', () => {
    expect(buildDirectoryConnectPath('example-conf-2026', 'abc')).toBe(
      '/events/example-conf-2026/connect/abc'
    );
    expect(
      buildDirectoryConnectUrl('example-conf-2026', 'tok_x', 'https://example.com')
    ).toBe('https://example.com/events/example-conf-2026/connect/tok_x');
  });
});

describe('getOrCreateDisplayableConnectToken', () => {
  it('reuses active token so QR stays stable', async () => {
    const existing = makeToken({ token: 'a'.repeat(43).replace(/a/g, 'A') });
    // Force valid shape
    const valid = makeToken();
    const create = vi.fn();
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () => valid),
        create,
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: { findUnique: vi.fn(async () => null) },
      registration: { findFirst: vi.fn(async () => null) },
    };

    const first = await getOrCreateDisplayableConnectToken(db, {
      eventId: 'evt_1',
      eventSlug: 'demo',
      registrationId: 'reg_owner',
    });
    expect(first.token).toBe(valid.token);
    expect(create).not.toHaveBeenCalled();
    void existing;
  });

  it('regenerate deactivates prior and issues new', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const create = vi.fn(async ({ data }) =>
      makeToken({ token: data.token as string })
    );
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () => makeToken()),
        create,
        updateMany,
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: { findUnique: vi.fn(async () => null) },
      registration: { findFirst: vi.fn(async () => null) },
    };

    const issued = await getOrCreateDisplayableConnectToken(db, {
      eventId: 'evt_1',
      eventSlug: 'demo',
      registrationId: 'reg_owner',
      regenerate: true,
    });
    expect(updateMany).toHaveBeenCalled();
    expect(create).toHaveBeenCalled();
    expect(isDirectoryConnectTokenShape(issued.token)).toBe(true);
    expect(issued.connectPath).toContain('/events/demo/connect/');
  });
});

describe('resolveDirectoryConnectToken', () => {
  it('rejects invalid shape and wrong/inactive tokens', async () => {
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: { findUnique: vi.fn(async () => null) },
      registration: { findFirst: vi.fn(async () => null) },
    };

    const bad = await resolveDirectoryConnectToken(db, {
      eventId: 'evt_1',
      rawToken: 'not-a-token',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('invalid_token');

    const missing = await resolveDirectoryConnectToken(db, {
      eventId: 'evt_1',
      rawToken: issueDirectoryConnectToken(),
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('not_found');
  });

  it('projects visibility-safe card and never leaks email/phone', async () => {
    const token = issueDirectoryConnectToken();
    const tokenRow = makeToken({ token, registrationId: 'reg_owner' });
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () => tokenRow),
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: {
        findUnique: vi.fn(async () => makeProfile()),
      },
      registration: {
        findFirst: vi.fn(async () => ({
          id: 'reg_owner',
          eventId: 'evt_1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          organization: 'Analytical',
          jobTitle: 'Mathematician',
          avatarUrl: null,
          xHandle: null,
          linkedinUrl: null,
          email: 'ada@secret.example',
          phone: '+15551212',
        })),
      },
    };

    const result = await resolveDirectoryConnectToken(db, {
      eventId: 'evt_1',
      rawToken: token,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.card?.displayName).toBe('Ada Lovelace');
    expect(result.card?.company).toBe('Analytical');
    expect(result.card?.bio).toBe('Builder.');
    expect(result.card?.title).toBeNull(); // title visibility off
    const json = JSON.stringify(result);
    expect(json).not.toContain('ada@secret.example');
    expect(json).not.toContain('+15551212');
  });

  it('returns null card when profile not visible', async () => {
    const token = issueDirectoryConnectToken();
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () =>
          makeToken({ token, registrationId: 'reg_owner' })
        ),
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: {
        findUnique: vi.fn(async () => makeProfile({ visible: false })),
      },
      registration: {
        findFirst: vi.fn(async () => ({
          id: 'reg_owner',
          eventId: 'evt_1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          organization: null,
          jobTitle: null,
          avatarUrl: null,
        })),
      },
    };

    const result = await resolveDirectoryConnectToken(db, {
      eventId: 'evt_1',
      rawToken: token,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.card).toBeNull();
      expect(result.profileVisible).toBe(false);
    }
  });

  it('does not resolve token for a different eventId (cross-event unusable)', async () => {
    const token = issueDirectoryConnectToken();
    // findFirst is always called with eventId in the where clause — simulate miss
    const findFirst = vi.fn(async () => null);
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst,
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: { findUnique: vi.fn(async () => null) },
      registration: { findFirst: vi.fn(async () => null) },
    };

    await resolveDirectoryConnectToken(db, {
      eventId: 'evt_other',
      rawToken: token,
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'evt_other',
          token,
          active: true,
        }),
      })
    );
  });

  it('skips card projection when projectCard is false', async () => {
    const token = issueDirectoryConnectToken();
    const findUnique = vi.fn(async () => makeProfile());
    const findRegistration = vi.fn(async () => ({
      id: 'reg_owner',
      eventId: 'evt_1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      organization: 'Analytical',
      jobTitle: 'Mathematician',
      avatarUrl: null,
    }));
    const db: DirectoryConnectDb = {
      directoryConnectToken: {
        findFirst: vi.fn(async () =>
          makeToken({ token, registrationId: 'reg_owner' })
        ),
        create: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      directoryConnection: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(),
      },
      directoryProfile: { findUnique },
      registration: { findFirst: findRegistration },
    };

    const result = await resolveDirectoryConnectToken(db, {
      eventId: 'evt_1',
      rawToken: token,
      projectCard: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.card).toBeNull();
    expect(result.profileVisible).toBe(false);
    expect(result.ownerRegistrationId).toBe('reg_owner');
    expect(findUnique).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('Ada Lovelace');
    expect(JSON.stringify(result)).not.toContain('Analytical');
    expect(JSON.stringify(result)).not.toContain('Builder.');
  });
});

describe('DirectoryConnection mutual', () => {
  it('areMutual requires both directions', async () => {
    const edges = new Map<string, DirectoryConnectionRecord>();
    const key = (from: string, to: string) => `${from}->${to}`;
    const db: Pick<DirectoryConnectDb, 'directoryConnection'> = {
      directoryConnection: {
        findUnique: vi.fn(async ({ where }) => {
          const w = where.eventId_fromRegistrationId_toRegistrationId;
          return edges.get(key(w.fromRegistrationId, w.toRegistrationId)) ?? null;
        }),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }) => {
          const row: DirectoryConnectionRecord = {
            id: `c_${edges.size}`,
            eventId: data.eventId,
            fromRegistrationId: data.fromRegistrationId,
            toRegistrationId: data.toRegistrationId,
            source: data.source ?? 'qr',
            createdAt: new Date(),
          };
          edges.set(
            key(data.fromRegistrationId, data.toRegistrationId),
            row
          );
          return row;
        }),
      },
    };

    expect(
      await areMutualConnections(db, {
        eventId: 'evt_1',
        aRegistrationId: 'a',
        bRegistrationId: 'b',
      })
    ).toBe(false);

    await createDirectoryConnection(db as DirectoryConnectDb, {
      eventId: 'evt_1',
      fromRegistrationId: 'a',
      toRegistrationId: 'b',
    });
    expect(
      await areMutualConnections(db, {
        eventId: 'evt_1',
        aRegistrationId: 'a',
        bRegistrationId: 'b',
      })
    ).toBe(false);

    const second = await createDirectoryConnection(db as DirectoryConnectDb, {
      eventId: 'evt_1',
      fromRegistrationId: 'b',
      toRegistrationId: 'a',
    });
    expect(second.ok && second.mutual).toBe(true);
  });

  it('MUTUAL_ONLY messaging allows mutual directory connection', () => {
    expect(
      evaluateContactPolicy({
        policy: 'MUTUAL_ONLY',
        hasPriorExchange: false,
        areMutual: false,
      }).allowed
    ).toBe(false);
    expect(
      evaluateContactPolicy({
        policy: 'MUTUAL_ONLY',
        hasPriorExchange: false,
        areMutual: true,
      }).allowed
    ).toBe(true);
  });
});

describe('qr-svg', () => {
  it('encodes a matrix with finder patterns and renders SVG', () => {
    const url =
      'https://conference-os-vercel.vercel.app/events/demo/connect/' +
      'A'.repeat(43);
    const matrix = encodeQrMatrix(url);
    expect(matrix.length).toBeGreaterThan(20);
    // Top-left finder dark corner
    expect(matrix[0]![0]).toBe(true);
    const svg = qrCodeSvg(url, { size: 160 });
    expect(svg).toContain('<svg');
    expect(svg).toContain('rect');
  });
});
