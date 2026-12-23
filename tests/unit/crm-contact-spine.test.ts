/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type ContactRow = {
  id: string;
  organizationId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  companyName: string | null;
  jobTitle: string | null;
  source: string | null;
  isProspect: boolean;
  tags: string[];
  roleHints: string[];
};

type LinkRow = {
  id: string;
  contactId: string;
  eventId: string | null;
  subjectKind: string;
  subjectId: string;
};

type CollisionRow = {
  id: string;
  organizationId: string;
  contactId: string;
  source: string;
  sourceLabel: string | null;
  sourceFingerprint: string;
  incomingEmail: string;
  incomingFirstName: string | null;
  incomingLastName: string | null;
  incomingCompanyName: string | null;
  incomingJobTitle: string | null;
  incomingPhone: string | null;
  incomingTags: string[];
  incomingRoleHints: string[];
  incomingSubjectKind: string;
  incomingSubjectId: string;
  incomingEventId: string | null;
  existingFirstName: string | null;
  existingLastName: string | null;
  status: string;
};

const store = vi.hoisted(() => ({
  contacts: [] as ContactRow[],
  links: [] as LinkRow[],
  collisions: [] as CollisionRow[],
  orgId: 'org-1',
  nextId: 1,
}));

function resetStore() {
  store.contacts = [];
  store.links = [];
  store.collisions = [];
  store.nextId = 1;
}

function id(prefix: string) {
  store.nextId += 1;
  return `${prefix}-${store.nextId}`;
}

