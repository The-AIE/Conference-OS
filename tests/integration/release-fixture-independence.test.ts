/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { seedDatabase } from '../../prisma/seed';
import { seedAiSpaceJamDatabase } from '../../scripts/seed-ai-space-jam';
import { isPlaceholderEmail, publicContactEmail, publicWebsiteUrl } from '@/lib/placeholder-contact';
const live = vi.hoisted(() => ({ db: undefined as unknown as import('@prisma/client').PrismaClient }));
vi.mock('@/lib/db', () => ({ get prisma() { return live.db; } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { addSponsorToEvent, sponsorSignupSchemaForEvent } from '@/lib/services/sponsorship';
import { updateAiAgent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/integrations';
import { runSeedOrbitalBooths } from '../../scripts/seed-orbital-booths';

const factory = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/lib/prisma-factory', () => ({ createPrismaClient: () => factory.create() }));

describeWithPostgres('primary release fixtures remain independent (#541)', (getDb) => {
  let legacyHallId: string;
  let legacyOffsiteId: string;
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    live.db = getDb().client;
    factory.create.mockImplementation(() => getDb().newClient());
    vi.stubEnv('DATABASE_URL', getDb().databaseUrl);
    await seedDatabase();
    await getDb().client.organization.create({ data: { name: "Example Organizer" } });
    const db = getDb().client;
    const legacyPostal = { city: 'Raleigh', state: 'NC', zip: '27601' };
    const hall = await db.venue.create({ data: {
      name: 'Orbital Assembly Hall', address: '1 Agent Concourse',
      wifiNetwork: 'AI-Space-Jam-Demo', ...legacyPostal,
      rooms: { create: ['Main Stage — Mission Deck', 'Breakout A — Agentic Ops',
        'Breakout B — Logistics Bay', 'Breakout C — Concierge Lounge',
        'Workshop Lab — Agent Garage', 'Keynote Overflow'].map((name) => ({ name })) },
    } });
    const offsite = await db.venue.create({ data: {
      name: 'The Heart of Gold', address: '42 Improbability Drive',
      wifiNetwork: 'HeartOfGold-Guest', ...legacyPostal,
      rooms: { create: [{ name: 'The Improbability Lounge' }, { name: 'Panorama Deck' }] },
    } });
    const seedBatch = 'seed-ai-space-jam:20261202T000000Z:abcdef01', startDate = new Date('2027-06-15T12:00:00Z'), endDate = new Date('2027-06-15T13:00:00Z');
    const owned = await db.event.create({ data: { slug: 'ai-space-jam', name: 'Legacy seed event', seedBatch, venueId: hall.id, startDate, endDate } });
    await db.session.create({ data: { eventId: owned.id, seedBatch, title: 'Legacy offsite session', roomId: (await db.room.findFirstOrThrow({ where: { venueId: offsite.id } })).id, startTime: startDate, endTime: endDate } });
    legacyHallId = hall.id;
    legacyOffsiteId = offsite.id;
    vi.stubEnv('DATABASE_URL', 'postgresql://ep-fixture-pooler.example.invalid/test');
    vi.stubEnv('DEMO_DATABASE_HOST_MARKER', 'ep-fixture');
    await seedAiSpaceJamDatabase();
  }, 120_000);

  afterAll(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('neutralizes both pre-existing owned postal triples before attaching venues and on reseed', async () => {
    const db = getDb().client;
    for (let run = 0; run < 2; run++) {
      if (run) await seedAiSpaceJamDatabase();
      const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: true } });
      expect.soft(jam.venue).toMatchObject({ id: legacyHallId, city: 'Example City', state: 'EX', zip: '00000' });
      const reception = await db.session.findFirstOrThrow({
        where: { eventId: jam.id, room: { name: 'The Improbability Lounge' } },
        include: { room: { include: { venue: true } } },
      });
      expect.soft(reception.room?.venue).toMatchObject({ id: legacyOffsiteId, city: 'Example City', state: 'EX', zip: '00000' });
    }
  }, 120_000);

  it('gives each seeded event its own venue and intended rooms', async () => {
    const db = getDb().client;
    const example = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' }, include: { venue: { include: { rooms: true } } } });
    const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' }, include: { venue: { include: { rooms: true } } } });
    expect(jam.venueId).not.toBe(example.venueId);
    expect(example.venue?.floorPlanUrl).toBe('/venues/orbital-assembly-hall/plaza.svg');
    expect(example.venue?.floorPlanUrls).toEqual(['/venues/orbital-assembly-hall/plaza.svg', '/venues/orbital-assembly-hall/loft.svg']);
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
    expect(publicContactEmail(jam.supportEmail, jam)).toBe(jam.supportEmail);
    expect(isPlaceholderEmail(jam.supportEmail, jam)).toBe(false);
    for (const entry of jam.sponsors) {
      expect(publicWebsiteUrl(entry.sponsor.website, jam)).toBe(entry.sponsor.website);
      expect(sponsorSignupSchemaForEvent(jam).safeParse({ companyName: entry.sponsor.companyName, website: entry.sponsor.website, contactName: entry.sponsor.contactName, contactEmail: entry.sponsor.contactEmail, tierId: entry.tierId }).success).toBe(true);
    }
  });
  it('persists reserved demo contacts through organizer writes while rejecting ordinary events', async () => {
    const db = getDb().client;
    const jam = await db.event.findUniqueOrThrow({ where: { slug: 'ai-space-jam' } });
    const settings = { agentEnabled: true, agentName: 'Demo guide', agentContext: null, agentGreeting: null, agentAvatarUrl: null, supportEmail: jam.supportEmail };
    expect(await updateAiAgent(jam.id, settings)).toEqual({ ok: true, data: null });
    expect((await db.event.findUniqueOrThrow({ where: { id: jam.id } })).supportEmail).toBe(jam.supportEmail);
    const tier = await db.sponsorTier.findFirstOrThrow({ where: { eventId: jam.id } });
    await db.sponsorTier.update({ where: { id: tier.id }, data: { maxSponsors: null } });
    const input = { companyName: 'Fixture save proof', website: 'https://save-proof.example.invalid/', contactName: 'Fixture contact', contactEmail: 'save@save-proof.example.invalid', tierId: tier.id };
    const saved = await addSponsorToEvent(jam.id, input);
    expect((await db.eventSponsor.findUniqueOrThrow({ where: { id: saved.id }, include: { sponsor: true } })).sponsor).toMatchObject({ website: input.website, contactEmail: input.contactEmail });
    const ordinary = await db.event.findUniqueOrThrow({ where: { slug: 'example-conf-2027' } });
    const count = await db.sponsor.count();
    await expect(updateAiAgent(ordinary.id, settings)).resolves.toEqual({ ok: false, error: 'Support email looks like a placeholder (example.com / .example / demo@…). Use a real address or leave blank.' });
    await expect(addSponsorToEvent(ordinary.id, input)).rejects.toThrow('placeholder');
    expect(await db.sponsor.count()).toBe(count);
    expect(await db.event.findUniqueOrThrow({ where: { id: ordinary.id } })).toEqual(ordinary);
  });

});
