/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1601 Queue-level auto-priority ("defaultPriority"): provisioning wiring
 * (ensureDefaultSupportQueues writes it) and new-case resolution wiring
 * (getNewCasePriorityForQueue reads it, falling back to NORMAL). These are
 * the two DB-touching halves of the owner decision "Sponsors queue's
 * defaultPriority = HIGH" — the pure fallback itself is covered by
 * `applyQueueDefaultPriority` in support-workflows.test.ts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { supportQueue } = vi.hoisted(() => ({
  supportQueue: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: { supportQueue },
}));

import {
  ensureDefaultSupportQueues,
  getNewCasePriorityForQueue,
} from '@/lib/support/queues';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('#1601 ensureDefaultSupportQueues seeds queue-level defaultPriority', () => {
  it('creates the Sponsors queue with defaultPriority HIGH and every other queue with null', async () => {
    supportQueue.findUnique.mockResolvedValue(null); // no queue exists yet
    supportQueue.create.mockImplementation(({ data }: { data: { slug: string } }) =>
      Promise.resolve({ id: `id-${data.slug}`, slug: data.slug })
    );

    const result = await ensureDefaultSupportQueues('event-1');

    expect(result.created).toBe(5);
    const calls = supportQueue.create.mock.calls as Array<
      [{ data: { slug: string; defaultPriority: string | null } }]
    >;
    const bySlug = Object.fromEntries(
      calls.map(([{ data }]) => [data.slug, data.defaultPriority])
    );
    expect(bySlug).toEqual({
      sponsors: 'HIGH',
      tickets: null,
      partners: null,
      general: null,
      speakers: null,
    });
  });

  it('leaves an already-correct existing queue untouched (no spurious update)', async () => {
    supportQueue.findUnique.mockResolvedValue({
      id: 'existing-sponsors',
      slug: 'sponsors',
      defaultPriority: 'HIGH',
    });

    const result = await ensureDefaultSupportQueues('event-1');

    expect(result.created).toBe(0);
    expect(supportQueue.create).not.toHaveBeenCalled();
    expect(supportQueue.updateMany).not.toHaveBeenCalled();
  });

  it('preserves an organizer-selected explicit NORMAL on Sponsors', async () => {
    supportQueue.findUnique.mockImplementation(
      ({ where }: { where: { eventId_slug: { slug: string } } }) =>
        Promise.resolve({
          id: `existing-${where.eventId_slug.slug}`,
          slug: where.eventId_slug.slug,
          defaultPriority:
            where.eventId_slug.slug === 'sponsors' ? 'NORMAL' : null,
        }),
    );

    const result = await ensureDefaultSupportQueues('event-1');

    expect(result.created).toBe(0);
    expect(supportQueue.create).not.toHaveBeenCalled();
    expect(supportQueue.updateMany).not.toHaveBeenCalled();
  });

  it('#1601 self-heals a NULL Sponsors default on an existing queue (deploy/rollback race)', async () => {
    // Regression for the rollout-window gap: an older app instance (still
    // serving mid-deploy, or restored during a rollback) can create the
    // Sponsors queue with its pre-#1601 `create` call, which never set
    // defaultPriority — leaving it NULL even after the migration's one-time
    // backfill already ran. The very next ensureDefaultSupportQueues call
    // (every inbound email, plus the organizer "ensure defaults" action)
    // must self-heal it rather than leaving it stuck at NORMAL forever.
    supportQueue.findUnique.mockImplementation(
      ({ where }: { where: { eventId_slug: { slug: string } } }) =>
        Promise.resolve(
          where.eventId_slug.slug === 'sponsors'
            ? { id: 'existing-sponsors', slug: 'sponsors', defaultPriority: null }
            : { id: `existing-${where.eventId_slug.slug}`, slug: where.eventId_slug.slug, defaultPriority: null }
        )
    );

    const result = await ensureDefaultSupportQueues('event-1');

    expect(result.created).toBe(0);
    expect(supportQueue.create).not.toHaveBeenCalled();
    // Only Sponsors has a def.defaultPriority to reconcile — every other
    // already-existing default queue has nothing to backfill.
    expect(supportQueue.updateMany).toHaveBeenCalledTimes(1);
    // Guarded by `defaultPriority: null` (not a bare where:{id} update) so a
    // hypothetical future writer racing between findUnique and this write
    // can never be clobbered — see the Codex review note on PR #1601.
    expect(supportQueue.updateMany).toHaveBeenCalledWith({
      where: { id: 'existing-sponsors', defaultPriority: null },
      data: { defaultPriority: 'HIGH' },
    });
  });
});

describe('#1601 getNewCasePriorityForQueue', () => {
  it('returns the queue defaultPriority when configured (Sponsors → HIGH)', async () => {
    supportQueue.findUnique.mockResolvedValue({ defaultPriority: 'HIGH' });
    await expect(getNewCasePriorityForQueue('q-sponsors')).resolves.toBe(
      'HIGH'
    );
    expect(supportQueue.findUnique).toHaveBeenCalledWith({
      where: { id: 'q-sponsors' },
      select: { defaultPriority: true },
    });
  });

  it('falls back to NORMAL when the queue has no default set', async () => {
    supportQueue.findUnique.mockResolvedValue({ defaultPriority: null });
    await expect(getNewCasePriorityForQueue('q-general')).resolves.toBe(
      'NORMAL'
    );
  });

  it('fails soft to NORMAL when the queue id cannot be found (never throws)', async () => {
    supportQueue.findUnique.mockResolvedValue(null);
    await expect(getNewCasePriorityForQueue('missing-queue')).resolves.toBe(
      'NORMAL'
    );
  });
});
