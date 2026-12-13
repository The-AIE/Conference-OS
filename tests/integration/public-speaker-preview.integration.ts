/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type RegistrationStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
import { loadEventFeaturedSpeakers } from '@/lib/public-preview-queries';
import { hasEventPublicSpeakerRoster, speakerNameSqlKey, speakerNameNormalization } from '@/lib/public-speaker-roster';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import { slugify } from '@/lib/slug';
import { directorySpeakerIdentities } from '@/lib/public-speaker-people';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import { strictSpeakerNameKey } from '@/lib/speaker-display';
describeWithPostgres('bounded public speaker selection (#726)', getDb => {
  async function fixture() {
    const db = getDb().client; state.client = db;
    const event = await db.event.create({ data: { slug: randomUUID(), name: 'Preview proof',
      startDate: new Date('2027-05-01'), endDate: new Date('2027-05-02'), scheduleStatus: 'PUBLISHED' } });
    const input = { eventId: event.id, startDate: event.startDate, endDate: event.endDate, scheduleStatus: event.scheduleStatus };
    const session = { eventId: event.id, title: 'Talk', startTime: event.startDate, endTime: event.endDate, isPublished: true, sessionType: 'TALK' as const };
    return { db, input, session };
  }
  it('counts every occupying status and exact pending-hold boundary identically for page and inventory', async () => {
    const { db, input } = await fixture(); const now = new Date('2027-04-01');
    const at = (offset: number) => new Date(+now + offset);
    const ticket = await db.ticketType.create({ data: { eventId: input.eventId, name: 'Remaining', price: 100, quantity: 100 } });
    const cases: [RegistrationStatus, number, Date | null, boolean][] = [
      ...(['GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN', 'DISPUTED', 'CANCELLED'] as const).map(status => [status, -7200000, at(-1), status !== 'CANCELLED'] as [RegistrationStatus, number, Date, boolean]),
      ['PENDING', -1, at(1), true], ['PENDING', -1, now, false], ['PENDING', -1, at(-1), false],
      ['PENDING', -2700000 + 1, null, true], ['PENDING', -2700000, null, false],
      ['PENDING', -3600000 + 1, at(1), true], ['PENDING', -3600000, at(1), false],
      ['PENDING', -7200000, STRIPE_INVOICE_OPEN_HOLD_UNTIL, true],
    ];
    for (const [status, age, inventoryExpiresAt, occupies] of cases) {
      const row = await db.registration.create({ data: { eventId: input.eventId, ticketTypeId: ticket.id,
        firstName: 'Capacity', lastName: 'Fixture', email: 'capacity@example.test', status, createdAt: at(age), inventoryExpiresAt } });
      const page = await db.event.findUniqueOrThrow({ where: { id: input.eventId }, include: {
        _count: { select: { registrations: { where: occupyingInventoryWhere({}, now) } } } } });
      expect(page._count.registrations, JSON.stringify([status, age, inventoryExpiresAt])).toBe(Number(occupies));
      expect(await db.registration.count({ where: occupyingInventoryWhere({ eventId: input.eventId }, now) })).toBe(page._count.registrations);
      await db.registration.delete({ where: { id: row.id } });
    }
  });
  it('returns eight unique reachable people after repeated speakers and a five-person panel, with bounded transfer', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 400 }, (_, i) => ({ ...session, speakerName: ['Ada  Lovelace', ' ADA Lovelace ', 'Bob', 'Cara'][i % 4] })) });
    await db.session.create({ data: { ...session, speakerName: 'A panel', speakers: { create: ['Ada Lovelace', 'Bob', 'Cara', 'Dan', 'Eve'].map((name, displayOrder) => ({ name, displayOrder })) } } });
    await db.session.createMany({ data: ['Fay', 'Gus', 'Hal', 'Ivy'].map(speakerName => ({ ...session, speakerName })) });
    const raw = vi.spyOn(db, '$queryRaw');
    const result = await loadEventFeaturedSpeakers(input);
    expect(result).toHaveLength(8); expect(new Set(result.map(person => strictSpeakerNameKey(person.name))).size).toBe(8);
    expect(result.some(person => person.name === 'Fay')).toBe(true); expect(await loadEventFeaturedSpeakers(input)).toEqual(result);
    const read = vi.spyOn(db.session, 'findMany'); expect(await hasEventPublicSpeakerRoster(input)).toBe(true);
    expect(read.mock.calls.every(([args]) => typeof args?.take === 'number' && args.take <= 16)).toBe(true); expect(raw).toHaveBeenCalledTimes(3);
    for (const result of raw.mock.results) expect((await result.value as unknown[]).length).toBeLessThanOrEqual(8);
    for (const [query] of raw.mock.calls) {
      expect((query as Prisma.Sql).text).not.toMatch(/SELECT [sp]\.\*/);
      expect((query as { text: string }).text).toContain('s."endTime" > s."startTime"');
      expect((query as Prisma.Sql).text).toMatch(/LIMIT \$\d+/);
      expect((query as Prisma.Sql).values.at(-1)).toBe(8);
    }
    const query = raw.mock.calls[0][0] as Prisma.Sql;
    read.mockRestore(); raw.mockRestore();
    const plan = await db.$queryRaw(Prisma.sql`EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${query}`); const nodes = JSON.stringify(plan);
    expect(plan).toMatchObject([{ 'QUERY PLAN': [{ Plan: { Plans: expect.arrayContaining([expect.objectContaining({ 'Subplan Name': 'CTE keyed_people', 'Actual Loops': 1, 'Actual Rows': 5 })]) } }] }]);
    expect(nodes).not.toContain('SubPlan');
  });
  it('orders the bounded roster deterministically by session type and speaker name', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: [['KEYNOTE', 'Keynote'], ['TALK', 'Zulu'], ['TALK', 'Alpha'], ['PANEL', 'Panel']]
      .map(([sessionType, speakerName]) => ({ ...session, sessionType: sessionType as 'TALK', speakerName })) });
    expect((await loadEventFeaturedSpeakers(input)).map(person => person.name)).toEqual(['Alpha', 'Zulu', 'Keynote', 'Panel']);
  });
  it('preserves trimmed snapshot fields and flat-field ownership for panel people', async () => {
    const { db, input, session } = await fixture();
    await db.session.create({ data: { ...session, speakerName: 'Owner', speakerPhoto: ' /owner.png ', speakerTitle: '\tHost\t', speakerCompany: ' Origin ',
      speakers: { create: [{ name: 'Owner', imageUrl: '\u00a0', title: '\t', displayOrder: 0 }, { name: 'Other', title: '\tGuest\t', displayOrder: 1 }] } } });
    expect(await loadEventFeaturedSpeakers(input)).toEqual([{ name: 'Owner', photo: '/owner.png', title: 'Host', company: 'Origin' },
      { name: 'Other', photo: null, title: 'Guest', company: null }]);
  });
  it('collapses case and internal whitespace while keeping different speaker identities', async () => {
    const { db, input, session } = await fixture(); await db.session.createMany({ data: ['Ada  Lovelace', ' ADA Lovelace ', 'Ada\tLovelace', 'Ada Lovelace II'].map(speakerName => ({ ...session, speakerName })) });
    expect((await loadEventFeaturedSpeakers(input)).map(person => strictSpeakerNameKey(person.name)).sort()).toEqual(['ada lovelace', 'ada lovelace ii']);
  });
  it('deduplicates Unicode identities before the bound without merging distinct lowercase keys', async () => {
    const { db, input, session } = await fixture(); const names = ['José', 'josé', 'JOSÉ', 'İpek', 'ipek', 'ΟΣ', 'οσ', 'Pia', 'Rae', 'Zoe'];
    await db.session.createMany({ data: names.map(speakerName => ({ ...session, speakerName })) });
    const read = vi.spyOn(db, '$queryRaw'); const result = await loadEventFeaturedSpeakers(input);
    expect(result).toHaveLength(8); expect(result.map(p => strictSpeakerNameKey(p.name)).sort()).toEqual([...new Set(names.map(strictSpeakerNameKey))].sort());
    expect(read).toHaveBeenCalledTimes(1); expect(await read.mock.results[0].value).toHaveLength(8);
    read.mockRestore();
  });
  it('matches ECMAScript casing and context for every cased or case-ignorable Unicode scalar', async () => {
    const { db } = await fixture(); const names = ['  José\t Lovelace\u00a0', 'İ', 'i', 'ΟΣ', 'οσ', 'AΣΣ', 'AΣ AΣ'];
    for (let cp = 1; cp <= 0x10ffff; cp++) { const char = String.fromCodePoint(cp);
      if (/\p{Cased}|\p{Case_Ignorable}/u.test(char)) names.push(char, `A${char}Σ`, `AΣ${char}`, `AΣ${char}A`); }
    const rows = await db.$queryRaw<{ name: string; key: string }[]>(Prisma.sql`
      WITH normalization AS (${speakerNameNormalization})
      SELECT name, ${speakerNameSqlKey(Prisma.sql`name`)} AS key FROM unnest(${names}::text[]) name CROSS JOIN normalization n`);
    expect(rows).toHaveLength(names.length); for (const row of rows) expect(row.key, JSON.stringify(row.name)).toBe(strictSpeakerNameKey(row.name));
  });
  it.each(['  Host  ', '\t\u00a0'].flatMap(title => [false, true, 'panel'].flatMap(rows => [false, true].map(foreign => ({ title, rows, foreign })))))('matches the flat profile snapshot and owned CFP fallback for title %j', async ({ title: speakerTitle, rows, foreign }) => {
    const { db, input, session } = await fixture();
    const row = await db.session.create({ data: { ...session, speakerName: rows === 'panel' ? 'Panel' : 'Flat Owner', speakerPhoto: ' /owner.png ',
      speakerTitle, speakerCompany: ' Origin ',
      speakers: rows ? { create: [{ name: 'Flat Owner', title: '  ' }, { name: 'Other', displayOrder: 1 }] } : undefined, cfpSubmission: { create: { eventId: foreign ? (await fixture()).input.eventId : input.eventId,
        firstName: 'Flat', lastName: 'Owner', email: 'fixture@example.test', bio: 'Bio', talkTitle: 'Talk',
        talkAbstract: 'Abstract', talkFormat: 'SESSION', talkLevel: 'ALL_LEVELS',
        jobTitle: ' CFP title ', organization: ' CFP company ', photoUrl: '/cfp.png' } } }, include: { event: true, speakers: true, cfpSubmission: { where: { eventId: input.eventId } } } });
    const preview = await loadEventFeaturedSpeakers(input); const expected = { name: 'Flat Owner', photo: '/owner.png', title: speakerTitle.trim() || (foreign || rows === 'panel' ? null : 'CFP title'), company: 'Origin' };
    const other = rows === 'panel' ? { ...expected, name: 'Other' } : { name: 'Other', photo: null, title: null, company: null };
    expect(preview).toEqual(rows ? [expected, other] : [expected]);
    expect(directorySpeakerIdentities(row)[0]).toMatchObject({ photo: expected.photo, jobTitle: expected.title, organization: expected.company });
    const profile = await findPublicEventSpeaker(row.event.slug, slugify('Flat Owner')); expect(profile?.display).toMatchObject({ photo: expected.photo, jobTitle: expected.title, company: expected.company });
  });
  it('never fetches a large roster for existence and pushes positive duration into SQL', async () => {
    const { db, input, session } = await fixture(); await db.session.createMany({ data: Array.from({ length: 400 }, () => ({ ...session, speakerName: 'Repeated' })) });
    const read = vi.spyOn(db.session, 'findMany');
    expect(await hasEventPublicSpeakerRoster(input)).toBe(true);
    for (const result of read.mock.results) expect.soft((await result.value).length).toBeLessThanOrEqual(8);
    for (const [args] of read.mock.calls) expect.soft(args?.where?.endTime).toHaveProperty('gt');
    read.mockRestore();
  });
  it('keeps existence and teaser exact for empty identities, publication, event isolation and window boundaries', async () => {
    const { db, input, session } = await fixture(); const foreign = await fixture(); state.client = db;
    await db.session.create({ data: { ...foreign.session, speakerName: 'Foreign' } });
    for (const patch of [{ speakerName: '   ' }, { isPublished: false }, { sessionType: 'BREAK' as const }, { endTime: session.startTime },
      { endTime: new Date('2027-04-30') }, { startTime: new Date('2027-04-30') }, { endTime: new Date('2027-05-03') }]) {
      await db.session.create({ data: { ...session, speakerName: 'Ineligible', ...patch } });
      expect(await hasEventPublicSpeakerRoster(input)).toBe(false); expect(await loadEventFeaturedSpeakers(input)).toEqual([]);
    }
    await db.session.create({ data: { ...session, speakerName: null, speakers: { create: { name: 'Boundary Speaker', displayOrder: 0 } } } });
    expect(await hasEventPublicSpeakerRoster(input)).toBe(true); expect((await loadEventFeaturedSpeakers(input)).map(person => person.name)).toEqual(['Boundary Speaker']);
    expect(await hasEventPublicSpeakerRoster({ ...input, scheduleStatus: 'DRAFT' })).toBe(false); expect(await loadEventFeaturedSpeakers({ ...input, scheduleStatus: 'DRAFT' })).toEqual([]);
  });
}, { runChild: createSetsidPostgresRunner() });
