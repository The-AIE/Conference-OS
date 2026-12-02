/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { PRODUCTION_DATABASE_HOST_MARKER } from '../../scripts/database-env-guard.mjs';
import { seedDatabase } from '../../prisma/seed';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { seedOrbitalSummitDatabase } from '../../scripts/seed-orbital-summit-2026';
const factory = vi.hoisted(() => vi.fn(() => ({ $disconnect: vi.fn() })));
vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: factory }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); factory.mockClear(); });

it('refuses both exported destructive entry points before any writes on an unknown target', async () => {
  vi.stubEnv('DATABASE_URL', 'not-a-database');
  vi.stubEnv('SEED_FORCE', '');
  vi.stubEnv('DEMO_DATABASE_HOST_MARKER', '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('production target refused'); });
  await expect(Reflect.apply(seedOrbitalSummitDatabase, undefined, [])).rejects.toThrow('refused');
  await expect(Reflect.apply(seedDatabase, undefined, [])).rejects.toThrow('refused');
  await expect(Reflect.apply(seedAiSpaceJamDatabase, undefined, [])).rejects.toThrow('refused');
});

it('refuses protected targets even when ordinary runtime input supplies a client or test override', async () => {
  vi.stubEnv('DATABASE_URL', `postgresql://${PRODUCTION_DATABASE_HOST_MARKER}-pooler.example.invalid/test`);
  vi.stubEnv('SEED_FORCE', '');
  vi.stubEnv('DEMO_DATABASE_HOST_MARKER', PRODUCTION_DATABASE_HOST_MARKER);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('production target refused'); });
  const write = vi.fn(() => { throw new Error('Unexpected write'); });
  const ordinaryInput = { venue: { deleteMany: write }, skipGuard: true, testOnly: true };
  for (const seed of [seedDatabase, seedAiSpaceJamDatabase, seedOrbitalSummitDatabase]) {
    await expect(Reflect.apply(seed, undefined, [ordinaryInput])).rejects.toThrow('refused');
  }
  expect(write).not.toHaveBeenCalled();
});
