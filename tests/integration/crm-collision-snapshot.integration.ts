/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import type { CrmContactCollision, Prisma, PrismaClient } from '@prisma/client';
import type * as CrmEnrichment from '@/lib/crm/enrichment';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { CRM_COLLISION_SNAPSHOT_FIELDS, crmCollisionSnapshotFingerprint } from '@/lib/crm/local-core';

const seam = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn(async () => 'reviewer') }));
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
  let events: { id: string; slug: string }[];
  beforeAll(async () => {
    db = getDb().client;
    seam.client = db;
    organizationId = (await db.organization.create({ data: { name: 'Snapshot tests' } })).id;
    events = [];
    for (const slug of ['snapshot-a', 'snapshot-b']) {
      events.push(await db.event.create({ data: {
        name: slug, slug, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-02'),
      } }));
    }
  });
  afterEach(() => { vi.restoreAllMocks(); });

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
        incomingFirstName: 'Charles', incomingLastName: 'Babbage', incomingPhone: null,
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

  it('isolates event A and B listings and exposes exactly the public row shape', async () => {
    const rows = await fixture();
    for (const [index, event] of events.entries()) {
      const listed = await listCrmContactCollisionsAction(event.slug);
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('listing failed');
      expect(listed.rows.map((row) => row.id)).toEqual([rows[index].id]);
      expect(Object.keys(listed.rows[0]).sort()).toEqual([
        'id', 'status', 'source', 'sourceLabel', 'incomingEmail', 'incomingFirstName',
        'incomingLastName', 'incomingCompanyName', 'incomingJobTitle', 'incomingPhone',
        'incomingTags', 'incomingRoleHints', 'existingFirstName', 'existingLastName',
        'createdAt', 'snapshotFingerprint',
      ].sort());
      expect(JSON.stringify(listed)).not.toContain(events[1 - index].id);
    }
  });

  it.each(decisions)('rejects cross-event %s without writes and permits the matching event', async (name, decide, status) => {
    for (const [index, event] of events.entries()) {
      const rows = await fixture();
      const row = rows[index];
      const fingerprint = crmCollisionSnapshotFingerprint(row);
      const before = await state();
      expect(await decide(events[1 - index].slug, row.id, fingerprint))
        .toEqual({ success: false, error: 'Collision not found' });
      expect(await state()).toEqual(before);
      const listed = await listCrmContactCollisionsAction(event.slug);
      if (!listed.success) throw new Error('listing failed');
      expect(await decide(event.slug, row.id, listed.rows[0].snapshotFingerprint)).toMatchObject({ success: true });
      const after = await state();
      expect(after.collisions.find((collision) => collision.id === row.id)?.status).toBe(status);
      expect(after.collisions.find((collision) => collision.id === rows[1 - index].id)).toEqual(rows[1 - index]);
      expect(after.links).toHaveLength(name === 'accept' ? 1 : 0);
      if (name === 'accept') expect(after.links[0].eventId).toBe(event.id);
      else expect(after.contacts).toEqual(before.contacts);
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
        const data = { [field]: Array.isArray(value) ? [...value, 'changed'] : `${value ?? ''}changed` };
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
        const result = await decide(events[0].slug, row.id, listed.rows[0].snapshotFingerprint);
        expect(result).toEqual({ success: false, error: interval === 'after-read'
          ? 'Collision was resolved or changed by someone else just now — refresh and try again.'
          : "This collision's details changed since you loaded it — refresh and try again." });
        expect(await state()).toEqual(before!);
        await writer.$disconnect();
        vi.restoreAllMocks();
      }
    }
  }, 60_000);
});