vi.mock('@/lib/crm/enrichment', () => ({
  enrichCrmContactSafe: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => {
  const prismaMock = {
      $queryRaw: vi.fn(async ({ values }: { values: unknown[] }) => {
        const row = store.collisions.find(c => c.id === values[0] && c.organizationId === values[1]);
        return row ? [{ row }] : [];
      }),
      organization: {
        findFirst: vi.fn(async () => ({ id: store.orgId })),
      },
      crmContact: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: { organizationId_email?: { organizationId: string; email: string } };
          }) => {
            const key = where.organizationId_email;
            if (!key) return null;
            return (
              store.contacts.find(
                (c) =>
                  c.organizationId === key.organizationId && c.email === key.email,
              ) ?? null
            );
          },
        ),
        upsert: vi.fn(
          async ({
            where,
            create,
            update,
          }: {
            where: { organizationId_email: { organizationId: string; email: string } };
            create: Omit<ContactRow, 'id'> & { id?: string };
            update: {
              firstName?: string;
              lastName?: string;
              phone?: string;
              companyName?: string;
              jobTitle?: string;
              isProspect?: boolean;
              tags?: { push: string[] };
              roleHints?: { push: string[] };
            };
          }) => {
            const key = where.organizationId_email;
            const existing = store.contacts.find(
              (c) =>
                c.organizationId === key.organizationId && c.email === key.email,
            );
            if (!existing) {
              const created: ContactRow = {
                id: create.id ?? id('c'),
                organizationId: create.organizationId,
                email: create.email,
                firstName: create.firstName ?? null,
                lastName: create.lastName ?? null,
                phone: create.phone ?? null,
                companyName: create.companyName ?? null,
                jobTitle: create.jobTitle ?? null,
                source: create.source ?? null,
                isProspect: create.isProspect ?? false,
                tags: [...(create.tags ?? [])],
                roleHints: [...(create.roleHints ?? [])],
              };
              store.contacts.push(created);
              return created;
            }
            if (update.firstName) existing.firstName = update.firstName;
            if (update.lastName) existing.lastName = update.lastName;
            if (update.phone) existing.phone = update.phone;
            if (update.companyName) existing.companyName = update.companyName;
            if (update.jobTitle) existing.jobTitle = update.jobTitle;
            if (update.isProspect !== undefined) existing.isProspect = update.isProspect;
            if (update.tags?.push) existing.tags.push(...update.tags.push);
            if (update.roleHints?.push) existing.roleHints.push(...update.roleHints.push);
            return existing;
          },
        ),
      },
      crmContactLink: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: {
              contactId_subjectKind_subjectId: {
                contactId: string;
                subjectKind: string;
                subjectId: string;
              };
            };
          }) => {
            const key = where.contactId_subjectKind_subjectId;
            return (
              store.links.find(
                (l) =>
                  l.contactId === key.contactId &&
                  l.subjectKind === key.subjectKind &&
                  l.subjectId === key.subjectId,
              ) ?? null
            );
          },
        ),
        findFirst: vi.fn(
          async ({
            where,
          }: {
            where: {
              contactId: string;
              subjectKind: string;
              subjectId: string;
              eventId?: string;
            };
          }) =>
            store.links.find(
              (l) =>
                l.contactId === where.contactId &&
                l.subjectKind === where.subjectKind &&
                l.subjectId === where.subjectId &&
                (where.eventId ? l.eventId === where.eventId : true),
            ) ?? null,
        ),
        upsert: vi.fn(
          async ({
            where,
            create,
          }: {
            where: {
              contactId_subjectKind_subjectId: {
                contactId: string;
                subjectKind: string;
                subjectId: string;
              };
            };
            create: Omit<LinkRow, 'id'>;
          }) => {
            const key = where.contactId_subjectKind_subjectId;
            const existing = store.links.find(
              (l) =>
                l.contactId === key.contactId &&
                l.subjectKind === key.subjectKind &&
                l.subjectId === key.subjectId,
            );
            if (existing) return existing;
            const created: LinkRow = { id: id('l'), ...create };
            store.links.push(created);
            return created;
          },
        ),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: { subjectId: string };
          }) => {
            const row = store.links.find((l) => l.id === where.id);
            if (row) row.subjectId = data.subjectId;
            return row;
          },
        ),
      },
      crmContactCollision: {
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: {
              id?: string;
              organizationId?: string;
              organizationId_sourceFingerprint?: {
                organizationId: string;
                sourceFingerprint: string;
              };
            };
          }) => {
            if (where.id) return store.collisions.find((c) => c.id === where.id && (!where.organizationId || c.organizationId === where.organizationId)) ?? null;
            const key = where.organizationId_sourceFingerprint;
            if (!key) return null;
            return (
              store.collisions.find(
                (c) =>
                  c.organizationId === key.organizationId &&
                  c.sourceFingerprint === key.sourceFingerprint,
              ) ?? null
            );
          },
        ),
        upsert: vi.fn(
          async ({
            where,
            create,
          }: {
            where: {
              organizationId_sourceFingerprint: {
                organizationId: string;
                sourceFingerprint: string;
              };
            };
            create: Omit<CollisionRow, 'id' | 'status'> & { status?: string };
          }) => {
            const key = where.organizationId_sourceFingerprint;
            const existing = store.collisions.find(
              (c) =>
                c.organizationId === key.organizationId &&
                c.sourceFingerprint === key.sourceFingerprint,
            );
            if (existing) return existing;
            const created: CollisionRow = {
              ...create,
              incomingTags: create.incomingTags ?? [],
              incomingRoleHints: create.incomingRoleHints ?? [],
              id: id('col'),
              status: create.status ?? 'open',
            };
            store.collisions.push(created);
            return created;
          },
        ),
        update: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string };
            data: Partial<CollisionRow>;
          }) => {
            const row = store.collisions.find((c) => c.id === where.id);
            if (row) Object.assign(row, data);
            return row;
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Partial<CollisionRow>;
          }) => {
            // Faithful-enough matcher for the optimistic-concurrency WHERE
            // clause in resolvableClaimWhere: every key is either a plain
            // scalar equality, an `{ in: [...] }` set membership (status),
            // or an `{ equals: [...] }` array-equality (incomingTags /
            // incomingRoleHints) — exactly what real Prisma/Postgres would
            // evaluate atomically against the row's LIVE state.
            const row = store.collisions.find((c) => {
              for (const [key, condition] of Object.entries(where)) {
                const actual = (c as unknown as Record<string, unknown>)[key];
                if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
                  if ('in' in condition) {
                    if (!(condition as { in: unknown[] }).in.includes(actual)) return false;
                    continue;
                  }
                  if ('equals' in condition) {
                    const expected = (condition as { equals: unknown }).equals;
                    if (JSON.stringify(actual) !== JSON.stringify(expected)) return false;
                    continue;
                  }
                  return false;
                }
                if (actual !== condition) return false;
              }
              return true;
            });
            if (!row) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
          },
        ),
      },
  };
  // #1598 review round 3: acceptCrmContactCollision runs claim + contact
  // upsert + link creation inside prisma.$transaction. This in-memory mock
  // has no real transactional isolation to simulate, so it just invokes the
  // callback with the SAME mock client — every operation still lands on
  // `store`, which is exactly what the round-3 regression tests below check.
  (prismaMock as unknown as { $transaction: unknown }).$transaction = vi.fn(
    async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
  );
  return { prisma: prismaMock };
});

