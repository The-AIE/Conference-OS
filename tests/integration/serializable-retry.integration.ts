/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
import { withSerializableRetry } from '@/lib/prisma-retry';
import { awardKarma } from '@/lib/karma';
import { recordActivity } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';

describeWithPostgres('bounded Serializable retries (#429)', (getDb) => {
  it('retries a real concurrent write conflict with no lost update and one effect per commit', async () => {
    const db = getDb();
    state.client = db.client;
    const row = await db.client.newsletterSubscriber.create({
      data: { email: `retry-${randomUUID()}@example.com`, source: '0' },
    });
    let arrivals = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const timer = setTimeout(release, 5_000);
    const attempts = [0, 0];
    const effects = [0, 0];
    const waits: number[] = [];
    const conflicts: string[] = [];
    const transaction = db.client.$transaction.bind(db.client);
    const observed = vi.spyOn(db.client, '$transaction').mockImplementation((async (...args: Parameters<typeof transaction>) => {
      try { return await transaction(...args); } catch (error) {
        expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        conflicts.push((error as Prisma.PrismaClientKnownRequestError).code);
        throw error;
      }
    }) as typeof transaction);
    const random = vi.spyOn(Math, 'random').mockReturnValue(25 / 26);
    const setTimer = globalThis.setTimeout;
    const sleep = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimer>) => {
      if (args[1] === 50) waits.push(50);
      return setTimer(...args);
    }) as typeof setTimer);
    try {
      const results = await Promise.all([0, 1].map(async worker => {
        const result = await withSerializableRetry(async tx => {
          attempts[worker]++;
          const prior = await tx.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } });
          if (attempts[worker] === 1) {
            arrivals++;
            if (arrivals === 2) release();
            await barrier;
            expect(arrivals).toBe(2);
          }
          const updated = await tx.newsletterSubscriber.update({
            where: { id: row.id }, data: { source: String(Number(prior.source) + 1) },
          });
          return updated.source;
        }, { timeout: 10_000, maxWait: 5_000 });
        effects[worker]++;
        return result;
      }));
      expect(results.sort()).toEqual(['1', '2']);
      expect(attempts.sort()).toEqual([1, 2]);
      expect(conflicts).toEqual(['P2034']);
      expect(waits).toEqual([50]);
      expect(effects).toEqual([1, 1]);
      expect((await db.client.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } })).source).toBe('2');
    } finally {
      observed.mockRestore();
      random.mockRestore();
      sleep.mockRestore();
      clearTimeout(timer);
      release();
    }
  });


  it('transactional activity duplicates surface P2002 and roll back instead of continuing to 25P02', async () => {
    const db = getDb().client;
    state.client = db;
    const event = await db.event.create({ data: { name: 'Activity rollback', slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    const input = { eventId: event.id, name: ACTIVITY_EVENT_NAMES.checkInCompleted, summary: 'Checked in', idempotencyKey: 'same-row' };
    expect(await recordActivity(input)).toMatchObject({ ok: true, created: true });
    let continued = false;
    let attempts = 0;
    const transaction = withSerializableRetry(async tx => {
      attempts++;
      await tx.event.update({ where: { id: event.id }, data: { name: 'Must roll back' } });
      await recordActivity(input, tx, { transactional: true });
      continued = true;
      await tx.event.count();
    });
    await expect(transaction).rejects.toMatchObject({ code: 'P2002' });
    expect(attempts).toBe(1);
    expect(continued).toBe(false);
    expect((await db.event.findUniqueOrThrow({ where: { id: event.id } })).name).toBe('Activity rollback');
    expect(await db.domainEvent.count({ where: { eventId: event.id } })).toBe(1);
  });
  it('one-time karma collisions stop the callback and roll back earlier writes', async () => {
    const db = getDb().client;
    state.client = db;
    const key = `retry-${randomUUID()}`;
    await db.karmaActivity.create({ data: { key, label: 'Fictional award', points: 5, isActive: true, isOneTime: true } });
    await awardKarma('fictional-referrer', key);
    const event = await db.event.create({ data: { name: 'Before karma', slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    let continued = false;
    let attempts = 0;
    const result = withSerializableRetry(async tx => {
      attempts++;
      await tx.event.update({ where: { id: event.id }, data: { name: 'Must roll back' } });
      // Force the historical pre-check to miss; the real unique index remains the arbiter.
      const read = vi.spyOn(tx.karmaLedgerEntry, 'findFirst').mockResolvedValueOnce(null);
      try { await awardKarma('fictional-referrer', key, {}, tx); } finally { read.mockRestore(); }
      continued = true;
      await tx.event.count();
    });
    await expect(result).rejects.toMatchObject({ code: 'P2002' });
    expect(attempts).toBe(1);
    expect(continued).toBe(false);
    expect((await db.event.findUniqueOrThrow({ where: { id: event.id } })).name).toBe('Before karma');
    expect(await db.karmaLedgerEntry.count({ where: { activityKey: key } })).toBe(1);
  });
}, {
  // pg_ctl stops only this cluster, using its recorded postmaster PID.
  runChild: createSetsidPostgresRunner(),
});
