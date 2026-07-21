/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { runSeed, type SeedEvent } from '../../scripts/seed-prospectus';

const EVENT: SeedEvent = { id: 'evt_1', name: 'Test Event', slug: 'test-event' };

/** Build a mocked Prisma client. `exists=false` → nothing seeded yet. */
function mockDb(exists: boolean) {
  const findFirst = vi.fn().mockResolvedValue(exists ? { id: 'existing' } : null);
  const create = vi.fn().mockResolvedValue({ id: 'created' });
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  const count = vi.fn().mockResolvedValue(exists ? 40 : 0);
  const model = { findFirst, create };
  const db = {
    sponsorTier: model,
    sponsorBenefit: model,
    sponsor: model,
    eventSponsor: model,
    sponsorAddOn: model,
    boothSpace: { count, createMany },
  } as unknown as PrismaClient;
  return { db, findFirst, create, createMany, count };
}

describe('runSeed operational contract', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('dry-run performs ZERO writes on an empty event', async () => {
    const { db, create, createMany } = mockDb(false);
    const { creates, skips } = await runSeed(db, EVENT, 'dry-run');
    expect(create).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
    expect(creates).toBeGreaterThan(0); // it *would* create rows
    expect(skips).toBe(0);
  });

  it('apply writes the missing rows on an empty event', async () => {
    const { db, create, createMany } = mockDb(false);
    const { creates } = await runSeed(db, EVENT, 'apply');
    expect(create).toHaveBeenCalled();
    expect(createMany).toHaveBeenCalled(); // booth inventory
    expect(creates).toBeGreaterThan(0);
  });

  it('apply is idempotent: writes nothing when everything already exists', async () => {
    const { db, create, createMany } = mockDb(true);
    const result = await runSeed(db, EVENT, 'apply');
    expect(create).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
    expect(result.skips).toBeGreaterThan(0);
    expect(result.creates).toBe(0);
  });
});