import {
  acceptCrmContactCollision,
  ensureCrmContact,
  ensureCrmContactLink,
  linkGroupOrderRegistrationsToCrmSafe,
  linkSubjectToContactByEmail,
  partnerSelfLinkSubjectId,
  recordCrmContactCollision,
  rejectCrmContactCollision,
  skipCrmContactCollision,
} from '@/lib/crm/contact-spine';
import { crmCollisionSnapshotFingerprint } from '@/lib/crm/collision-snapshot';

describe('ensureCrmContact concurrency (#1313 Step A)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('creates exactly one row for concurrent same-email upserts', async () => {
    const [a, b] = await Promise.all([
      ensureCrmContact({
        organizationId: 'org-1',
        email: 'shared@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        tags: ['vip'],
      }),
      ensureCrmContact({
        organizationId: 'org-1',
        email: 'Shared@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        tags: ['speaker'],
      }),
    ]);

    expect(a.status).not.toBe('invalid_email');
    expect(b.status).not.toBe('invalid_email');
    expect(store.contacts).toHaveLength(1);
    expect(store.contacts[0].email).toBe('shared@example.com');
  });

  it('merges tags on concurrent enrichers of an existing contact', async () => {
    await ensureCrmContact({
      organizationId: 'org-1',
      email: 'shared@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    await Promise.all([
      ensureCrmContact({
        organizationId: 'org-1',
        email: 'shared@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        tags: ['vip'],
      }),
      ensureCrmContact({
        organizationId: 'org-1',
        email: 'shared@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        tags: ['speaker'],
      }),
    ]);
    expect(store.contacts).toHaveLength(1);
    expect(new Set(store.contacts[0].tags)).toEqual(new Set(['vip', 'speaker']));
  });

  it('flags a name collision without creating a second contact', async () => {
    await ensureCrmContact({
      organizationId: 'org-1',
      email: 'shared@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    const second = await ensureCrmContact({
      organizationId: 'org-1',
      email: 'shared@example.com',
      firstName: 'Charles',
      lastName: 'Babbage',
    });
    expect(second.status).toBe('collision');
    expect(store.contacts).toHaveLength(1);
  });
});

describe('collision persistence + accept (#1313 Step C/4.7)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('upserts one collision row per sourceFingerprint across re-runs', async () => {
    await ensureCrmContact({
      organizationId: 'org-1',
      email: 'shared@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    const first = await linkSubjectToContactByEmail({
      email: 'shared@example.com',
      eventId: 'evt-1',
      subjectKind: 'REGISTRATION',
      subjectId: 'reg-1',
      firstName: 'Charles',
      lastName: 'Babbage',
      collisionSource: 'registration_api',
    });
    const second = await linkSubjectToContactByEmail({
      email: 'shared@example.com',
      eventId: 'evt-1',
      subjectKind: 'REGISTRATION',
      subjectId: 'reg-1',
      firstName: 'Charles',
      lastName: 'Babbage',
      collisionSource: 'registration_api',
    });
    expect(first.status).toBe('collision_linked');
    expect(second.status).toBe('collision_linked');
    expect(store.collisions).toHaveLength(1);
    expect(store.collisions[0].sourceFingerprint).toBe(
      'registration_api:REGISTRATION:reg-1',
    );
    expect(store.links).toHaveLength(1);
  });

  it('accept replays the stored payload into a PARTNER link', async () => {
    const contact = await ensureCrmContact({
      organizationId: 'org-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    if (contact.status === 'invalid_email') throw new Error('setup');
    await recordCrmContactCollision({
      organizationId: 'org-1',
      contactId: contact.contactId,
      source: 'csv_import',
      sourceFingerprint: 'csv_import:PARTNER:charles@example.com:evt-1',
      incomingEmail: 'ada@example.com',
      incomingFirstName: 'Ada',
      incomingLastName: 'Lovelace',
      incomingTags: ['vip'],
      incomingRoleHints: ['sponsor'],
      incomingSubjectKind: 'PARTNER',
      incomingSubjectId: 'ada@example.com:evt-1',
      incomingEventId: 'evt-1',
      existingFirstName: 'Ada',
      existingLastName: 'Lovelace',
    });
    const accepted = await acceptCrmContactCollision({
      organizationId: 'org-1',
      collisionId: store.collisions[0].id,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: crmCollisionSnapshotFingerprint(store.collisions[0]),
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    expect(accepted.linkStatus).toBe('created');
    expect(store.links).toHaveLength(1);
    expect(store.links[0].subjectId).toBe(
      partnerSelfLinkSubjectId(contact.contactId, 'evt-1'),
    );
    expect(store.collisions[0].status).toBe('accepted');
  });
});

describe('group-order suppression (#1313 Step E)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('links five mixed-name seats on one email with zero collision rows', async () => {
    const registrationIds = ['r1', 'r2', 'r3', 'r4', 'r5'];
    await linkGroupOrderRegistrationsToCrmSafe({
      eventId: 'evt-1',
      purchaserEmail: 'buyer@example.com',
      purchaserFirstName: 'Pat',
      purchaserLastName: 'Purchaser',
      registrationIds,
    });
    expect(store.contacts).toHaveLength(1);
    expect(store.links).toHaveLength(5);
    expect(store.collisions).toHaveLength(0);
    expect(new Set(store.links.map((l) => l.contactId)).size).toBe(1);
  });
});

