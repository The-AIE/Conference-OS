/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
import { withSerializableRetry } from '@/lib/prisma-retry';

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
    const clients = [db.newClient(), db.newClient()];
    try {
      const results = await Promise.all(clients.map(async (client, worker) => {
        const transaction = client.$transaction.bind(client);
        // Observe the adapter's real error; never translate it into a synthetic P2034.
        const observedClient = { $transaction: async (...args: Parameters<typeof transaction>) => {
          try { return await transaction(...args); } catch (error) {
            expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
            conflicts.push((error as Prisma.PrismaClientKnownRequestError).code);
            throw error;
          }
        } } as Pick<typeof client, '$transaction'>;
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
        }, { client: observedClient, timeout: 10_000, maxWait: 5_000,
          jitter: () => 25, sleep: async ms => { waits.push(ms); } });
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
      clearTimeout(timer);
      release();
    }
  });
});
