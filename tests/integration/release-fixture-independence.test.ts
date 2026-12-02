/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { seedDatabase } from '../../prisma/seed';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { isPlaceholderEmail, publicContactEmail, publicWebsiteUrl } from '@/lib/placeholder-contact';
vi.mock('@/lib/db', () => ({ prisma: {} }));
import { sponsorSignupSchema } from '@/lib/services/sponsorship';
import { runSeedOrbitalBooths } from '../../scripts/seed-orbital-booths';

const factory = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: () => factory.create() }));

describeWithPostgres('primary release fixtures remain independent (#541)', (getDb) => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    factory.create.mockImplementation(() => getDb().newClient());
    vi.stubEnv('DATABASE_URL', getDb().databaseUrl);
    await seedDatabase();
    await getDb().client.organization.create({ data: { name: "Example Organizer" } });
    vi.stubEnv('DATABASE_URL', 'postgresql://ep-fixture-pooler.example.invalid/test');
    vi.stubEnv('DEMO_DATABASE_HOST_MARKER', 'ep-fixture');
    await seedAiSpaceJamDatabase();
  }, 120_000);

  afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('gives each seeded event its own venue and intended rooms', async () => {
    const db = getDb().client;
    const example = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' }, include: { venue: { include: { rooms: true } } } });
    const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: { include: { rooms: true } } } });
    expect(jam.venueId).not.toBe(example.venueId);
    expect(example.venue?.rooms.map((room) => room.name)).toContain('Comet Stage');
    expect(jam.venue?.rooms.map((room) => room.name)).toContain('Main Stage — Mission Deck');
    const sessions = await db.session.findMany({ where: { eventId: jam.id, roomId: { not: null } }, include: { room: true } });
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.some((session) => session.room?.venueId === example.venueId)).toBe(false);
  });

  it('previews and repeats the CSV import after the main seed without changing its booths', async () => {
    const db = getDb().client;
    const event = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' } });
    const where = { layout: { venueId: event.venueId! } };
    const before = await db.venueBooth.findMany({ where, orderBy: { id: 'asc' } });
    expect(before).toHaveLength(50);
    expect((await db.venueBoothLayout.findMany({ where: { venueId: event.venueId! } })).map((layout) => layout.name).sort()).toEqual(['Illustrative Comet Plaza', 'Illustrative Starlight Loft']);
    for (const flags of [[], ['--apply'], ['--apply']]) {
      expect(await runSeedOrbitalBooths({
        argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', ...flags],
        env: { DATABASE_URL: getDb().databaseUrl },
        createPrisma: () => getDb().newClient(), log: () => {}, error: () => {},
      })).toBe(0);
    }
    const after = await db.venueBooth.findMany({ where: { id: { in: before.map((booth) => booth.id) } }, orderBy: { id: 'asc' } });
    expect(after).toEqual(before);
    expect(await db.venueBooth.count({ where })).toBe(66);
    expect(await db.boothSpace.count({ where: { eventId: event.id } })).toBe(16);
  });
  it('keeps floor order coherent', async () => {
    const db = getDb().client;
    const event = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' } });
    const layouts = await db.venueBoothLayout.findMany({ where: { venueId: event.venueId! } });
    for (const layout of layouts) {
      expect(layout.displayOrder).toBe(layout.name.endsWith('Plaza') ? 0 : 1);
      expect(layout.floorPlanUrl).toBe(`/venues/orbital-assembly-hall/${layout.name.endsWith('Plaza') ? 'plaza' : 'loft'}.svg`);
    }
  });
  it('keeps seeded contacts visible and accepted by organizer validation', async () => {
    const db = getDb().client;
    const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: true, sponsors: { include: { sponsor: true } } } });
    expect(jam.venue).toMatchObject({ city: 'Example City', state: 'EX', zip: '00000' });
    expect(publicContactEmail(jam.supportEmail)).toBe(jam.supportEmail);
    expect(isPlaceholderEmail(jam.supportEmail)).toBe(false);
    for (const entry of jam.sponsors) {
      expect(publicWebsiteUrl(entry.sponsor.website)).toBe(entry.sponsor.website);
      expect(sponsorSignupSchema.safeParse({ companyName: entry.sponsor.companyName, website: entry.sponsor.website, contactName: entry.sponsor.contactName, contactEmail: entry.sponsor.contactEmail, tierId: entry.tierId }).success).toBe(true);
    }
  });
});
