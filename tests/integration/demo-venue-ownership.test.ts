/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { DEMO_EVENT_SLUG, DEMO_VENUE_NAME, seedDemoDataset } from '../../scripts/seed-demo';
import { seedOrbitalSummitDatabase } from '../../scripts/seed-orbital-summit-2026';
const factory = vi.hoisted(() => ({ create: vi.fn() })); vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: () => factory.create() }));
describe.each(['Mission Assembly Hall', 'The Heart of Gold'])('%s ownership', (name) => {
  describe.each(['event', 'session', 'track', 'booth layout'])('%s reference', (path) => {
    describeWithPostgres('shared fixtures stay unchanged (#541)', (getDb) => {
      beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        factory.create.mockImplementation(() => getDb().newClient());
        // Only the factory's disposable loopback clients perform database I/O.
        vi.stubEnv('DATABASE_URL', 'postgresql://ep-fixture-pooler.example.invalid/test'); vi.stubEnv('DEMO_DATABASE_HOST_MARKER', 'ep-fixture');
        await getDb().client.organization.create({ data: { name: 'Example Organizer' } });
        await seedAiSpaceJamDatabase();
      }, 120_000);
      afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
      it('preserves every shared venue and room field while isolating two seed refreshes', async () => {
        const db = getDb().client;
        const shared = await db.venue.findFirstOrThrow({ where: { name }, include: { rooms: true } });
        const offsite = name === 'The Heart of Gold';
        await db.venue.update({ where: { id: shared.id }, data: {
          address: offsite ? '42 Improbability Drive' : '2 Operator Concourse',
          city: 'Operator City', state: 'ZZ', zip: '99999', country: 'CA',
          website: 'https://operator.example.invalid',
        mapUrl: 'https://maps.example.invalid/operator',
          emergencyContact: 'Operator reception', floorPlanUrl: '/operator-plan.svg',
        } });
        await db.room.update({ where: { id: shared.rooms[0].id }, data: { notes: 'Operator room notes', capacity: 73, building: 'Operator wing', avEquipment: { screen: 'Operator screen' }, } }); const startDate = new Date('2027-01-01T09:00:00Z'); const endDate = new Date('2027-01-01T10:00:00Z');
        const operator = await db.event.create({ data: { name: 'Operator event', slug: 'operator-event', startDate, endDate, venueId: path === 'event' ? shared.id : null, } });
        if (path === 'session') await db.session.create({ data: { eventId: operator.id, roomId: shared.rooms[0].id, title: 'Operator session', startTime: startDate, endTime: endDate, } });
        if (path === 'track') await db.track.create({ data: { eventId: operator.id, roomId: shared.rooms[0].id, name: 'Operator track', } });
        if (path === 'booth layout') await db.venueBoothLayout.create({ data: { venueId: shared.id, name: 'Operator layout' } });
        const snapshot = async () => Buffer.from(JSON.stringify({
          venue: await db.venue.findUniqueOrThrow({ where: { id: shared.id }, include: { rooms: { orderBy: { id: 'asc' } }, boothLayouts: { orderBy: { id: 'asc' } }, } }),
          event: await db.event.findUniqueOrThrow({ where: { id: operator.id }, include: { sessions: { orderBy: { id: 'asc' } }, tracks: { orderBy: { id: 'asc' } }, } }),
        }));
        const before = await snapshot();
        let fixtureId: string | undefined;
        let fixtureRooms: string | undefined;
        for (let run = 0; run < 2; run++) {
          await seedAiSpaceJamDatabase();
          // Compare serialized bytes without printing operator data on failure.
          expect((await snapshot()).equals(before)).toBe(true); const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' } });
          const reception = await db.session.findFirstOrThrow({ where: { eventId: jam.id, room: { name: 'The Improbability Lounge' } }, include: { room: true }, }); const id = offsite ? reception.room!.venueId : jam.venueId!; expect(id).not.toBe(shared.id);
          const fixture = await db.venue.findUniqueOrThrow({ where: { id }, include: { rooms: { orderBy: { id: 'asc' } } } });
          expect(fixture).toMatchObject({ name, city: 'Example City', state: 'EX', zip: '00000', country: 'US',
            address: offsite ? '42 Improbability Drive' : '1 Agent Concourse',
            website: offsite ? 'https://heart-of-gold.example.invalid' : 'https://mission-assembly-hall.example.invalid',
          });
          if (offsite) expect(fixture).toMatchObject({ mapUrl: 'https://maps.example.invalid/heart-of-gold', emergencyContact: 'Reception desk, +1 202 555 0142 (answers on the second ring, always)', });
          expect(fixture.rooms).toHaveLength(offsite ? 2 : 6); expect(fixture.rooms.map((room) => room.name)).toContain(offsite ? 'The Improbability Lounge' : 'Main Stage — Mission Deck');
          if (run === 0) { fixtureId = id; fixtureRooms = JSON.stringify(fixture.rooms); }
          expect(id).toBe(fixtureId); expect(JSON.stringify(fixture.rooms)).toBe(fixtureRooms); expect(await db.venue.count({ where: { name } })).toBe(2);
        }
      }, 120_000);
    });
  });
});
describe.each([
  ['ai-space-jam', 'Orbital Assembly Hall', 'AI-Space-Jam-Demo'],
  ['ai-space-jam', 'Mission Assembly Hall', 'AI-Space-Jam-Demo'],
  ['ai-space-jam', 'The Heart of Gold', 'HeartOfGold-Guest'],
  [DEMO_EVENT_SLUG, DEMO_VENUE_NAME, 'ConferenceOS-Demo'],
  ['orbital-summit-2026', 'Lanternwake Orbital Habitat', 'Lanternwake-Guest'],
])('%s operator venue %s', (slug, name, wifiNetwork) => {
  describeWithPostgres('requires positive seed provenance (#541)', (getDb) => {
    beforeAll(async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      factory.create.mockImplementation(() => getDb().newClient());
      vi.stubEnv('DATABASE_URL', slug === 'ai-space-jam' ? 'postgresql://ep-fixture-pooler.example.invalid/test' : getDb().databaseUrl); vi.stubEnv('DEMO_DATABASE_HOST_MARKER', 'ep-fixture');
      await getDb().client.organization.create({ data: { name: 'Example Organizer' } });
    });
    afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
    it('preserves a matching operator venue byte-for-byte and unattached across initial seed and rerun', async () => {
      const db = getDb().client, offsite = name === 'The Heart of Gold', legacy = name === 'Orbital Assembly Hall';
      const fixtureName = legacy ? 'Mission Assembly Hall' : name;
      const operator = await db.venue.create({ data: {
        rooms: legacy ? { create: ['Main Stage — Mission Deck', 'Breakout A — Agentic Ops', 'Breakout B — Logistics Bay', 'Breakout C — Concierge Lounge', 'Workshop Lab — Agent Garage', 'Keynote Overflow'].map((name) => ({ name })) } : undefined,
        name, wifiNetwork, address: offsite ? '42 Improbability Drive' : 'Operator address',
        city: 'Operator City', state: 'ZZ', zip: '99999', country: 'CA', website: 'https://operator.example.invalid', mapUrl: 'https://maps.example.invalid/operator', parkingInfo: 'Operator parking', accessibilityInfo: 'Operator access', wifiPassword: 'operator-fixture-only', emergencyContact: 'Operator reception', floorPlanUrl: '/operator.svg', floorPlanUrls: ['/operator.svg'],
      } });
      const snapshot = async () => Buffer.from(JSON.stringify(await db.venue.findUnique({ where: { id: operator.id }, include: { rooms: { orderBy: { id: 'asc' }, include: { sessions: true, tracks: true } }, events: true, boothLayouts: true } }))); const before = await snapshot();
      let identity: string | undefined;
      for (let run = 0; run < 2; run++) {
        if (slug === 'ai-space-jam') await seedAiSpaceJamDatabase();
        else if (slug === DEMO_EVENT_SLUG) await seedDemoDataset(db);
        else await seedOrbitalSummitDatabase();
        expect((await snapshot()).equals(before), `operator snapshot changed after seed run ${run + 1}`).toBe(true); const event = await db.event.findUniqueOrThrow({ where: { slug } });
        const id = offsite ? (await db.session.findFirstOrThrow({ where: { eventId: event.id, room: { name: 'The Improbability Lounge' } }, include: { room: true } })).room!.venueId : event.venueId!; expect(id).not.toBe(operator.id);
        if (run === 0) identity = id;
        expect(id).toBe(identity); expect(await db.venue.count({ where: { name } })).toBe(legacy ? 1 : 2); expect(await db.venue.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: fixtureName, state: 'EX', zip: '00000' });
        if (legacy) { expect(await db.venue.findUniqueOrThrow({ where: { id } })).toMatchObject({ address: '1 Agent Concourse', city: 'Example City', website: 'https://mission-assembly-hall.example.invalid' }); expect(await db.venue.count({ where: { name: fixtureName } })).toBe(1); expect(await db.room.count({ where: { venueId: id } })).toBe(6); }
      }
    }, 120_000);
  });
});
