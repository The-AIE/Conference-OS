/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeAll, expect, it } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { seedDatabase } from '../../prisma/seed';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { runSeedOrbitalBooths } from '../../scripts/seed-orbital-booths';

describeWithPostgres('demo seeds coexist without sharing fixtures (#541)', (getDb) => {
  beforeAll(async () => {
    await seedDatabase(getDb().client);
    await getDb().client.organization.create({ data: { name: "Example Organizer" } });
    await seedAiSpaceJamDatabase(getDb().client);
  }, 120_000);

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
    for (const flags of [[], ['--apply'], ['--apply']]) {
      expect(await runSeedOrbitalBooths({
        argv: ['--event-slug=example-conf-2027', ...flags],
        env: { DATABASE_URL: getDb().databaseUrl },
        createPrisma: () => getDb().newClient(),
      })).toBe(0);
    }
    const after = await db.venueBooth.findMany({ where: { id: { in: before.map((booth) => booth.id) } }, orderBy: { id: 'asc' } });
    expect(after).toEqual(before);
    expect(await db.venueBooth.count({ where })).toBe(66);
    expect(await db.boothSpace.count({ where: { eventId: event.id } })).toBe(16);
  });
  it('writes fictional venue details and vendor contacts with matching expense links', async () => {
    const db = getDb().client;
    const event = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: true } });
    expect(event.venue).toMatchObject({ city: 'Example City', state: 'EX', zip: '00000' });
    const vendors = await db.vendor.findMany({ where: { eventId: event.id } });
    expect(vendors.map((vendor) => vendor.name)).toEqual(expect.arrayContaining(['Signal Harbor Networks', 'Comet Watch Security']));
    for (const vendor of vendors) expect(vendor.contactPhone).toMatch(/^\+1 202 555 01\d{2}$/);
    const expenses = await db.expenseItem.findMany({ where: { category: { eventId: event.id }, vendorId: { not: null } } });
    expect(expenses.length).toBeGreaterThan(0);
    for (const expense of expenses) expect(vendors.find((vendor) => vendor.id === expense.vendorId)?.name).toBe(expense.vendor);
  });

});
