/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { DEMO_EVENT_SLUG, seedDemoDataset } from '../../scripts/seed-demo';
import { seedOrbitalSummitDatabase } from '../../scripts/seed-orbital-summit-2026';
const factory = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: () => factory.create() }));
describe.each([DEMO_EVENT_SLUG, 'orbital-summit-2026'])('%s refresh ownership', (slug) => {
  describe.each(['event', 'session', 'track', 'booth layout', 'unshared'])('%s reference', (path) => {
    describeWithPostgres('isolates shared fixtures and refreshes owned fixtures (#541)', (getDb) => {
      const seed = () => slug === DEMO_EVENT_SLUG ? seedDemoDataset(getDb().client) : seedOrbitalSummitDatabase();
      beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        factory.create.mockImplementation(() => getDb().newClient());
        vi.stubEnv('DATABASE_URL', getDb().databaseUrl);
        await seed();
      }, 120_000);
      afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
      it('preserves shared rows byte-for-byte and keeps refreshed fixture identities stable', async () => {
        const db = getDb().client;
        const event = await db.event.findUniqueOrThrow({ where: { slug }, include: { venue: { include: { rooms: true } } } });
        const venue = event.venue!;
        // Demo has no rooms initially; an additional room also exercises the universal room exclusion.
        const room = venue.rooms[0] ?? await db.room.create({ data: { venueId: venue.id, name: 'Operator room' } });
        await db.venue.update({ where: { id: venue.id }, data: {
          address: 'Operator address', city: 'Operator City', state: 'ZZ', zip: '99999', country: 'CA',
          website: 'https://operator.example.invalid', mapUrl: 'https://maps.example.invalid/operator',
          parkingInfo: 'Operator parking', accessibilityInfo: 'Operator access', emergencyContact: 'Operator reception',
          floorPlanUrl: '/operator-plan.svg', floorPlanUrls: ['/operator-plan.svg'], wifiPassword: 'operator-fixture-only', ...(slug === DEMO_EVENT_SLUG ? {} : { wifiNetwork: 'Operator network' }),
        } });
        await db.room.update({ where: { id: room.id }, data: { notes: 'Operator notes', capacity: 73, floor: 'Operator floor', building: 'Operator wing', avEquipment: { screen: 'Operator screen' } } });
        const startDate = new Date('2027-01-01T09:00:00Z'), endDate = new Date('2027-01-01T10:00:00Z');
        const operator = await db.event.create({ data: { name: 'Operator event', slug: 'operator-event', startDate, endDate, venueId: path === 'event' ? venue.id : null } });
        if (path === 'session') await db.session.create({ data: { eventId: operator.id, roomId: room.id, title: 'Operator session', startTime: startDate, endTime: endDate } });
        if (path === 'track') await db.track.create({ data: { eventId: operator.id, roomId: room.id, name: 'Operator track' } });
        if (path === 'booth layout') await db.venueBoothLayout.create({ data: { venueId: venue.id, name: 'Operator layout' } });
        const snapshot = async () => Buffer.from(JSON.stringify({
          venue: await db.venue.findUniqueOrThrow({ where: { id: venue.id }, include: { rooms: { orderBy: { id: 'asc' } }, boothLayouts: { orderBy: { id: 'asc' } } } }),
          event: await db.event.findUniqueOrThrow({ where: { id: operator.id }, include: { sessions: true, tracks: true } }),
        }));
        const before = await snapshot();
        let identity: string | undefined;
        for (let run = 0; run < 2; run++) {
          await seed();
          if (path !== 'unshared') expect((await snapshot()).equals(before)).toBe(true);
          const refreshed = await db.event.findUniqueOrThrow({ where: { slug }, include: { venue: { include: { rooms: { orderBy: { id: 'asc' } } } } } });
          if (path === 'unshared') expect(refreshed.venueId).toBe(venue.id);
          else expect(refreshed.venueId).not.toBe(venue.id);
          expect(refreshed.venue).toMatchObject({ state: 'EX', zip: '00000' });
          const ids = JSON.stringify([refreshed.venueId, refreshed.venue!.rooms.map(({ id }) => id)]);
          if (run === 0) identity = ids;
          expect(ids).toBe(identity); expect(await db.venue.count()).toBe(path === 'unshared' ? 1 : 2);
          if (slug !== DEMO_EVENT_SLUG) {
            expect(refreshed.venue!.rooms).toHaveLength(11); expect(refreshed.venue).toMatchObject({ name: 'Lanternwake Orbital Habitat', city: 'Lanternwake Orbit', website: 'https://lanternwake.example.invalid', wifiNetwork: 'Lanternwake-Guest' });
            expect(refreshed.venue!.rooms.map(({ name, floor }) => [name, floor]).sort()).toEqual([
              ['Starwell Observation Dome', 'Starwell'], ['Lumenweave Lab', 'Lumen Deck'], ['Morrow Junction', 'Morrow Deck'], ['Tangle Junction', 'Tangle Deck'], ['Driftglass Lounge', 'Driftglass'], ['Emberwake Porch', 'Ember Deck'], ['Cloudspindle Cargo Bay', 'Cargo'], ['Glowgrain Galley', 'Glowgrain Deck'], ['Farstep Airlock', 'Farstep'], ['Softstep Exercise Nook', 'Stillwater Annex'], ['Stillwater Annex', 'Stillwater Deck'],
            ].sort());
            expect(await db.offsiteEvent.findMany({ where: { eventId: event.id }, select: { title: true, locationName: true, description: true, mapsUrl: true } })).toEqual([{
              title: 'Reception Aboard the Lanternwake Orbital Habitat', locationName: 'Lanternwake Orbital Habitat', mapsUrl: null,
              description: 'Day one closes in the Starwell Observation Dome with the full speaker roster, rehydrated small plates, and a view of the Earth that does not care about your session overrun. Capacity is whatever the current hatch configuration allows; Mission Control will not re-berth a visiting vehicle for one more guest. Bring a towel if you must — the air circulation will explain the rest. Drinks are pouch-sealed. Networking is not.',
            }]);
            expect(refreshed.agentContext).toBe('Orbital Summit 2026 (slug orbital-summit-2026) is a COMPLETED fictional two-day conference (March 12–13, 2026) held at the Lanternwake Orbital Habitat venue. Tracks: Orbital Ops, Systems & Reliability, Human Factors, Logistics Mesh, Compute in Vacuum, Governance & Safety. Status COMPLETED, sold out (~2,900). All speakers and sponsors are fictional. Includes one published OffsiteEvent: Reception Aboard the Lanternwake Orbital Habitat (Starwell Observation Dome, day-one evening; mapsUrl left null — no Earth maps for LEO).');
            if (path === 'unshared') expect(refreshed.venue!.rooms.map(({ id }) => id).sort()).toEqual(venue.rooms.map(({ id }) => id).sort());
            expect(refreshed.venue!.rooms.find(({ name }) => name === room.name)?.capacity).toBe(venue.rooms.find(({ id }) => id === room.id)?.capacity);
            const sessions = await db.session.findMany({ where: { eventId: event.id }, include: { room: true } });
            expect(sessions.length).toBeGreaterThan(0); expect(sessions.every(({ room }) => room?.venueId === refreshed.venueId)).toBe(true);
          }
        }
      }, 120_000);
    });
  });
});
