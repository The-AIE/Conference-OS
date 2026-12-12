/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrmSubjectKind } from '@prisma/client';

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
  incomingSubjectKind: CrmSubjectKind;
  incomingSubjectKindKey: string | null;
  incomingSubjectId: string;
  incomingEventId: string | null;
  existingFirstName: string | null;
  existingLastName: string | null;
  status: string;
  createdAt: Date;
  resolvedByUserId?: string | null;
  resolvedAt?: Date | null;
};

const store = vi.hoisted(() => ({
  contacts: [] as ContactRow[],
  links: [] as LinkRow[],
  collisions: [] as CollisionRow[],
  orgId: 'org-1',
  authRole: 'admin' as string | null,
  nextId: 1,
}));

function resetStore() {
  store.contacts = [];
  store.links = [];
  store.collisions = [];
  store.nextId = 1;
  store.authRole = 'admin';
  vi.mocked(prisma.organization.findFirst).mockReset().mockResolvedValue({ id: store.orgId } as never);
}

function id(prefix: string) {
  store.nextId += 1;
  return `${prefix}-${store.nextId}`;
}

vi.mock('@/lib/crm/enrichment', () => ({
  enrichCrmContactSafe: vi.fn(async () => undefined),
  enrichCrmContact: vi.fn(async () => undefined),
  ENRICHMENT_DISABLED_REASON: 'disabled',
  ENRICHMENT_FAILURE_MESSAGE: 'failed',
  reportEnrichmentFailure: vi.fn(),
}));

