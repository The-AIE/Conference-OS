/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: a Session-lock waiter must not pin the only pooled connection while it
 * waits. The proof is a third checkout on that pool, not a timer.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { PRESENTER_CONFIRMATION_REQUIRED } from '@/lib/session-publish-guard';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));

import { runSessionLockWaiter, SESSION_LOCK_ACQUIRED_TX } from '@/lib/session-lock-tx';
import { toggleSessionPublishedWithConfirmation } from '@/lib/session-publish-guard';

const POOL_MAX = 1;
const CHECKOUT_TIMEOUT_MS = 5_000;

describeWithPostgres('Session-lock waiter releases the only pooled connection (#819)', getDb => {
  it('lets a third checkout succeed while the row lock is held, then refuses a withdrawn publish', async () => {
    const harness = getDb().client;
    const databaseUrl = getDb().databaseUrl;
    const eventStart = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    const event = await harness.event.create({ data: {
      name: 'Lock waiter pool proof',
      slug: randomUUID(),
      startDate: eventStart,
      endDate: new Date(eventStart.getTime() + 24 * 60 * 60 * 1000),
    } });
    const session = await harness.session.create({ data: {
      eventId: event.id,
      title: 'Fixture session',
      speakerName: 'Ada Lovelace',
      sessionType: 'TALK',
      isPublished: false,
      startTime: eventStart,
      endTime: new Date(eventStart.getTime() + 60 * 60 * 1000),
    } });
    const submission = await harness.cfpSubmission.create({ data: {
      eventId: event.id,
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: `ada-${randomUUID()}@example.invalid`,
      bio: 'Fixture',
      talkTitle: 'Fixture talk',
      talkAbstract: 'Fixture',
      talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS',
      status: 'CONFIRMED',
      sessionId: session.id,
    } });

    const pool = new pg.Pool({
      connectionString: databaseUrl,
      max: POOL_MAX,
      connectionTimeoutMillis: CHECKOUT_TIMEOUT_MS,
      ssl: false,
    });
    expect(pool.options.max).toBe(POOL_MAX);
    expect(pool.options.connectionTimeoutMillis).toBe(CHECKOUT_TIMEOUT_MS);
    // The adapter and this file resolve two copies of @types/pg. The runtime
    // Pool is the one package, and the waiter and the third checkout share it.
    const waiterClient = new PrismaClient({
      adapter: new PrismaPg(pool as unknown as ConstructorParameters<typeof PrismaPg>[0]),
    });
    state.client = waiterClient;

    const holder = new pg.Client({ connectionString: databaseUrl, ssl: false });
    await holder.connect();
    let third: pg.PoolClient | undefined;
    let waiter: Promise<unknown> | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT "id" FROM "Session" WHERE "id" = $1 FOR UPDATE', [session.id]);
      const holderPid = Number((await holder.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid);
      expect(Number.isInteger(holderPid)).toBe(true);

      waiter = toggleSessionPublishedWithConfirmation(session.id, false);
      await waitForBlockedSessionLock(harness);

      const checkoutStarted = Date.now();
      third = await pool.connect();
      expect(Date.now() - checkoutStarted).toBeLessThan(CHECKOUT_TIMEOUT_MS);
      const probe = await third.query('SELECT 1 AS ready');
      expect(probe.rows).toEqual([{ ready: 1 }]);

      const holderState = await harness.$queryRaw<{ state: string }[]>`
        SELECT state FROM pg_stat_activity WHERE pid = ${holderPid}`;
      expect(holderState.map((row) => row.state)).toContain('idle in transaction');

      await holder.query(
        'UPDATE "CfpSubmission" SET status = $1::"CfpStatus" WHERE id = $2',
        ['WITHDRAWN', submission.id],
      );
      await holder.query('COMMIT');
      third.release();
      third = undefined;

      await expect(waiter).resolves.toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
      expect((await harness.session.findUniqueOrThrow({ where: { id: session.id } })).isPublished).toBe(false);
      expect((await harness.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } })).status).toBe('WITHDRAWN');
    } finally {
      third?.release();
      await holder.query('ROLLBACK').catch(() => undefined);
      await waiter?.catch(() => undefined);
      await holder.end().catch(() => undefined);
      await waiterClient.$disconnect().catch(() => undefined);
      await pool.end().catch(() => undefined);
      state.client = undefined;
    }
  }, 30_000);

  it('commits one Session-lock callback that outlasts the 2.5s attempt budget', async () => {
    const harness = getDb().client;
    const eventStart = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    const event = await harness.event.create({ data: {
      name: 'Acquired lock duration proof',
      slug: randomUUID(),
      startDate: eventStart,
      endDate: new Date(eventStart.getTime() + 24 * 60 * 60 * 1000),
    } });
    const session = await harness.session.create({ data: {
      eventId: event.id,
      title: 'Duration fixture',
      speakerName: 'Ada Lovelace',
      sessionType: 'TALK',
      isPublished: false,
      startTime: eventStart,
      endTime: new Date(eventStart.getTime() + 60 * 60 * 1000),
    } });
    state.client = harness;
    let calls = 0;
    let heldMs = 0;
    const run = runSessionLockWaiter(async (tx) => {
      calls += 1;
      await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${session.id} FOR UPDATE`;
      const started = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 3_200));
      heldMs = Date.now() - started;
      await tx.session.update({ where: { id: session.id }, data: { title: 'held-lock-committed' } });
      return 'committed' as const;
    }).then(
      (value) => ({ kind: 'done' as const, value }),
      (error: unknown) => ({ kind: 'failed' as const, error }),
    );
    try {
      const outcome = await Promise.race([
        run,
        new Promise<{ kind: 'pending' }>((resolve) => setTimeout(() => resolve({ kind: 'pending' }), 12_000)),
      ]);
      expect(calls).toBe(1);
      expect(outcome).toEqual({ kind: 'done', value: 'committed' });
      expect(heldMs).toBeGreaterThan(2_500);
      expect(heldMs).toBeLessThan(SESSION_LOCK_ACQUIRED_TX.timeout);
      expect((await harness.session.findUniqueOrThrow({ where: { id: session.id } })).title).toBe('held-lock-committed');
    } finally {
      state.client = undefined;
    }
  }, 20_000);
}, { runChild: createSetsidPostgresRunner() });

async function waitForBlockedSessionLock(db: PrismaClient): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const rows = await db.$queryRaw<{ query: string }[]>`
      SELECT query FROM pg_stat_activity
      WHERE pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND state = 'active'`;
    if (rows.some((row) => /FOR UPDATE/i.test(row.query) && /"Session"/i.test(row.query))) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waiter did not block on the Session row lock');
}
