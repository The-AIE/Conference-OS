/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import type { CrmContactCollision, Prisma, PrismaClient } from '@prisma/client';
import type * as CrmEnrichment from '@/lib/crm/enrichment';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { CRM_COLLISION_SNAPSHOT_FIELDS, crmCollisionSnapshotFingerprint } from '@/lib/crm/local-core';

const seam = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined, role: 'admin' as string | null }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/identity/provider', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/identity/provider')>(),
  getIdentityProvider: () => ({
    isConfigured: () => true,
    resolveActor: async () => seam.role === null ? { status: 'unauthenticated' } : {
      status: 'ok', subject: 'reviewer', actor: { id: 'reviewer', role: seam.role },
    },
  }),
}));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); } }));
vi.mock('@/lib/crm/enrichment', async (importOriginal) => ({
  ...await importOriginal<typeof CrmEnrichment>(),
  enrichCrmContactSafe: vi.fn(),
}));
import {
  acceptCrmContactCollisionAction,
  rejectCrmContactCollisionAction,
  skipCrmContactCollisionAction,
  listCrmContactCollisionsAction,
} from '@/app/(admin)/organizer/events/[slug]/crm/actions';

describeWithPostgres('CRM collision production actions (#471)', (getDb) => {
  let db: PrismaClient;
  let organizationId: string;
  let otherOrganizationId: string;
  let events: { id: string; slug: string }[];
  beforeAll(async () => {
    db = getDb().client;
    seam.client = db;
    organizationId = (await db.organization.create({ data: { name: 'Snapshot tests' } })).id;
    otherOrganizationId = (await db.organization.create({ data: { name: 'Other organization' } })).id;
    events = [];
    for (const slug of ['snapshot-a', 'snapshot-b']) {
      events.push(await db.event.create({ data: {
        name: slug, slug, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-02'),
      } }));
    }
  });
  afterEach(() => { vi.restoreAllMocks(); seam.role = 'admin'; });

  async function fixture() {
    await db.crmContactCollision.deleteMany();
    await db.crmContactLink.deleteMany();
    await db.crmContact.deleteMany();
    const contact = await db.crmContact.create({ data: {
      organizationId, email: 'snapshot@example.invalid', firstName: 'Ada', lastName: 'Lovelace',
    } });
    for (const event of events) {
      await db.crmContactCollision.create({ data: {
        organizationId, contactId: contact.id, source: 'csv_import', sourceLabel: 'CSV import',
        sourceFingerprint: event.slug, incomingEmail: contact.email,
        incomingFirstName: 'Charles', incomingLastName: 'Babbage', incomingPhone: '+15550100',
        incomingTags: ['vip', 'speaker'], incomingRoleHints: ['sponsor'],
        incomingSubjectKind: 'PARTNER', incomingSubjectId: event.slug, incomingEventId: event.id,
        existingFirstName: 'Ada', existingLastName: 'Lovelace',
      } });
    }
    return db.crmContactCollision.findMany({ orderBy: { sourceFingerprint: 'asc' } });
  }
  async function state() {
    return {
      collisions: await db.crmContactCollision.findMany({ orderBy: { id: 'asc' } }),
      contacts: await db.crmContact.findMany({ orderBy: { id: 'asc' } }),
      links: await db.crmContactLink.findMany({ orderBy: { id: 'asc' } }),
    };
  }
  const decisions = [
    ['accept', acceptCrmContactCollisionAction, 'accepted'],
    ['reject', rejectCrmContactCollisionAction, 'rejected'],
    ['skip', skipCrmContactCollisionAction, 'skipped'],
  ] as const;

  it('preserves organization-wide event listings and exactly the public row shape', async () => {
    const rows = await fixture();
    for (const [index, event] of events.entries()) {
      const listed = await listCrmContactCollisionsAction(event.slug);
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('listing failed');
      expect(listed.rows.map((row) => row.id)).toEqual(expect.arrayContaining(rows.map((row) => row.id)));
      expect(listed.rows).toHaveLength(rows.length);
      expect(Object.keys(listed.rows[0]).sort()).toEqual([
        'id', 'status', 'source', 'sourceLabel', 'incomingEmail', 'incomingFirstName',
        'incomingLastName', 'incomingCompanyName', 'incomingJobTitle', 'incomingPhone',
        'incomingTags', 'incomingRoleHints', 'existingFirstName', 'existingLastName',
        'createdAt', 'snapshotFingerprint',
      ].sort());
      expect(JSON.stringify(listed)).not.toContain(events[1 - index].id);
      expect(JSON.stringify(listed)).not.toContain(event.id);
      expect(listed.rows[0].snapshotFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
      for (const value of [rows[index].incomingEmail, rows[index].incomingPhone,
        rows[index].incomingFirstName, rows[index].incomingLastName,
        rows[index].existingFirstName, rows[index].existingLastName]) {
        expect(listed.rows[0].snapshotFingerprint).not.toContain(value);
      }
    }
  });

  it.each(decisions)('lists and decides eventless, other-event, and dangling deleted-event rows through main authorization for %s', async (name, decide, status) => {
    const deleted = await db.event.create({ data: { name: 'Removed', slug: `removed-${name}`,
      startDate: new Date('2026-01-01'), endDate: new Date('2026-01-02') } });
    await db.event.delete({ where: { id: deleted.id } });
    for (const incomingEventId of [null, events[1].id, deleted.id]) {
      for (const initialStatus of ['open', 'skipped']) {
        const [baseline, other] = await fixture();
        const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { incomingEventId, status: initialStatus } });
        const listed = await listCrmContactCollisionsAction(events[0].slug);
        if (!listed.success) throw new Error('listing failed');
        const review = listed.rows.find((entry) => entry.id === row.id);
        expect(review).toBeDefined();
        if (name === 'accept' && incomingEventId === deleted.id) {
          // Main reaches this decision too: a new dangling link fails its existing FK atomically.
          const beforeFailure = await state();
          expect(await decide(events[0].slug, row.id, review!.snapshotFingerprint))
            .toEqual({ success: false, error: 'Accept failed' });
          expect(await state()).toEqual(beforeFailure);
          // Main also permits acceptance when the matching subject already has a valid link.
          await db.crmContactLink.create({ data: { contactId: row.contactId,
            subjectKind: 'PARTNER', subjectId: `${row.contactId}:${deleted.id}`, eventId: null } });
        }
        const before = await state();
        expect(await decide(events[0].slug, row.id, review!.snapshotFingerprint)).toMatchObject({ success: true });
        const after = await state();
        expect(after.collisions.find((entry) => entry.id === row.id)?.status).toBe(status);
        expect(after.collisions.find((entry) => entry.id === other.id)).toEqual(other);
        expect(after.links).toHaveLength(name === 'accept' ? 1 : 0);
        if (name === 'accept') expect(after.links[0].eventId).toBe(incomingEventId === deleted.id ? null : incomingEventId);
        else expect(after.contacts).toEqual(before.contacts);
      }
    }
  });

  it.each(decisions)('rejects order, duplicate insertion/removal, and value changes for %s with one exact equality', async (_name, decide) => {
    for (const field of ['incomingTags', 'incomingRoleHints'] as const) {
      for (const changed of [['a', 'z', 'a'], ['z', 'a', 'a', 'a'], ['z', 'a'], ['z', 'different', 'a']]) {
      for (const interval of ['after-list', 'after-read']) {
        const [baseline] = await fixture();
        const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { [field]: ['z', 'a', 'a'] } });
        const listed = await listCrmContactCollisionsAction(events[0].slug);
        if (!listed.success) throw new Error('listing failed');
        const writer = getDb().newClient();
        let before: Awaited<ReturnType<typeof state>>;
        try {
          const data = { [field]: changed };
          if (interval === 'after-list') {
            await writer.crmContactCollision.update({ where: { id: row.id }, data });
            before = await state();
          } else {
            const read = db.crmContactCollision.findUnique.bind(db.crmContactCollision);
            const reader: {
              findUnique: (args: Prisma.CrmContactCollisionFindUniqueArgs) => Promise<CrmContactCollision | null>;
            } = db.crmContactCollision;
            vi.spyOn(reader, 'findUnique').mockImplementationOnce(async (args) => {
              const snapshot = await read(args);
              await writer.crmContactCollision.update({ where: { id: row.id }, data });
              before = await state();
              return snapshot;
            });
          }
          const result = await decide(events[0].slug, row.id, listed.rows.find((entry) => entry.id === row.id)!.snapshotFingerprint);
          expect(result).toEqual({ success: false, error: interval === 'after-read'
            ? 'Collision was resolved or changed by someone else just now — refresh and try again.'
            : "This collision's details changed since you loaded it — refresh and try again." });
          expect(await state()).toEqual(before!);
        } finally {
          await writer.$disconnect();
          vi.restoreAllMocks();
        }
      }
      }
    }
  });

  it.each(decisions)('detects concurrent organization reassignment during %s without adding a scope policy', async (_name, decide) => {
    const [row] = await fixture();
    const writer = getDb().newClient();
    let before: Awaited<ReturnType<typeof state>>;
    try {
      const read = db.crmContactCollision.findUnique.bind(db.crmContactCollision);
      const reader: { findUnique: (args: Prisma.CrmContactCollisionFindUniqueArgs) => Promise<CrmContactCollision | null> } = db.crmContactCollision;
      vi.spyOn(reader, 'findUnique').mockImplementationOnce(async (args) => {
        const snapshot = await read(args);
        await writer.crmContactCollision.update({ where: { id: row.id }, data: { organizationId: otherOrganizationId } });
        before = await state();
        return snapshot;
      });
      expect(await decide(events[0].slug, row.id, crmCollisionSnapshotFingerprint(row)))
        .toEqual({ success: false, error: 'Collision was resolved or changed by someone else just now — refresh and try again.' });
      expect(await state()).toEqual(before!);
    } finally { await writer.$disconnect(); }
  });

  it.each([null, 'attendee', 'speaker', 'sponsor', 'reviewer', 'promoter', 'checkin', 'unknown'])('denies role %s through the real guard for listing and every event-scoped decision', async (role) => {
    const [baseline] = await fixture();
    seam.role = role;
    for (const incomingEventId of [null, events[0].id]) {
      const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { incomingEventId } });
      const before = await state();
      await expect(listCrmContactCollisionsAction(events[0].slug)).rejects.toThrow('NEXT_REDIRECT:');
      for (const [, decide] of decisions) {
        await expect(decide(events[0].slug, row.id, crmCollisionSnapshotFingerprint(row))).rejects.toThrow('NEXT_REDIRECT:');
        expect(await state()).toEqual(before);
      }
    }
  });



  it.each(decisions)('refuses an incomplete runtime snapshot during %s even when a missing nullable field changes concurrently', async (_name, decide) => {
    for (const field of ['incomingEmail', 'incomingPhone'] as const) {
      const [baseline] = await fixture();
      const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { incomingPhone: null } });
      const token = crmCollisionSnapshotFingerprint(row);
      const writer = getDb().newClient();
      let before: Awaited<ReturnType<typeof state>>;
      try {
        const read = db.crmContactCollision.findUnique.bind(db.crmContactCollision);
        const reader: { findUnique: (args: Prisma.CrmContactCollisionFindUniqueArgs) => Promise<CrmContactCollision | null> } = db.crmContactCollision;
        vi.spyOn(reader, 'findUnique').mockImplementationOnce(async (args) => {
          const snapshot = await read(args);
          await writer.crmContactCollision.update({ where: { id: row.id }, data: { [field]: 'changed' } });
          before = await state();
          if (snapshot) Reflect.deleteProperty(snapshot, field);
          return snapshot;
        });
        expect(await decide(events[0].slug, row.id, token)).toMatchObject({ success: false });
        expect(await state()).toEqual(before!);
      } finally {
        await writer.$disconnect();
        vi.restoreAllMocks();
      }
    }
  });

  it.each(decisions)('rejects stale and concurrent changes to every field during %s with zero writes', async (_name, decide) => {
    const fields = CRM_COLLISION_SNAPSHOT_FIELDS;
    for (const field of fields) {
      for (const interval of ['after-list', 'after-read']) {
        const [row] = await fixture();
        const listed = await listCrmContactCollisionsAction(events[0].slug);
        if (!listed.success) throw new Error('listing failed');
        const value = row[field];
        expect(value).not.toBeUndefined();
        const changed = field === 'organizationId' ? otherOrganizationId : field === 'contactId'
          ? (await db.crmContact.create({ data: { organizationId, email: 'other@example.invalid' } })).id
          : field === 'incomingSubjectKind' ? 'SPEAKER' : Array.isArray(value) ? [...value, 'changed'] : `${value ?? ''}changed`;
        const data = { [field]: changed };
        const writer = getDb().newClient();
        let before: Awaited<ReturnType<typeof state>>;
        if (interval === 'after-list') {
          await writer.crmContactCollision.update({ where: { id: row.id }, data });
          before = await state();
        } else {
          const read = db.crmContactCollision.findUnique.bind(db.crmContactCollision);
          // The service awaits the row; it never uses Prisma's fluent relation accessors.
          const reader: {
            findUnique: (args: Prisma.CrmContactCollisionFindUniqueArgs) => Promise<CrmContactCollision | null>;
          } = db.crmContactCollision;
          vi.spyOn(reader, 'findUnique').mockImplementationOnce(async (args) => {
            const snapshot = await read(args);
            await writer.crmContactCollision.update({ where: { id: row.id }, data });
            before = await state();
            return snapshot;
          });
        }
        const result = await decide(events[0].slug, row.id, listed.rows.find((entry) => entry.id === row.id)!.snapshotFingerprint);
        expect(result).toEqual({ success: false, error: interval === 'after-read'
          ? 'Collision was resolved or changed by someone else just now — refresh and try again.'
          : "This collision's details changed since you loaded it — refresh and try again." });
        expect(await state()).toEqual(before!);
        await writer.$disconnect();
        vi.restoreAllMocks();
      }
    }
  }, 60_000);
}, { runChild: createSetsidPostgresRunner() });