vi.mock('@/lib/identity/provider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/identity/provider')>(),
  getIdentityProvider: () => ({
    isConfigured: () => true,
    resolveActor: async () => store.authRole === null ? { status: 'unauthenticated' } : {
      status: 'ok', subject: 'user-1', actor: { id: 'user-1', role: store.authRole },
    },
  }),
}));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));
vi.mock('@/lib/event-permission', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-permission')>();
  return { ...actual, requireEventPermission: vi.fn(actual.requireEventPermission) };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => {
  const prismaMock = {
    event: {
        findUnique: vi.fn(async ({ where }: { where: { slug: string } }) => ({
          id: where.slug === 'other-conf' ? 'evt-2' : 'evt-1', slug: where.slug,
        })),
      },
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
        findMany: vi.fn(
          async ({
            where,
            take,
            select,
          }: {
          where: { organizationId: string; incomingEventId?: string; status: { in: string[] } };
            take: number;
            select: Record<string, boolean>;
          }) =>
            store.collisions
              .filter(
                (row) =>
                  row.organizationId === where.organizationId &&
                  (where.incomingEventId === undefined || row.incomingEventId === where.incomingEventId) &&
                  where.status.in.includes(row.status),
              )
              .slice(0, take)
              .map((row) =>
                Object.fromEntries(
                  Object.keys(select).map((field) => [
                    field,
                    (row as unknown as Record<string, unknown>)[field],
                  ]),
                ),
              ),
        ),
        findUnique: vi.fn(
          async ({
            where,
          }: {
            where: {
              id?: string;
              organizationId?: string;
              incomingEventId?: string;
              organizationId_sourceFingerprint?: {
                organizationId: string;
                sourceFingerprint: string;
              };
            };
          }) => {
            if (where.id) return store.collisions.find((c) => c.id === where.id &&
              (where.organizationId === undefined || c.organizationId === where.organizationId) &&
              (where.incomingEventId === undefined || c.incomingEventId === where.incomingEventId)) ?? null;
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
              createdAt: new Date('2026-01-01T00:00:00.000Z'),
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
import { buildCrmCollisionSnapshot, CRM_COLLISION_SNAPSHOT_FIELDS, CRM_COLLISION_SNAPSHOT_SELECT, crmCollisionSnapshotFingerprint } from '@/lib/crm/local-core';
import { prisma } from '@/lib/db';
import { requireEventPermission } from '@/lib/event-permission';
import {
  acceptCrmContactCollisionAction,
  listCrmContactCollisionsAction,
  rejectCrmContactCollisionAction,
  skipCrmContactCollisionAction,
} from '../../src/app/(admin)/organizer/events/[slug]/crm/actions';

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

describe('CSV collision listing fingerprint contract (#471)', () => {
  beforeEach(() => {
    resetStore();
  });

  async function seedCsvCollision() {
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
      incomingCompanyName: 'Difference Engine',
      incomingJobTitle: 'Engineer',
      incomingPhone: '+15550100',
      incomingTags: ['vip'],
      incomingRoleHints: ['sponsor'],
      incomingSubjectKind: 'PARTNER',
      incomingSubjectId: 'charles@example.com:evt-1',
      incomingEventId: 'evt-1',
      existingFirstName: 'Ada',
      existingLastName: 'Lovelace',
    });
    return { contactId: contact.contactId, collisionId: store.collisions[0].id };
  }

  const decisions = [
    ['accept', acceptCrmContactCollisionAction],
    ['reject', rejectCrmContactCollisionAction],
    ['skip', skipCrmContactCollisionAction],
  ] as const;

  const snapshotFields = CRM_COLLISION_SNAPSHOT_FIELDS;

  it('selects exactly the ordered contract, with no duplicated or omitted field', () => {
    expect(snapshotFields).toEqual(expect.arrayContaining(['organizationId', 'contactId', 'incomingSubjectKind', 'incomingSubjectKindKey', 'incomingSubjectId']));
    expect(Object.keys(CRM_COLLISION_SNAPSHOT_SELECT)).toEqual(snapshotFields);
    expect(new Set(snapshotFields).size).toBe(snapshotFields.length);
    expect(Object.values(CRM_COLLISION_SNAPSHOT_SELECT)).toEqual(snapshotFields.map(() => true));
  });

  it('omits internal fields even when the data layer returns extra columns', async () => {
    await seedCsvCollision();
    vi.mocked(prisma.crmContactCollision.findMany).mockResolvedValueOnce(store.collisions as never);
    const listed = await listCrmContactCollisionsAction('example-conf');
    if (!listed.success) throw new Error('listing failed');
    const publicFields = [
      'id', 'status', 'source', 'sourceLabel', 'incomingEmail', 'incomingFirstName',
      'incomingLastName', 'incomingCompanyName', 'incomingJobTitle', 'incomingPhone',
      'incomingTags', 'incomingRoleHints', 'existingFirstName', 'existingLastName',
      'createdAt', 'snapshotFingerprint',
    ];
    expect(Object.keys(listed.rows[0]).sort()).toEqual(publicFields.sort());
  });

  it('emits only a deterministic opaque digest, never snapshot subject values or the own event id', async () => {
    await seedCsvCollision();
    const listed = await listCrmContactCollisionsAction('example-conf');
    if (!listed.success) throw new Error('listing failed');
    const row = store.collisions[0];
    const token = listed.rows[0].snapshotFingerprint;
    expect(token).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(token).toBe(crmCollisionSnapshotFingerprint(row));
    for (const field of ['incomingEmail', 'incomingPhone', 'incomingFirstName', 'incomingLastName', 'existingFirstName', 'existingLastName', 'incomingEventId'] as const) {
      expect(token).not.toContain(row[field]);
    }
    expect(JSON.stringify(listed)).not.toContain(row.incomingEventId);
    // Visible review fields occur once; the freshness token must not duplicate them.
    for (const value of [row.incomingEmail, row.incomingPhone, row.incomingFirstName, row.incomingLastName]) {
      expect(JSON.stringify(listed).split(value!).length - 1).toBe(1);
    }
  });

  it('rejects missing, inherited, and undefined selected keys before they become Prisma wildcards', async () => {
    await seedCsvCollision();
    const row = store.collisions[0];
    for (const field of snapshotFields) {
      const missing = { ...row };
      Reflect.deleteProperty(missing, field);
      for (const bad of [missing, Object.assign(Object.create({ [field]: row[field] }), missing),
        { ...row, [field]: undefined }]) {
        expect(() => buildCrmCollisionSnapshot(bad)).toThrow('Invalid collision snapshot');
      }
    }
  });

  it.each(decisions)('refuses pre-deployment raw tokens during %s without writes', async (_name, decide) => {
    await seedCsvCollision();
    const row = store.collisions[0];
    const oldToken = JSON.stringify(snapshotFields.map((field) => row[field]));
    const before = structuredClone(store);
    expect(await decide('example-conf', row.id, oldToken)).toEqual({ success: false,
      error: "This collision's details changed since you loaded it — refresh and try again." });
    expect(store).toEqual(before);
  });

  it('builds one snapshot with a fingerprint and exact claim from the same fields', async () => {
    await seedCsvCollision();
    const row = store.collisions[0];
    const snapshot = buildCrmCollisionSnapshot(row);
    expect(Object.keys(snapshot).sort()).toEqual(['fingerprint', 'where']);
    expect(snapshot.fingerprint).toBe(crmCollisionSnapshotFingerprint(row));
  });

  it('fails closed with a static identifier-free diagnostic when a listed snapshot is invalid', async () => {
    await seedCsvCollision();
    const row = { ...store.collisions[0] };
    Reflect.deleteProperty(row, 'incomingEmail');
    vi.mocked(prisma.crmContactCollision.findMany).mockResolvedValueOnce([row] as never);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await listCrmContactCollisionsAction('example-conf'))
        .toEqual({ success: false, error: 'Failed to load collisions' });
      expect(logged).toHaveBeenCalledTimes(1);
      const entry = JSON.parse(String(logged.mock.calls[0][0]));
      expect(entry).toMatchObject({ code: 'ERR_API_004', err: { name: 'AppError', code: 'ERR_API_004' } });
      expect(entry.err.stack).toContain('actions.ts');
      expect(entry.context).toBeUndefined();
      expect(entry.message).toBe('listCrmContactCollisionsAction failed');
      expect(JSON.stringify(entry)).not.toContain('ada@example.com');
    } finally { logged.mockRestore(); }
  });

  it('returns and logs only static failure diagnostics for database errors on every review action', async () => {
    await seedCsvCollision();
    const row = store.collisions[0];
    const fingerprint = crmCollisionSnapshotFingerprint(row);
    const privateMessage = JSON.stringify({ ...row, fingerprint, provider: 'provider-private-message' });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const [name, decide] of decisions) {
        vi.mocked(prisma.crmContactCollision.findUnique).mockRejectedValueOnce(new Error(privateMessage));
        expect(await decide('example-conf', row.id, fingerprint)).toEqual({ success: false,
          error: { accept: 'Accept failed', reject: 'Reject failed', skip: 'Skip failed' }[name] });
      }
      vi.mocked(prisma.crmContactCollision.findMany).mockRejectedValueOnce(new Error(privateMessage));
      expect(await listCrmContactCollisionsAction('example-conf')).toEqual({ success: false, error: 'Failed to load collisions' });
      expect(logged).toHaveBeenCalledTimes(4);
      for (const call of logged.mock.calls) {
        const entry = JSON.parse(String(call[0]));
        expect(entry).toMatchObject({ code: 'ERR_API_004', err: { name: 'AppError', code: 'ERR_API_004' } });
      expect(entry.err.stack).toContain('actions.ts');
      expect(entry.context).toBeUndefined();
        expect(entry.message).toMatch(/^(accept|reject|skip|list)CrmContactCollisions?Action failed$/);
        expect(JSON.stringify(entry)).not.toContain(privateMessage);
        for (const value of [row.id, row.incomingEmail, row.incomingPhone, fingerprint, 'provider-private-message']) {
          expect(JSON.stringify(entry)).not.toContain(value);
        }
      }
    } finally { logged.mockRestore(); }
  });

  it.each(snapshotFields)('fingerprints every selected snapshot field: %s', async (field) => {
    await seedCsvCollision();
    const row = store.collisions[0];
    const value = row[field];
    expect(value).not.toBeUndefined();
    expect(buildCrmCollisionSnapshot(row).where).toHaveProperty(field, Array.isArray(value) ? { equals: value } : value);
    const changed = { ...row, [field]: Array.isArray(value) ? [...value, 'changed'] : `${value ?? ''}changed` };
    expect(crmCollisionSnapshotFingerprint(changed)).not.toBe(crmCollisionSnapshotFingerprint(row));
  });

  it('serializes arrays, separators, and nullable scalars without ambiguous fingerprints', async () => {
    await seedCsvCollision();
    const row = store.collisions[0];
    for (const [left, right] of [
      [{ incomingTags: ['a,b'] }, { incomingTags: ['a', 'b'] }],
      [{ incomingFirstName: 'a␟b', incomingLastName: 'c' }, { incomingFirstName: 'a', incomingLastName: 'b␟c' }],
      [{ incomingPhone: null }, { incomingPhone: '' }],
    ]) {
      expect(crmCollisionSnapshotFingerprint({ ...row, ...left })).not.toBe(
        crmCollisionSnapshotFingerprint({ ...row, ...right }),
      );
    }
  });

  it('preserves tag and role-hint order and multiplicity without mutating arrays or scalars', async () => {
    await seedCsvCollision();
    const row = { ...store.collisions[0], incomingTags: ['vip', 'speaker', 'vip'], incomingRoleHints: ['sponsor', 'partner'] };
    const before = structuredClone(row);
    expect(crmCollisionSnapshotFingerprint(row)).not.toBe(crmCollisionSnapshotFingerprint({
      ...row, incomingTags: ['speaker', 'vip'], incomingRoleHints: ['partner', 'sponsor'],
    }));
    expect(row).toEqual(before);
    expect(crmCollisionSnapshotFingerprint({ ...row, incomingFirstName: ' Charles ' }))
      .not.toBe(crmCollisionSnapshotFingerprint(row));
  });

  it.each(decisions)('rejects array reorder, duplicate insertion/removal, and value changes during %s without writes', async (_name, decide) => {
    for (const field of ['incomingTags', 'incomingRoleHints'] as const) {
      for (const changed of [['a', 'z', 'a'], ['z', 'a', 'a', 'a'], ['z', 'a'], ['z', 'different', 'a']]) {
        for (const interval of ['after-list', 'after-read']) {
          resetStore();
          await seedCsvCollision();
          const row = store.collisions[0];
          row[field] = ['z', 'a', 'a'];
          const listed = await listCrmContactCollisionsAction('example-conf');
          if (!listed.success) throw new Error('listing failed');
          const original = structuredClone(row);
          row[field] = changed;
          if (interval === 'after-read') vi.mocked(prisma.crmContactCollision.findUnique).mockResolvedValueOnce(original as never);
          const before = structuredClone(store);
          expect(await decide('example-conf', row.id, listed.rows[0].snapshotFingerprint)).toEqual({ success: false,
            error: interval === 'after-read' ? 'Collision was resolved or changed by someone else just now — refresh and try again.'
              : "This collision's details changed since you loaded it — refresh and try again." });
          expect(store).toEqual(before);
        }
      }
    }
  });

  it.each(decisions)('keeps %s scope, status, and freshness validation in parity', async (name, decide) => {
    for (const status of ['open', 'skipped', 'accepted', 'rejected']) {
      for (const stale of [false, true]) {
        resetStore();
        await seedCsvCollision();
        const row = store.collisions[0];
        row.status = status;
        const before = structuredClone(store);
        const result = await decide('example-conf', row.id, stale ? 'stale' : crmCollisionSnapshotFingerprint(row));
        if (status === 'accepted' || status === 'rejected') {
          expect(result).toEqual({ success: false, error: `Collision is already ${status}` });
          expect(store).toEqual(before);
        } else if (stale) {
          expect(result).toEqual({ success: false, error: "This collision's details changed since you loaded it — refresh and try again." });
          expect(store).toEqual(before);
        } else {
          expect(result).toMatchObject({ success: true });
          expect(row.status).toBe({ accept: 'accepted', reject: 'rejected', skip: 'skipped' }[name]);
        }
      }
    }
  });

  it('lists the organization across route events with exactly the existing public payload', async () => {
    await seedCsvCollision();
    store.collisions.push({ ...store.collisions[0], id: 'other-collision', incomingEventId: 'evt-2', incomingSubjectId: 'other-subject' });
    store.collisions.push({ ...store.collisions[0], id: 'unscoped-collision', incomingEventId: null });
    store.collisions.push({ ...store.collisions[0], id: 'deleted-collision', incomingEventId: 'deleted-event' });
    for (const slug of ['example-conf', 'other-conf']) {
      const listed = await listCrmContactCollisionsAction(slug);
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('listing failed');
      expect(listed.rows.map((row) => row.id)).toEqual(store.collisions.map((row) => row.id));
      expect(Object.keys(listed.rows[0]).sort()).toEqual([
        'id', 'status', 'source', 'sourceLabel', 'incomingEmail', 'incomingFirstName',
        'incomingLastName', 'incomingCompanyName', 'incomingJobTitle', 'incomingPhone',
        'incomingTags', 'incomingRoleHints', 'existingFirstName', 'existingLastName',
        'createdAt', 'snapshotFingerprint',
      ].sort());
      expect(JSON.stringify(listed)).not.toContain('evt-2');
      expect(requireEventPermission).toHaveBeenCalledWith('event:manage', { eventSlug: slug });
    }
  });

  it.each(decisions)('preserves main reachability for eventless, other-event, and deleted-event %s decisions', async (name, decide) => {
    for (const incomingEventId of [null, 'evt-2', 'deleted-event']) {
      for (const status of ['open', 'skipped', 'accepted', 'rejected']) {
        for (const stale of [false, true]) {
          resetStore();
          await seedCsvCollision();
          const row = store.collisions[0];
          Object.assign(row, { incomingEventId, status });
          const listed = await listCrmContactCollisionsAction('example-conf');
          if (!listed.success) throw new Error('listing failed');
          expect(listed.rows.map((entry) => entry.id)).toEqual(status === 'open' || status === 'skipped' ? [row.id] : []);
          const before = structuredClone(store);
          const result = await decide('example-conf', row.id, stale ? 'stale' : crmCollisionSnapshotFingerprint(row));
          if (status === 'accepted' || status === 'rejected') {
            expect(result).toEqual({ success: false, error: `Collision is already ${status}` });
            expect(store).toEqual(before);
          } else if (stale) {
            expect(result).toEqual({ success: false, error: "This collision's details changed since you loaded it — refresh and try again." });
            expect(store).toEqual(before);
          } else {
            expect(result).toMatchObject({ success: true });
            expect(row.status).toBe({ accept: 'accepted', reject: 'rejected', skip: 'skipped' }[name]);
            if (name === 'accept') expect(store.links[0].eventId).toBe(incomingEventId);
            else expect(store.contacts).toEqual(before.contacts);
          }
        }
      }
    }
    expect(await decide('example-conf', 'missing', 'stale')).toEqual({ success: false, error: 'Collision not found' });
  });

  it.each(decisions)('refuses %s when the organization changes after the read', async (_name, decide) => {
    await seedCsvCollision();
    const row = store.collisions[0];
    const original = structuredClone(row);
    row.organizationId = 'other-org';
    vi.mocked(prisma.crmContactCollision.findUnique).mockResolvedValueOnce(original as never);
    const before = structuredClone(store);
    expect(await decide('example-conf', row.id, crmCollisionSnapshotFingerprint(original)))
      .toEqual({ success: false, error: 'Collision was resolved or changed by someone else just now — refresh and try again.' });
    expect(store).toEqual(before);
  });

  it.each(decisions)('retains main decision lookup without adding organization authorization for %s', async (_name, decide) => {
    await seedCsvCollision();
    vi.mocked(prisma.organization.findFirst).mockResolvedValueOnce(null);
    const row = store.collisions[0];
    expect(await decide('example-conf', row.id, crmCollisionSnapshotFingerprint(row))).toMatchObject({ success: true });
    expect(prisma.crmContactCollision.findUnique).toHaveBeenLastCalledWith({ where: { id: row.id } });
  });

  it.each([null, 'attendee', 'speaker', 'sponsor', 'reviewer', 'promoter', 'checkin', 'unknown'])('denies listing and all decisions for role %s through the real authorization guard', async (role) => {
    await seedCsvCollision();
    store.authRole = role;
    for (const incomingEventId of [null, 'evt-1']) {
      store.collisions[0].incomingEventId = incomingEventId;
      const before = structuredClone(store);
      await expect(listCrmContactCollisionsAction('example-conf')).rejects.toThrow('NEXT_REDIRECT:');
      for (const [, decide] of decisions) {
        await expect(decide('example-conf', store.collisions[0].id, crmCollisionSnapshotFingerprint(store.collisions[0])))
          .rejects.toThrow('NEXT_REDIRECT:');
        expect(store).toEqual(before);
      }
    }
  });



  it.each(decisions)('guards every snapshot field before and during the atomic %s claim', async (_name, decide) => {
    for (const field of snapshotFields) {
      for (const interval of ['after-list', 'after-read']) {
        resetStore();
        await seedCsvCollision();
        const listed = await listCrmContactCollisionsAction('example-conf');
        if (!listed.success) throw new Error('listing failed');
        const row = store.collisions[0];
        const original = structuredClone(row);
        const value = row[field];
        Object.assign(row, { [field]: Array.isArray(value) ? [...value, 'changed'] : `${value ?? ''}changed` });
        if (interval === 'after-read') {
          vi.mocked(prisma.crmContactCollision.findUnique).mockResolvedValueOnce(original as never);
        }
        const before = structuredClone(store);
        const result = await decide('example-conf', row.id, listed.rows[0].snapshotFingerprint);
        expect(result).toEqual({ success: false, error: interval === 'after-read'
          ? 'Collision was resolved or changed by someone else just now — refresh and try again.'
          : "This collision's details changed since you loaded it — refresh and try again." });
        expect(store).toEqual(before);
      }
    }
  });

  it.each(decisions)(
    'returns a CSV fingerprint accepted unchanged by %s',
    async (_decision, decide) => {
      await seedCsvCollision();
      const listed = await listCrmContactCollisionsAction('example-conf');
      expect(listed.success).toBe(true);
      if (!listed.success) return;

      const result = await decide(
        'example-conf',
        store.collisions[0].id,
        listed.rows[0].snapshotFingerprint,
      );

      expect(result.success).toBe(true);
    },
  );

  it.each(decisions)(
    'rejects %s when only incomingEventId changed after listing and writes nothing',
    async (_decision, decide) => {
      const { collisionId } = await seedCsvCollision();
      const listed = await listCrmContactCollisionsAction('example-conf');
      expect(listed.success).toBe(true);
      if (!listed.success) return;

      store.collisions[0].incomingEventId = 'evt-2';
      const stateBeforeDecision = structuredClone({
        collisions: store.collisions,
        contacts: store.contacts,
        links: store.links,
      });
      const result = await decide(
        'example-conf',
        collisionId,
        listed.rows[0].snapshotFingerprint,
      );

      expect(result).toEqual({
        success: false,
        error: "This collision's details changed since you loaded it — refresh and try again.",
      });
      expect({
        collisions: store.collisions,
        contacts: store.contacts,
        links: store.links,
      }).toEqual(stateBeforeDecision);
    },
  );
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

  it('never merges or links on skip — only stamps who deferred and when', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const result = await skipCrmContactCollision({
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
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    // A later "same person" decision must still be possible after a skip.
    // Skip only changes status, not the reviewable fields, so the fingerprint
    // is unchanged.
    const accepted = await acceptCrmContactCollision({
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
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    const result = await skipCrmContactCollision({
      collisionId,
      resolvedByUserId: 'user-2',
      expectedSnapshotFingerprint: fingerprint,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects skipping an already-decided (rejected) collision', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    await rejectCrmContactCollision({
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: fingerprint,
    });
    const result = await skipCrmContactCollision({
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
      collisionId,
      resolvedByUserId: 'user-1',
      expectedSnapshotFingerprint: 'not-the-real-fingerprint',
    });
    expect(result.ok).toBe(false);
    // Nothing happened — no link, no status change, on a stale-snapshot accept.
    expect(store.links).toHaveLength(0);
    expect(store.collisions[0].status).toBe('open');
  });

  it('accepts normally when the passed snapshot fingerprint still matches the stored row', async () => {
    const { collisionId, fingerprint } = await seedOpenCollision();
    const result = await acceptCrmContactCollision({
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
        collisionId,
        resolvedByUserId: 'user-1',
        expectedSnapshotFingerprint: fingerprint,
      });
      expect(rejected.ok).toBe(true);
      expect(store.collisions[0].status).toBe('rejected');

      // Accept's own read/fingerprint predate the reject above.
      const linksBefore = store.links.length;
      const accepted = await acceptCrmContactCollision({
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
