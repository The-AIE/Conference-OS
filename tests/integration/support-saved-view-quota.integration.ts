/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: vi.fn() }) }));
import { requireEventPermission } from '@/lib/event-permission';
import { revalidatePath } from 'next/cache';
import { saveSupportViewAction } from '../../src/app/(admin)/organizer/events/[slug]/support/actions/views';

describeWithPostgres('saved-view quota PostgreSQL (#474)', (getDb) => {
  async function race(owners: [string, string]) {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: 'Saved-view quota proof', slug: randomUUID(),
      startDate: new Date(), endDate: new Date(),
    } });
    await db.supportSavedView.createMany({ data: [...new Set(owners)].flatMap(ownerClerkId =>
      Array.from({ length: 24 }, (_, index) => ({
        eventId: event.id, ownerClerkId, name: `Existing ${index}`,
        filtersJson: {}, sortJson: {},
      })),
    ) });

    // Release both first count reads together. This creates overlap, never a mutex.
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const firstCounts: number[] = [];
    const timer = setTimeout(release, 3_000);
    const client = db.$extends({ query: { supportSavedView: {
      async count({ args, query }) {
        const count = await query(args);
        if (typeof count !== 'number') throw new Error('Quota count must be scalar');
        if (firstCounts.length < 2) {
          firstCounts.push(count);
          if (firstCounts.length === 2) release();
          await barrier;
          expect(firstCounts).toEqual([24, 24]);
        }
        return count;
      },
    } } });
    state.client = client;
    vi.mocked(requireEventPermission).mockReset()
      .mockResolvedValueOnce(owners[0]).mockResolvedValueOnce(owners[1]);
    vi.mocked(revalidatePath).mockClear();
    try {
      const results = await Promise.all(owners.map((_, index) => saveSupportViewAction(event.slug, {
        name: `Concurrent ${index}`, filtersJson: {}, sortJson: {},
      })));
      expect(firstCounts).toEqual([24, 24]);
      return { results, eventId: event.id };
    } finally {
      clearTimeout(timer);
      release();
    }
  }

  it('474-AC1: concurrent creates at 24 commit exactly one view and preserve the quota rejection', async () => {
    const owner = 'quota-owner';
    const { results, eventId } = await race([owner, owner]);
    expect(await getDb().client.supportSavedView.count({ where: { eventId, ownerClerkId: owner } })).toBe(25);
    expect(results.filter(result => result.success)).toHaveLength(1);
    expect(results.filter(result => !result.success)).toEqual([
      { success: false, error: 'Limit of 25 saved views per event reached' },
    ]);
    expect(revalidatePath).toHaveBeenCalledTimes(3);
    const saved = await getDb().client.supportSavedView.findFirstOrThrow({
      where: { eventId, name: { startsWith: 'Concurrent ' } },
    });
    expect(await getDb().client.auditLog.findMany({ where: { action: 'support.saved_view.create' } })).toEqual([
      expect.objectContaining({ actorType: 'HUMAN', actorId: owner, entityType: 'SupportSavedView',
        entityId: saved.id, diff: { eventId, shared: false } }),
    ]);
  });

  it('474-AC2: different owners at 24 both succeed and each independently ends at 25', async () => {
    const owners: [string, string] = ['quota-owner-a', 'quota-owner-b'];
    const { results, eventId } = await race(owners);
    expect(results).toEqual([expect.objectContaining({ success: true }), expect.objectContaining({ success: true })]);
    for (let index = 0; index < owners.length; index++) {
      const rows = await getDb().client.supportSavedView.findMany({ where: { eventId, ownerClerkId: owners[index] } });
      expect(rows).toHaveLength(25);
      expect(rows.filter(row => row.name === `Concurrent ${index}`)).toHaveLength(1);
      expect(rows.some(row => row.name === `Concurrent ${1 - index}`)).toBe(false);
      const saved = rows.find(row => row.name === `Concurrent ${index}`)!;
      expect(await getDb().client.auditLog.findMany({ where: { entityId: saved.id } })).toEqual([
        expect.objectContaining({ actorType: 'HUMAN', actorId: owners[index], action: 'support.saved_view.create',
          entityType: 'SupportSavedView', diff: { eventId, shared: false } }),
      ]);
    }
    expect(revalidatePath).toHaveBeenCalledTimes(6);
  });

  it('rolls back both real rows when the required audit fails after insertion', async () => {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: 'Audit rollback proof', slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    let auditId: string | undefined;
    state.client = db.$extends({ query: { auditLog: {
      async create({ args, query }) {
        const audit = await query(args);
        auditId = audit.id;
        throw new Error('private audit database diagnostic');
      },
    } } });
    vi.mocked(requireEventPermission).mockReset().mockResolvedValue('quota-audit-owner');
    vi.mocked(revalidatePath).mockClear();
    expect(await saveSupportViewAction(event.slug, { name: 'Must roll back', filtersJson: {}, sortJson: {} }))
      .toEqual({ success: false, error: 'Failed to save view' });
    expect(auditId).toEqual(expect.any(String));
    expect(await db.supportSavedView.count({ where: { eventId: event.id } })).toBe(0);
    expect(await db.auditLog.findUnique({ where: { id: auditId! } })).toBeNull();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
}, { runChild: createSetsidPostgresRunner() });
