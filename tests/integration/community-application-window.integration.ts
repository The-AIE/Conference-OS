/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({ db: undefined as unknown, send: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/rate-limit', () => ({ assertPublicActionRateLimit: async () => ({ ok: true }) }));
vi.mock('@/lib/resend', () => ({ sendEmail: state.send }));
import { submitCommunityPartnerApplication as submit } from '@/app/(public)/events/[eventSlug]/community-partners/apply/actions';

function lockUnavailable(error: unknown) {
  const text = error instanceof Error ? `${error.message} ${String(error)}` : String(error);
  return /55P03|could not obtain lock/i.test(text);
}

describeWithPostgres('partner intake eligibility at commit (#884)', getDb => {
  const input = () => ({
    retryKey: randomUUID(), groupName: 'Fixture',
    organizers: [{ name: 'One', email: 'one@example.org' }, { name: 'Two', email: 'two@example.org' }],
  });
  async function fixture() {
    state.send.mockReset().mockResolvedValue({ success: true });
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Fixture', startDate: new Date(), endDate: new Date(Date.now() + 86400000),
      status: 'PUBLISHED', visibility: null, demoMode: null,
    } });
    return { db, event };
  }

  for (const [label, update] of [
    ['draft', { status: 'DRAFT' }], ['private', { visibility: 'PRIVATE' }],
    ['demo', { demoMode: true }], ['moved', { slug: randomUUID() }],
  ] as const) {
    it('rejects a route made ' + label + ' after the demo-guard read', async () => {
      const { db, event } = await fixture();
      let changed = false;
      state.db = db.$extends({ query: { event: { async findUnique({ args, query }) {
        const result = await query(args);
        if (!changed && args.where.id === event.id && args.select?.demoMode) {
          changed = true;
          await db.event.update({ where: { id: event.id }, data: update });
        }
        return result;
      } } } });
      const result = await submit(event.slug, input(), '');
      expect(changed).toBe(true);
      expect(result).toEqual({ success: false, error: 'Applications are closed for this event.' });
      expect(await db.communityPartnerApplication.count({ where: { eventId: event.id } })).toBe(0);
      expect(state.send).not.toHaveBeenCalled();
    });
  }

  it('holds the event row until the application and organizers commit', async () => {
    const { db, event } = await fixture();
    let refused = false;
    state.db = db.$extends({ query: { communityPartnerApplication: {
      async createManyAndReturn({ args, query }) {
        const rival = getDb().newClient();
        try {
          await rival.$queryRaw`SELECT id FROM "Event" WHERE id = ${event.id} FOR NO KEY UPDATE NOWAIT`;
        } catch (error) {
          if (!lockUnavailable(error)) throw error;
          refused = true;
        } finally {
          await rival.$disconnect();
        }
        return query(args);
      },
    } } });
    expect(await submit(event.slug, input(), '')).toEqual({ success: true });
    expect(refused).toBe(true);
    expect(state.send).toHaveBeenCalledTimes(1);
    await db.event.update({ where: { id: event.id }, data: { demoMode: true } });
    expect((await submit(event.slug, input(), '')).success).toBe(false);
    expect(await db.communityPartnerApplication.count({ where: { eventId: event.id } })).toBe(1);
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it('accepts a published public event with legacy null visibility and demo flags', async () => {
    const { db, event } = await fixture();
    state.db = db;
    const data = input();
    const counts: number[] = [];
    state.send.mockImplementation(async () => {
      counts.push(await db.communityPartnerApplication.count({ where: { eventId: event.id, status: 'PENDING' } }));
      throw new Error('isolated receipt failure');
    });
    expect(await submit(event.slug, data, '')).toEqual({ success: true });
    expect(await submit(event.slug, { ...data, groupName: 'Different' }, '')).toEqual({ success: true });
    expect(counts).toEqual([1]);
    expect(state.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'one@example.org' }));
    const rows = await db.communityPartnerApplication.findMany({
      where: { eventId: event.id }, include: { organizers: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ groupName: 'Fixture', eventSponsorId: null });
    expect(rows[0].organizers).toHaveLength(2);
  });
});
