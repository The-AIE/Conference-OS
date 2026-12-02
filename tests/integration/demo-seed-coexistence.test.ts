/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { seedDatabase } from '../../prisma/seed';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { seedUnroutedNeedsEventEmail, SEED_UNROUTED_MESSAGE_ID } from '../../scripts/lib/seed-sponsors-inbox';
import { runSeedOrbitalBooths } from '../../scripts/seed-orbital-booths';
const factory = vi.hoisted(() => ({ create: vi.fn() })); vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: () => factory.create() }));
describeWithPostgres('demo seeds coexist without sharing fixtures (#541)', (getDb) => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    factory.create.mockImplementation(() => getDb().newClient());
    vi.stubEnv('DATABASE_URL', getDb().databaseUrl);
    await seedDatabase();
    await getDb().client.organization.create({ data: { name: "Example Organizer" } });
    vi.stubEnv('DATABASE_URL', 'postgresql://ep-fixture-pooler.example.invalid/test'); vi.stubEnv('DEMO_DATABASE_HOST_MARKER', 'ep-fixture');
    await seedAiSpaceJamDatabase();
  }, 120_000);
  afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it('gives each seeded event its own venue and intended rooms', async () => {
    const db = getDb().client; const example = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' }, include: { venue: { include: { rooms: true } } } });
    const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: { include: { rooms: true } } } });
    expect(jam.venueId).not.toBe(example.venueId); expect(example.venue?.rooms.map((room) => room.name)).toContain('Comet Stage'); expect(jam.venue?.rooms.map((room) => room.name)).toContain('Main Stage — Mission Deck');
    const sessions = await db.session.findMany({ where: { eventId: jam.id, roomId: { not: null } }, include: { room: true } }); expect(sessions.length).toBeGreaterThan(0); expect(sessions.some((session) => session.room?.venueId === example.venueId)).toBe(false);
  });
  it('previews and repeats the CSV import after the main seed without changing its booths', async () => {
    const db = getDb().client; const event = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' } }); const where = { layout: { venueId: event.venueId! } }; const before = await db.venueBooth.findMany({ where, orderBy: { id: 'asc' } });
    expect(before).toHaveLength(50); expect((await db.venueBoothLayout.findMany({ where: { venueId: event.venueId! } })).map((layout) => layout.name).sort()).toEqual(['Illustrative Comet Plaza', 'Illustrative Starlight Loft']); const importLogs: string[] = [];
    for (const flags of [[], ['--apply'], ['--apply']]) {
      expect(await runSeedOrbitalBooths({
        argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', ...flags],
        env: { DATABASE_URL: getDb().databaseUrl },
        createPrisma: () => getDb().newClient(), log: (message) => importLogs.push(message), error: () => {},
      })).toBe(0);
    }
    expect(importLogs).toContain('  Reusing existing CSV layout inventory.'); const after = await db.venueBooth.findMany({ where: { id: { in: before.map((booth) => booth.id) } }, orderBy: { id: 'asc' } });
    expect(after).toEqual(before); expect(await db.venueBooth.count({ where })).toBe(66); expect(await db.boothSpace.count({ where: { eventId: event.id } })).toBe(16);
  });
  it('writes fictional venue details and vendor contacts with matching expense links', async () => {
    const db = getDb().client; const event = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: true } }); expect(event.venue).toMatchObject({ city: 'Example City', state: 'EX', zip: '00000' });
    const reception = await db.session.findFirstOrThrow({
      where: { eventId: event.id, room: { name: 'The Improbability Lounge' } },
      include: { room: { include: { venue: true } } },
    });
    expect(reception.room?.venue).toMatchObject({ name: 'The Heart of Gold', city: 'Example City', state: 'EX', zip: '00000' }); const vendors = await db.vendor.findMany({ where: { eventId: event.id } });
    expect(vendors.map((vendor) => vendor.name)).toEqual(expect.arrayContaining(['Signal Harbor Networks', 'Comet Watch Security']));
    for (const vendor of vendors) expect(vendor.contactPhone).toMatch(/^\+1 202 555 01\d{2}$/);
    const expenses = await db.expenseItem.findMany({ where: { category: { eventId: event.id }, vendorId: { not: null } } }); expect(expenses.length).toBeGreaterThan(0);
    for (const expense of expenses) expect(vendors.find((vendor) => vendor.id === expense.vendorId)?.name).toBe(expense.vendor);
  });
  it('upgrades the owned legacy venues in place on two refreshes without changing operator venues', async () => {
    const db = getDb().client; const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' } }); const offsite = await db.venue.findFirstOrThrow({ where: { name: 'The Heart of Gold' } });
    await db.venue.update({ where: { id: jam.venueId! }, data: { name: 'Orbital Assembly Hall', city: 'Raleigh', state: 'NC', zip: '27601' } });
    await db.venue.update({ where: { id: offsite.id }, data: { city: 'Raleigh', state: 'NC', zip: '27601', emergencyContact: 'Reception desk, +1 555 0142 (answers on the second ring, always)' } });
    const unrelated = await db.venue.create({ data: { name: 'Orbital Assembly Hall', address: 'Operator address', state: 'EX', city: 'Operator City', rooms: { create: { name: 'Operator room' } } }, include: { rooms: true } });
    const rooms = await db.room.findMany({ where: { venueId: jam.venueId! }, orderBy: { id: 'asc' } });
    for (let run = 0; run < 2; run++) {
      await seedAiSpaceJamDatabase();
      expect((await db.event.findUniqueOrThrow({ where: { id: jam.id } })).venueId).toBe(jam.venueId); expect(await db.venue.findUniqueOrThrow({ where: { id: jam.venueId! } })).toMatchObject({ name: 'Mission Assembly Hall', city: 'Example City', state: 'EX', zip: '00000' }); expect(await db.room.findMany({ where: { venueId: jam.venueId! }, orderBy: { id: 'asc' } })).toEqual(rooms);
      expect(await db.venue.findUniqueOrThrow({ where: { id: offsite.id } })).toMatchObject({ city: 'Example City', state: 'EX', zip: '00000', emergencyContact: 'Reception desk, +1 202 555 0142 (answers on the second ring, always)' }); expect(await db.venue.findUniqueOrThrow({ where: { id: unrelated.id }, include: { rooms: true } })).toEqual(unrelated);
    }
  }, 120_000);
  it('preserves an unstamped legacy hall beside a current seed hall', async () => {
    const db = getDb().client; const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' } }); const rooms = await db.room.findMany({ where: { venueId: jam.venueId! } });
    const orphan = await db.venue.create({ data: { name: 'Orbital Assembly Hall', address: '1 Agent Concourse', city: 'Raleigh', state: 'NC', zip: '27601', wifiNetwork: 'AI-Space-Jam-Demo', rooms: { create: rooms.map(({ name, roomType, capacity, floor }) => ({ name, roomType, capacity, floor })) } } });
    const snapshot = () => db.venue.findUnique({ where: { id: orphan.id }, include: { rooms: { orderBy: { id: 'asc' }, include: { sessions: true, tracks: true } }, events: true, boothLayouts: true } }); const before = Buffer.from(JSON.stringify(await snapshot()));
    for (let run = 0; run < 2; run++) {
      await seedAiSpaceJamDatabase();
      expect(Buffer.from(JSON.stringify(await snapshot())).equals(before)).toBe(true); expect(await db.room.count({ where: { venueId: orphan.id } })).toBe(6); expect((await db.event.findUniqueOrThrow({ where: { id: jam.id } })).venueId).toBe(jam.venueId);
    }
  }, 120_000);
  it('reuses legacy CSV layouts and preserves booth identities across two applies', async () => {
    const db = getDb().client; const event = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' } });
    expect(await runSeedOrbitalBooths({ argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', '--apply'], env: { DATABASE_URL: getDb().databaseUrl }, createPrisma: () => getDb().newClient(), log: () => {} })).toBe(0);
    const layouts = await db.venueBoothLayout.findMany({ where: { venueId: event.venueId!, name: { startsWith: 'CSV ' } }, include: { booths: true } }); expect(layouts).toHaveLength(2);
    // Free the historical display names; fresh bootstrap uses separate names.
    for (const layout of layouts) await db.venueBoothLayout.update({ where: { id: layout.id }, data: { name: layout.name.slice(4), displayOrder: layout.name.endsWith('Plaza') ? 1 : 2 } });
    const before = await db.boothSpace.findMany({ where: { eventId: event.id }, orderBy: { id: 'asc' } });
    for (let run = 0; run < 2; run++) {
      expect(await runSeedOrbitalBooths({ argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', '--apply'], env: { DATABASE_URL: getDb().databaseUrl }, createPrisma: () => getDb().newClient(), log: () => {} })).toBe(0); expect(await db.venueBooth.count({ where: { layout: { venueId: event.venueId! } } })).toBe(66);
      for (const restored of await db.venueBoothLayout.findMany({ where: { id: { in: layouts.map((row) => row.id) } } })) expect(restored.displayOrder).toBe(restored.name.endsWith('Plaza') ? 0 : 1);
      expect(await db.boothSpace.findMany({ where: { eventId: event.id }, orderBy: { id: 'asc' } })).toEqual(before);
    }
    const layout = layouts[0]; await db.venueBoothLayout.update({ where: { id: layout.id }, data: { name: layout.name.slice(4), displayOrder: layout.name.endsWith('Plaza') ? 1 : 2 } });
    await db.venueBooth.create({ data: { layoutId: layout.id, boothNumber: 'B-operator', sizeLabel: 'Operator size' } }); const beforeCollision = await db.venueBooth.count();
    expect(await runSeedOrbitalBooths({ argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', '--apply'], env: { DATABASE_URL: getDb().databaseUrl }, createPrisma: () => getDb().newClient(), log: () => {}, error: () => {} })).toBe(1); expect(await db.venueBooth.count()).toBe(beforeCollision);
    await db.venueBoothLayout.create({ data: { venueId: event.venueId!, name: layout.name } }); const errors: string[] = [];
    expect(await runSeedOrbitalBooths({ argv: ['--event-slug=example-conf-2027', '--venue-name=Example Hall', '--apply'], env: { DATABASE_URL: getDb().databaseUrl }, createPrisma: () => getDb().newClient(), log: () => {}, error: (message) => errors.push(message) })).toBe(1); expect(errors).toEqual(['Refusing ambiguous current and legacy CSV layouts; reconcile them before importing.']);
    expect(await db.venueBooth.count()).toBe(beforeCollision);
  });
  it('replaces both deterministic inbox IDs with exactly one neutral Needs event row', async () => {
    const db = getDb().client; const current = await db.unroutedInboundEmail.findFirstOrThrow({ where: { messageId: SEED_UNROUTED_MESSAGE_ID } }); const data = { ...current };
    Reflect.deleteProperty(data, "id");
    await db.unroutedInboundEmail.create({ data: { ...data, rawPayload: {}, messageId: 'seed-1798-unrouted-needs-event@conferenceos.demo' } }); const operator = await db.unroutedInboundEmail.create({ data: { ...data, rawPayload: {}, messageId: 'operator@example.invalid' } });
    for (let run = 0; run < 2; run++) {
      await seedUnroutedNeedsEventEmail(db);
      const rows = await db.unroutedInboundEmail.findMany({ where: { id: { not: operator.id } } });
      expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ messageId: SEED_UNROUTED_MESSAGE_ID, fromEmail: 'rye@lumen-keel.example.invalid', toEmail: 'sponsors@conferenceos.example.invalid', reason: 'unroutable_needs_event', resolvedAt: null }); expect(JSON.stringify(rows[0].rawPayload)).not.toContain('.demo'); expect(await db.unroutedInboundEmail.findUnique({ where: { id: operator.id } })).toEqual(operator);
    }
  });
});
