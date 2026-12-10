/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync } from 'node:child_process';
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
import { acceptCrmContactCollision, rejectCrmContactCollision, skipCrmContactCollision } from '@/lib/crm/contact-spine';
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
    await db.sponsor.deleteMany();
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
      expect(JSON.stringify(listed)).not.toContain(event.id);
      expect(listed.rows[0].snapshotFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
      for (const value of [rows[index].incomingEmail, rows[index].incomingPhone,
        rows[index].incomingFirstName, rows[index].incomingLastName,
        rows[index].existingFirstName, rows[index].existingLastName]) {
        expect(listed.rows[0].snapshotFingerprint).not.toContain(value);
      }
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

  it.each(decisions)('canonicalizes sets for %s freshness while retaining an exact atomic database claim', async (_name, decide, status) => {
    for (const field of ['incomingTags', 'incomingRoleHints'] as const) {
      for (const interval of ['after-list', 'after-read']) {
        const [baseline] = await fixture();
        const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { [field]: ['z', 'a'] } });
        const listed = await listCrmContactCollisionsAction(events[0].slug);
        if (!listed.success) throw new Error('listing failed');
        const writer = getDb().newClient();
        let before: Awaited<ReturnType<typeof state>>;
        try {
          const data = { [field]: ['a', 'z'] };
          if (interval === 'after-list') {
            await writer.crmContactCollision.update({ where: { id: row.id }, data });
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
          const result = await decide(events[0].slug, row.id, listed.rows[0].snapshotFingerprint);
          if (interval === 'after-list') {
            expect(result).toMatchObject({ success: true });
            expect((await state()).collisions.find((entry) => entry.id === row.id)?.status).toBe(status);
          } else {
            expect(result).toEqual({ success: false, error: 'Collision was resolved or changed by someone else just now — refresh and try again.' });
            expect(await state()).toEqual(before!);
          }
        } finally {
          await writer.$disconnect();
          vi.restoreAllMocks();
        }
      }
    }
  });

  it.each(decisions)('refuses cross-organization %s and concurrent organization reassignment without writes', async (_name, decide) => {
    for (const interval of ['before-list', 'after-read']) {
      const [row] = await fixture();
      const writer = getDb().newClient();
      let before: Awaited<ReturnType<typeof state>>;
      try {
        if (interval === 'before-list') {
          await writer.crmContactCollision.update({ where: { id: row.id }, data: { organizationId: otherOrganizationId } });
          before = await state();
          expect(await listCrmContactCollisionsAction(events[0].slug))
            .toEqual({ success: true, rows: [], truncated: false });
        } else {
          const read = db.crmContactCollision.findUnique.bind(db.crmContactCollision);
          const reader: {
            findUnique: (args: Prisma.CrmContactCollisionFindUniqueArgs) => Promise<CrmContactCollision | null>;
          } = db.crmContactCollision;
          vi.spyOn(reader, 'findUnique').mockImplementationOnce(async (args) => {
            const snapshot = await read(args);
            await writer.crmContactCollision.update({ where: { id: row.id }, data: { organizationId: otherOrganizationId } });
            before = await state();
            return snapshot;
          });
        }
        expect(await decide(events[0].slug, row.id, crmCollisionSnapshotFingerprint(row)))
          .toEqual({ success: false, error: interval === 'before-list' ? 'Collision not found'
            : 'Collision was resolved or changed by someone else just now — refresh and try again.' });
        expect(await state()).toEqual(before!);
      } finally {
        await writer.$disconnect();
        vi.restoreAllMocks();
      }
    }
  });

  async function backfillFixture() {
    await fixture();
    await db.crmContactCollision.deleteMany();
    await db.sponsor.create({ data: {
      companyName: 'Backfill sponsor', contactName: 'Charles Babbage', contactEmail: 'snapshot@example.invalid',
    } });
    // Execute the supported producer against this disposable database. Do not print its PII output.
    execFileSync(process.execPath, ['scripts/backfill-crm-contacts.mjs', '--apply'], {
      cwd: process.cwd(), stdio: 'pipe',
      env: { NODE_ENV: 'test', PATH: process.env.PATH, DATABASE_URL: getDb().databaseUrl },
    });
    const rows = await db.crmContactCollision.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'backfill', sourceLabel: 'sponsor',
      incomingSubjectKind: 'SPONSOR_CONTACT', incomingEventId: null, organizationId });
    return rows[0];
  }

  // Main at 03483979 lists organization-wide collisions behind requireEventPermission,
  // which delegates to requireAdmin. Preserve that eventless surface and real guard (#693).
  it.each(decisions)('preserves main eventless backfill listing and %s from either event for admins', async (name, decide, status) => {
    for (const event of events) {
      const row = await backfillFixture();
      const before = await state();
      const listed = await listCrmContactCollisionsAction(event.slug);
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('listing failed');
      expect(listed.rows.map((entry) => entry.id)).toEqual([row.id]);
      expect(await decide(event.slug, row.id, listed.rows[0].snapshotFingerprint)).toMatchObject({ success: true });
      const after = await state();
      expect(after.collisions[0]).toMatchObject({ status, incomingEventId: null, resolvedByUserId: 'reviewer' });
      expect(after.links).toEqual(before.links);
      if (name === 'accept') expect(after.contacts[0]).toMatchObject({ companyName: 'Backfill sponsor' });
      else expect(after.contacts).toEqual(before.contacts);
    }
  });

  it.each(decisions)('returns identical not-found for cross-event %s regardless of state or fingerprint', async (_name, decide) => {
    const [row] = await fixture();
    for (const status of ['open', 'accepted', 'rejected', 'skipped']) {
      await db.crmContactCollision.update({ where: { id: row.id }, data: { status } });
      for (const fingerprint of [crmCollisionSnapshotFingerprint(row), 'stale']) {
        const before = await state();
        expect(await decide(events[1].slug, row.id, fingerprint))
          .toEqual({ success: false, error: 'Collision not found' });
        expect(await state()).toEqual(before);
      }
    }
    expect(await decide(events[1].slug, 'missing', 'stale'))
      .toEqual({ success: false, error: 'Collision not found' });
  });

  it.each([null, 'attendee', 'speaker', 'sponsor', 'reviewer', 'promoter', 'checkin', 'unknown'])('denies role %s through the real guard for listing and every eventless decision', async (role) => {
    const baseline = await backfillFixture();
    seam.role = role;
    for (const incomingEventId of [null, events[0].id]) {
      const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { incomingEventId } });
      const before = await state();
      expect(await listCrmContactCollisionsAction(events[0].slug)).toMatchObject({ success: false });
      for (const [, decide] of decisions) {
        expect(await decide(events[0].slug, row.id, crmCollisionSnapshotFingerprint(row))).toMatchObject({ success: false });
        expect(await state()).toEqual(before);
      }
    }
  });

  const serviceDecisions = [
    ['accept', acceptCrmContactCollision, 'accepted'],
    ['reject', rejectCrmContactCollision, 'rejected'],
    ['skip', skipCrmContactCollision, 'skipped'],
  ] as const;

  it.each(['open', 'skipped'])('keeps main-supported deleted-event %s rows reviewable without changing their scope', async (initialStatus) => {
    const [baseline] = await fixture();
    const deleted = await db.event.create({ data: {
      name: 'Deleted collision event', slug: 'deleted-collision-event',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-01-02'),
    } });
    const row = await db.crmContactCollision.update({ where: { id: baseline.id },
      data: { incomingEventId: deleted.id, status: initialStatus } });
    await db.event.delete({ where: { id: deleted.id } });
    for (const event of events) {
      const listed = await listCrmContactCollisionsAction(event.slug);
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('listing failed');
      const reviewed = listed.rows.find((entry) => entry.id === row.id);
      expect(reviewed).toBeDefined();
      expect(JSON.stringify(reviewed)).not.toContain(deleted.id);
      expect(reviewed?.snapshotFingerprint).toBe(crmCollisionSnapshotFingerprint(row));
    }
    for (const [name, decide, status] of serviceDecisions) {
      await db.crmContactCollision.update({ where: { id: row.id }, data: row });
      const before = await state();
      const input = { organizationId, eventId: events[0].id, collisionId: row.id,
        resolvedByUserId: 'reviewer', expectedSnapshotFingerprint: crmCollisionSnapshotFingerprint(row) };
      // Explicit eventless scope must never absorb a deleted event's non-null identifier.
      expect(await decide({ ...input, eventId: null })).toEqual({ ok: false, error: 'Collision not found' });
      expect(await decide({ ...input, organizationId: otherOrganizationId })).toEqual({ ok: false, error: 'Collision not found' });
      expect(await decide({ ...input, expectedSnapshotFingerprint: 'stale' })).toEqual({ ok: false, error: 'Collision not found' });
      expect(await state()).toEqual(before);
      if (name === 'accept') {
        // Main cannot recreate an event FK after deletion; preserve its rollback, not a new lifecycle.
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(await acceptCrmContactCollisionAction(events[0].slug, row.id, input.expectedSnapshotFingerprint))
          .toEqual({ success: false, error: 'Accept failed' });
        expect(logged).toHaveBeenCalledTimes(1);
        const diagnostic = JSON.parse(String(logged.mock.calls[0][0]));
        expect(Object.keys(diagnostic).sort()).toEqual(['env', 'level', 'message', 'scope', 'service', 'time']);
        expect(diagnostic.message).toBe('acceptCrmContactCollisionAction failed');
        logged.mockRestore();
        expect(await state()).toEqual(before);
      } else {
        expect(await decide(input)).toEqual({ ok: true });
        const after = await state();
        expect(after.collisions.find((entry) => entry.id === row.id)).toMatchObject({ status, incomingEventId: deleted.id });
        expect(after.contacts).toEqual(before.contacts);
        expect(after.links).toEqual(before.links);
      }
    }
    for (const [, decide, status] of decisions.slice(1)) {
      await db.crmContactCollision.update({ where: { id: row.id }, data: row });
      expect(await decide(events[1].slug, row.id, crmCollisionSnapshotFingerprint(row))).toMatchObject({ success: true });
      expect(await db.crmContactCollision.findUnique({ where: { id: row.id } }))
        .toMatchObject({ status, incomingEventId: deleted.id });
    }
  });

  it('keeps event owners without site-admin authority out of backfill and deleted-event review', async () => {
    const [baseline] = await fixture();
    const member = await db.eventMember.create({ data: { eventId: events[0].id,
      userId: 'reviewer', email: 'reviewer@example.invalid', role: 'OWNER' } });
    try {
      seam.role = 'organizer';
      for (const incomingEventId of [null, 'deleted-event']) {
        const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: { incomingEventId } });
        const before = await state();
        expect(await listCrmContactCollisionsAction(events[0].slug)).toEqual({ success: false, error: 'Failed to load collisions' });
        for (const [name, decide] of decisions) {
          expect(await decide(events[0].slug, row.id, crmCollisionSnapshotFingerprint(row)))
            .toEqual({ success: false, error: { accept: 'Accept failed', reject: 'Reject failed', skip: 'Skip failed' }[name] });
          expect(await state()).toEqual(before);
        }
      }
    } finally { await db.eventMember.delete({ where: { id: member.id } }); }
  });
  it.each(serviceDecisions)('requires explicit %s scope and rejects cross-event states before freshness inspection', async (_name, decide) => {
    const [row] = await fixture();
    for (const status of ['open', 'skipped', 'accepted', 'rejected']) {
      await db.crmContactCollision.update({ where: { id: row.id }, data: { status } });
      for (const expectedSnapshotFingerprint of [crmCollisionSnapshotFingerprint(row), 'stale']) {
        for (const eventId of [undefined, null, events[1].id]) {
          const before = await state();
          expect(await decide({ organizationId, eventId, collisionId: row.id,
            resolvedByUserId: 'reviewer', expectedSnapshotFingerprint } as never))
            .toEqual({ ok: false, error: 'Collision not found' });
          expect(await state()).toEqual(before);
        }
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

  it.each(serviceDecisions)('applies internal eventless %s to a production backfill snapshot', async (name, decide, status) => {
    const row = await backfillFixture();
    const before = await state();
    expect(await decide({ organizationId, eventId: null, collisionId: row.id, resolvedByUserId: 'reviewer', expectedSnapshotFingerprint: crmCollisionSnapshotFingerprint(row) }))
      .toMatchObject({ ok: true });
    const after = await state();
    expect(after.collisions[0]).toMatchObject({ status, resolvedByUserId: 'reviewer', resolvedAt: expect.any(Date) });
    expect(after.links).toEqual(before.links); // Backfill already attached the sponsor link.
    if (name === 'accept') expect(after.contacts[0]).toMatchObject({ firstName: 'Ada', companyName: 'Backfill sponsor' });
    else expect(after.contacts).toEqual(before.contacts);
  });

  it.each(serviceDecisions)('refuses every stale or concurrent eventless %s snapshot and organization change', async (_name, decide) => {
    const baseline = await backfillFixture();
    for (const field of [...CRM_COLLISION_SNAPSHOT_FIELDS, 'organizationId'] as const) {
      for (const interval of ['after-list', 'after-read']) {
        // Reuse the real backfill payload while resetting only the changed field between cases.
        const row = await db.crmContactCollision.update({ where: { id: baseline.id }, data: baseline });
        const value = row[field];
        const data = { [field]: field === 'organizationId' ? otherOrganizationId
          : Array.isArray(value) ? [...value, 'changed'] : `${value ?? ''}changed` };
        const writer = getDb().newClient();
        let before: Awaited<ReturnType<typeof state>>;
        try {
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
          expect(await decide({ organizationId, eventId: null, collisionId: row.id, resolvedByUserId: 'reviewer', expectedSnapshotFingerprint: crmCollisionSnapshotFingerprint(row) }))
            .toMatchObject({ ok: false });
          expect(await state()).toEqual(before!);
        } finally {
          await writer.$disconnect();
          vi.restoreAllMocks();
        }
      }
    }
  }, 60_000);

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
          : field === 'incomingEventId' ? 'Collision not found'
          : "This collision's details changed since you loaded it — refresh and try again." });
        expect(await state()).toEqual(before!);
        await writer.$disconnect();
        vi.restoreAllMocks();
      }
    }
  }, 60_000);
}, { runChild: createSetsidPostgresRunner() });