describe('collision "skip for now" — third explicit choice (#1598)', () => {
  beforeEach(() => {
    resetStore();
  });

  async function seedOpenCollision() {
    const contact = await ensureCrmContact({
      organizationId: 'org-1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    if (contact.status === 'invalid_email') throw new Error('setup');
    await recordCrmContactCollision({
      organizationId: 'org-1',
      contactId: contact.contactId,
      source: 'csv_import',
      sourceFingerprint: 'csv_import:PARTNER:charles@example.com:evt-1',
      incomingEmail: 'ada@example.com',
      incomingFirstName: 'Charles',
      incomingLastName: 'Babbage',
      incomingSubjectKind: 'PARTNER',
      incomingSubjectId: 'charles@example.com:evt-1',
      incomingEventId: 'evt-1',
      existingFirstName: 'Ada',
      existingLastName: 'Lovelace',
    });
    const fingerprint = crmCollisionSnapshotFingerprint(store.collisions[0]);
    return { contactId: contact.contactId, collisionId: store.collisions[0].id, fingerprint };
  }

  async function invalidServiceTokens(decide: typeof rejectCrmContactCollision) {
    const { collisionId } = await seedOpenCollision();
    const { prisma } = await import('@/lib/db');
    const { enrichCrmContactSafe } = await import('@/lib/crm/enrichment');
    const before = structuredClone({ contacts: store.contacts, links: store.links, collisions: store.collisions });
    vi.clearAllMocks();
    const invalid: [unknown, string][] = [
      [undefined, 'Missing snapshot fingerprint — refresh and try again.'],
      [null, 'Missing snapshot fingerprint — refresh and try again.'],
      [123, 'Invalid snapshot fingerprint — refresh and try again.'],
      [{}, 'Invalid snapshot fingerprint — refresh and try again.'],
      [[], 'Invalid snapshot fingerprint — refresh and try again.'],
      ['', 'Missing snapshot fingerprint — refresh and try again.'],
      [' ', 'Missing snapshot fingerprint — refresh and try again.'],
      ['malformed', 'Invalid snapshot fingerprint — refresh and try again.'],
      ['a'.repeat(64), 'This review token is old — reload the collision queue and try again.'],
      [`v1:${'a'.repeat(64)}`, 'This review token is old — reload the collision queue and try again.'],
      [`v02:${'a'.repeat(64)}`, 'Invalid snapshot fingerprint — refresh and try again.'],
      [`v3:${'a'.repeat(64)}`, 'This review token version is unsupported — reload the collision queue and try again.'],
    ];
    for (const [expectedSnapshotFingerprint, error] of invalid) {
      expect(await decide({ organizationId: 'org-1', collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint })).toEqual({ ok: false, error });
      expect({ contacts: store.contacts, links: store.links, collisions: store.collisions }).toEqual(before);
    }
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.crmContactCollision.findUnique).not.toHaveBeenCalled();
    expect(prisma.crmContactCollision.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(enrichCrmContactSafe).not.toHaveBeenCalled();
  }
  it('accept validates tokens at the service boundary before any collision access', () => invalidServiceTokens(acceptCrmContactCollision));
  it('reject validates tokens at the service boundary before any collision access', () => invalidServiceTokens(rejectCrmContactCollision));
  it('skip validates tokens at the service boundary before any collision access', () => invalidServiceTokens(skipCrmContactCollision));

  async function unusableServiceRow(decide: typeof rejectCrmContactCollision) {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const valid = { ...store.collisions[0], id: "valid-collision" };
    store.collisions.push(valid);
    Object.assign(store.collisions[0], { incomingEventId: { private: "private-subject" } });
    const before = structuredClone({ contacts: store.contacts, links: store.links, collisions: store.collisions });
    const { prisma } = await import('@/lib/db');
    vi.clearAllMocks();
    expect(await decide({ organizationId: 'org-1', collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toEqual({
      ok: false, error: "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer.",
    });
    expect({ contacts: store.contacts, links: store.links, collisions: store.collisions }).toEqual(before);
    expect(prisma.crmContactCollision.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(await decide({ organizationId: 'org-1', collisionId: valid.id, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toMatchObject({ ok: true });
  }
  it('accept isolates unusable rows and still accepts valid rows', () => unusableServiceRow(acceptCrmContactCollision));
  it('reject isolates unusable rows and still rejects valid rows', () => unusableServiceRow(rejectCrmContactCollision));
  it('skip isolates unusable rows and still skips valid rows', () => unusableServiceRow(skipCrmContactCollision));

  async function serviceOrganization(decide: typeof rejectCrmContactCollision) {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const before = structuredClone({ contacts: store.contacts, links: store.links, collisions: store.collisions });
    const { prisma } = await import('@/lib/db');
    vi.clearAllMocks();
    expect(await decide({ organizationId: null, collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toEqual({ ok: false, error: 'Collision not found' });
    expect(await decide({ organizationId: '', collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toEqual({ ok: false, error: 'Collision not found' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.crmContactCollision.findUnique).not.toHaveBeenCalled();
    expect(await decide({ organizationId: 'foreign-org', collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toEqual({ ok: false, error: 'Collision not found' });
    expect({ contacts: store.contacts, links: store.links, collisions: store.collisions }).toEqual(before);
    expect(prisma.crmContactCollision.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(await decide({ organizationId: 'org-1', collisionId, resolvedByUserId: 'user-1', expectedSnapshotFingerprint: fingerprint })).toMatchObject({ ok: true });
  }
  it('accept requires an explicit matching organization', () => serviceOrganization(acceptCrmContactCollision));
  it('reject requires an explicit matching organization', () => serviceOrganization(rejectCrmContactCollision));
  it('skip requires an explicit matching organization', () => serviceOrganization(skipCrmContactCollision));

  for (const [name, decide] of [["accept", acceptCrmContactCollision], ["reject", rejectCrmContactCollision], ["skip", skipCrmContactCollision]] as const) {
    it(`${name} uses the shared private warning for invalid storage and thrown snapshot reads`, async () => {
      const { collisionId, fingerprint } = await seedOpenCollision();
      const { prisma } = await import("@/lib/db");
      const before = structuredClone({ contacts: store.contacts, links: store.links });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("NODE_ENV", "production");
      try {
        for (const invalidStorage of [true, false]) {
          vi.clearAllMocks();
          if (invalidStorage) vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ row: null }]);
          else {
            Object.assign(store.collisions[0], { incomingEmail: "sentinel@example.test", incomingTags: ["sentinel-tag"] });
            Object.defineProperty(store.collisions[0], "sourceLabel", { configurable: true,
              get() { throw new Error("sentinel-thrown-parser-text"); } });
          }
          expect(await decide({ organizationId: "org-1", collisionId, resolvedByUserId: "user-1", expectedSnapshotFingerprint: fingerprint }))
            .toEqual({ ok: false, error: "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer." });
          expect(warn).toHaveBeenCalledTimes(1);
          const line = String(warn.mock.calls[0][0]);
          expect(JSON.parse(line)).toMatchObject({ scope: "crm-collision-snapshot", code: "CRM_COLLISION_SNAPSHOT_INVALID" });
          expect(JSON.parse(line).context).toEqual({ collisionId });
          for (const sentinel of ["sentinel@example.test", "sentinel-tag", "sentinel-thrown-parser-text", "incomingEmail", "incomingTags", fingerprint]) expect(line).not.toContain(sentinel);
          expect(prisma.crmContactCollision.updateMany).not.toHaveBeenCalled();
          expect(prisma.$transaction).not.toHaveBeenCalled();
          expect({ contacts: store.contacts, links: store.links }).toEqual(before);
        }
      } finally { vi.unstubAllEnvs(); warn.mockRestore(); }
    });
  }

  it('never merges or links on skip — only stamps who deferred and when', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const result = await skipCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.ok).toBe(true);
    // Skip must never create a link — that would be an implicit merge.
    expect(store.links).toHaveLength(0);
    expect(store.contacts).toHaveLength(1);
    expect(store.collisions[0].status).toBe('skipped');
  });

  it('leaves the collision resolvable — skip is not a terminal state like accept/reject', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    await skipCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    // A later "same person" decision must still be possible after a skip.
    // Skip only changes status, not the reviewable fields, so the fingerprint
    // is unchanged.
    const accepted = await acceptCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-2',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(accepted.ok).toBe(true);
    expect(store.collisions[0].status).toBe('accepted');
  });

  it('rejects skipping an already-decided (accepted) collision', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    await acceptCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    const result = await skipCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-2',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects skipping an already-decided (rejected) collision', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    await rejectCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    const result = await skipCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-2',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.ok).toBe(false);
  });

  it(
    'closes the TOCTOU race: a stale-read skip cannot clobber a completed accept (#1598 review round 1, Codex High #1)',
    async () => {
      const { collisionId, fingerprint } = await seedOpenCollision();

      const accepted = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprint,
      });
      expect(accepted.ok).toBe(true);
      expect(store.collisions[0].status).toBe('accepted');
      expect(store.links).toHaveLength(1);

      // Skip's own read would have seen the row as "open" with this same
      // fingerprint, before the accept above landed — the dangerous case is
      // exactly this: a status guard evaluated against a stale read must
      // not be trusted for the actual write.
      const skipped = await skipCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-2',
        expectedSnapshotFingerprint: fingerprint,
      });

      expect(skipped.ok).toBe(false); // must not silently win the race
      expect(store.collisions[0].status).toBe('accepted'); // still terminal
      expect(store.links).toHaveLength(1); // the accepted link is intact
    },
  );

  it('refuses to accept when the reviewed snapshot no longer matches the stored row (#1598 review round 1, Codex High #2)', async () => {
    const { collisionId } = await seedOpenCollision();
    const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: `v2:${'0'.repeat(64)}`,
    });
    expect(result.ok).toBe(false);
    expect(result).toEqual({ ok: false, error: "This collision's details changed since you loaded it — refresh and try again." });
    // Nothing happened — no link, no status change, on a stale-snapshot accept.
    expect(store.links).toHaveLength(0);
    expect(store.collisions[0].status).toBe('open');
  });

  it('accepts normally when the passed snapshot fingerprint still matches the stored row', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.ok).toBe(true);
    expect(store.collisions[0].status).toBe('accepted');
  });

  it(
    'claim-first ordering: a lost race in accept never creates a link (#1598 review round 2, Codex High #1)',
    async () => {
      const { collisionId, fingerprint } = await seedOpenCollision();

      const rejected = await rejectCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprint,
      });
      expect(rejected.ok).toBe(true);
      expect(store.collisions[0].status).toBe('rejected');

      // Accept's own read/fingerprint predate the reject above.
      const linksBefore = store.links.length;
      const accepted = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-2',
        expectedSnapshotFingerprint: fingerprint,
      });

      expect(accepted.ok).toBe(false);
      // The whole point of claim-first: a lost race must not have created a
      // link before the loss was detected.
      expect(store.links).toHaveLength(linksBefore);
      expect(store.collisions[0].status).toBe('rejected');
    },
  );

  it(
    'rejects an accept whose fingerprint no longer matches after a concurrent content change (#1598 review round 2/3, Codex High #2)',
    async () => {
      const { collisionId, fingerprint } = await seedOpenCollision();

      // A concurrent re-run of the same source (e.g. a second CSV import
      // pass) refreshes the incoming payload while the row stays "open" —
      // a status-only guard would miss this entirely.
      store.collisions[0].incomingFirstName = 'SomeoneElse';

      const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprint, // the now-stale fingerprint
      });

      expect(result.ok).toBe(false);
      expect(store.links).toHaveLength(0);
      expect(store.collisions[0].status).toBe('open');
      expect(store.collisions[0].incomingFirstName).toBe('SomeoneElse');
    },
  );

  it(
    'rejects a stale accept when only incomingPhone changed, a field the review UI did not originally fingerprint (#1598 review round 4, Codex High)',
    async () => {
      const { collisionId } = await seedOpenCollision();
      // Establish an initial phone value and capture the fingerprint an
      // admin's browser would have held for it.
      store.collisions[0].incomingPhone = '+15551234567';
      const fingerprintWithPhone = crmCollisionSnapshotFingerprint(store.collisions[0]);

      // A concurrent re-run of the same source changes ONLY the phone.
      store.collisions[0].incomingPhone = '+15559999999';

      const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprintWithPhone,
      });

      expect(result.ok).toBe(false);
      expect(store.links).toHaveLength(0);
      expect(store.collisions[0].status).toBe('open');
      expect(store.collisions[0].incomingPhone).toBe('+15559999999');
    },
  );

  it(
    'rejects a stale accept when only incomingEventId changed — not baked into sourceFingerprint like subjectKind/subjectId are, and reachable via a re-run upsert (#1598 self-audit ahead of review round 5)',
    async () => {
      const { collisionId } = await seedOpenCollision();
      const fingerprintWithEvent = crmCollisionSnapshotFingerprint(store.collisions[0]);
      expect(store.collisions[0].incomingEventId).toBe('evt-1');

      // A concurrent re-run of the same source (same source+subjectKind+
      // subjectId, so same sourceFingerprint) changes ONLY the event.
      store.collisions[0].incomingEventId = 'evt-2';

      const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprintWithEvent,
      });

      expect(result.ok).toBe(false);
      expect(store.links).toHaveLength(0);
      expect(store.collisions[0].status).toBe('open');
      expect(store.collisions[0].incomingEventId).toBe('evt-2');
    },
  );

  it(
    'refuses accept/reject/skip outright when no snapshot fingerprint is supplied at all (#1598 review round 3, Codex High #1)',
    async () => {
      const { collisionId } = await seedOpenCollision();
      // @ts-expect-error — deliberately bypassing the TS type to exercise
      // the runtime guard a loosely-typed/older caller could still hit.
      const result = await acceptCrmContactCollision({
      organizationId: 'org-1',
        collisionId,
        resolvedByUserId: 'user-1',
      });
      expect(result.ok).toBe(false);
      expect(store.links).toHaveLength(0);
      expect(store.collisions[0].status).toBe('open');
    },
  );
});

describe('PARTNER event-scoped self-link (#1313 Step B)', () => {
  beforeEach(() => {
    resetStore();
  });

  it('creates distinct links per event and keeps the other after rewrite', async () => {
    const created = await ensureCrmContact({
      organizationId: 'org-1',
      email: 'partner@example.com',
      firstName: 'Pat',
      lastName: 'Ner',
      isProspect: true,
    });
    if (created.status === 'invalid_email') throw new Error('setup');
    const a = partnerSelfLinkSubjectId(created.contactId, 'evt-a');
    const b = partnerSelfLinkSubjectId(created.contactId, 'evt-b');
    await ensureCrmContactLink({
      contactId: created.contactId,
      eventId: 'evt-a',
      subjectKind: 'PARTNER',
      subjectId: a,
    });
    await ensureCrmContactLink({
      contactId: created.contactId,
      eventId: 'evt-b',
      subjectKind: 'PARTNER',
      subjectId: b,
    });
    expect(store.links).toHaveLength(2);
    expect(store.links.map((l) => l.subjectId).sort()).toEqual([a, b].sort());
  });
});
