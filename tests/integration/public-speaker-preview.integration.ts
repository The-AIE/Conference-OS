/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type RegistrationStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
afterEach(() => vi.restoreAllMocks());
const state = vi.hoisted(() => ({ client: undefined as unknown, slug: '' }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('next/navigation', async importOriginal => ({ ...await importOriginal<typeof import('next/navigation')>(), usePathname: () => `/events/${state.slug}`, useParams: () => ({ eventSlug: state.slug }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/workshop-access-server', () => ({ viewerHoldsEventTicket: async () => false }));
vi.mock('@/components/clerk-provider-wrapper', () => ({ ConditionalUserButton: () => null }));
vi.mock('@/components/contextual-help-panel', () => ({ ContextualHelpPanel: () => null }));
import { getPublicBrand } from '@/lib/public-brand';
import PublicLayoutClient from '@/app/(public)/public-layout-client';
import ScheduleSessionPage from '@/app/(public)/events/[eventSlug]/schedule/[sessionId]/page';
import { parseSiteChrome } from '@/lib/site-chrome-config';
import { PUBLIC_PREVIEW_BUDGETS, loadEventFeaturedSpeakers } from '@/lib/public-preview-queries';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import { slugify } from '@/lib/slug';
import { directorySpeakerIdentities } from '@/lib/public-speaker-people';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import * as publicListing from '@/lib/public-event-listing';
import { publishedScheduleWhere } from '@/lib/schedule-visibility';
import { loadHomepageSectionData } from '@/lib/homepage-section-data';
import { loadTracksData } from '@/components/homepage/tracks';
import { loadProgramDaysData } from '@/components/homepage/program-days';
import { strictSpeakerNameKey } from '@/lib/speaker-display';
describeWithPostgres('bounded public speaker selection (#726)', getDb => {
  async function fixture() {
    const db = getDb().client; state.client = db;
    const event = await db.event.create({ data: { slug: randomUUID(), name: 'Preview proof', startDate: new Date('2027-05-01'), endDate: new Date('2027-05-02'), scheduleStatus: 'PUBLISHED' } });
    const input = { eventId: event.id, startDate: event.startDate, endDate: event.endDate, scheduleStatus: event.scheduleStatus };
    const session = { eventId: event.id, title: 'Talk', startTime: event.startDate, endTime: event.endDate, isPublished: true, sessionType: 'TALK' as const };
    return { db, input, session };
  }
  it('bounds default homepage work and hides draft schedule content in both loaders', async () => {
    const { db, input } = await fixture();
    await db.event.update({ where: { id: input.eventId }, data: { status: 'PUBLISHED', visibility: 'PUBLIC' } });
    const args = { orgId: 'site', featuredEventId: input.eventId };
    const plan = (['TRACKS', 'PROGRAM_DAYS', 'TESTIMONIALS'] as const).map(type => ({ type, isDefault: true }));
    const probe = vi.spyOn(db, '$queryRaw').mockRejectedValue(new Error('probe unavailable')), tracks = vi.spyOn(db.track, 'findMany'), days = vi.spyOn(db.event, 'findUnique'), testimonials = vi.spyOn(db.eventTestimonial, 'findMany');
    await loadHomepageSectionData(plan, args); expect(probe).not.toHaveBeenCalled(); expect([tracks.mock.calls.length, days.mock.calls.length, testimonials.mock.calls.length]).toEqual([1, 1, 1]);
    await db.track.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ eventId: input.eventId, name: `Track ${i}`, listed: true })) });
    await db.eventDay.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ eventId: input.eventId, key: `day-${i}`, title: `Day ${i}`, date: input.startDate })) });
    await db.eventTestimonial.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ eventId: input.eventId, authorName: `Guest ${i}`, quote: 'Helpful sessions.', status: 'APPROVED', isHighlighted: true, consentedAt: input.startDate })) });
    for (const isDefault of [true, false]) for (const scheduleStatus of ['DRAFT', 'PUBLISHED'] as const) {
      await db.event.update({ where: { id: input.eventId }, data: { scheduleStatus } });
      probe.mockClear(); tracks.mockClear(); days.mockClear(); testimonials.mockClear();
      const data = await loadHomepageSectionData(plan.map(row => ({ ...row, isDefault })), args); expect(tracks.mock.lastCall?.[0]?.take).toBe(16); expect(days.mock.lastCall?.[0]?.select?.eventDays).toMatchObject({ take: 16 }); expect(probe).not.toHaveBeenCalled(); expect([tracks.mock.calls.length, days.mock.calls.length, testimonials.mock.calls.length]).toEqual([1, 1, 1]); expect(data.testimonials).toHaveLength(isDefault ? 8 : 20); expect(testimonials.mock.lastCall?.[0]?.take).toBe(isDefault ? 8 : 100); expect(data.tracks).toHaveLength(scheduleStatus === 'DRAFT' ? 0 : 16); expect(data.programDays?.rows ?? []).toHaveLength(scheduleStatus === 'DRAFT' ? 0 : 16); expect((await loadTracksData(args)).tracks).toHaveLength(scheduleStatus === 'DRAFT' ? 0 : 16);
      expect((await loadProgramDaysData(args)).programDays?.rows ?? []).toHaveLength(scheduleStatus === 'DRAFT' ? 0 : 16);
    }
    const publication = vi.spyOn(publicListing, 'publicEventListingWhere').mockReturnValue({ AND: [{ status: { in: [] } }] });
    try { const data = await loadHomepageSectionData(plan, args);
      expect(data.tracks).toEqual([]); expect(data.programDays).toBeUndefined(); expect(data.testimonials).toEqual([]);
    } finally { publication.mockRestore(); }
    const schedule = publishedScheduleWhere.OR; publishedScheduleWhere.OR = [{ scheduleStatus: null }];
    try { const data = await loadHomepageSectionData(plan, args);
      expect(data.tracks).toEqual([]); expect(data.programDays).toBeUndefined(); expect(data.testimonials).toHaveLength(8);
    } finally { publishedScheduleWhere.OR = schedule; }
    probe.mockRestore(); tracks.mockRestore(); days.mockRestore(); testimonials.mockRestore();
  });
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
      const row = await db.registration.create({ data: { eventId: input.eventId, ticketTypeId: ticket.id, firstName: 'Capacity', lastName: 'Fixture', email: 'capacity@example.test', status, createdAt: at(age), inventoryExpiresAt } });
      const page = await db.event.findUniqueOrThrow({ where: { id: input.eventId }, include: { _count: { select: { registrations: { where: occupyingInventoryWhere({}, now) } } } } });
      expect(page._count.registrations, JSON.stringify([status, age, inventoryExpiresAt])).toBe(Number(occupies)); expect(await db.registration.count({ where: occupyingInventoryWhere({ eventId: input.eventId }, now) })).toBe(page._count.registrations);
      await db.registration.delete({ where: { id: row.id } });
    }
  });
  it('renders full-event shell and session CTAs from confirmed and active-pending PostgreSQL inventory', async () => {
    const { db, input, session } = await fixture();
    await db.ticketType.create({ data: { eventId: input.eventId, name: 'Available tier', price: 100, quantity: 100 } });
    const talk = await db.session.create({ data: { ...session, sessionType: 'WORKSHOP', workshopMaterials: { create: { title: 'Workbook', url: 'https://example.test/workbook', isGated: true } } } });
    const comp = await db.ticketType.create({ data: { eventId: input.eventId, name: 'Speaker comp', price: 0, quantity: 10, isComped: true } });
    const registration = await db.registration.create({ data: { eventId: input.eventId, ticketTypeId: comp.id, firstName: 'Capacity', lastName: 'Fixture', email: 'capacity@example.test', status: 'PENDING', inventoryExpiresAt: new Date(Date.now() + 600000) } });
    for (const externalTicketUrl of [null, 'https://tickets.example/event']) {
      const event = await db.event.update({ where: { id: input.eventId }, data: { status: 'PUBLISHED', totalCapacity: 1, ticketSaleOpen: true, externalTicketUrl } });
      state.slug = event.slug;
      for (const status of ['CONFIRMED', 'PENDING', 'CANCELLED'] as const) {
        await db.registration.update({ where: { id: registration.id }, data: { status } });
        const brand = await getPublicBrand(event.slug);
        const detail = await ScheduleSessionPage({ params: Promise.resolve({ eventSlug: event.slug, sessionId: talk.id }) });
        for (const presentation of ['compact', 'brand']) {
          const html = renderToStaticMarkup(createElement(PublicLayoutClient, { initialBrand: brand!, siteChrome: parseSiteChrome({ presentation }) }, detail));
          expect(html.includes(`href="${externalTicketUrl ?? `/events/${event.slug}/register`}"`)).toBe(status === 'CANCELLED' || Boolean(externalTicketUrl));
          if (status !== 'CANCELLED') expect(html).not.toContain(`href="/events/${event.slug}/register"`);
        }
      }
    }
  });
  it('does not let speakerless sessions consume the preview budget', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 1100 }, () => ({ ...session, speakerName: '\t\u00a0' })) });
    await db.session.createMany({ data: Array.from({ length: 8 }, (_, i) => ({ ...session, speakerName: `Person ${i}` })) });
    const raw = vi.spyOn(db, '$queryRaw'); expect(await loadEventFeaturedSpeakers(input)).toHaveLength(8); expect(await raw.mock.results[0].value).toHaveLength(8);
    const query = raw.mock.calls[0][0] as Prisma.Sql; raw.mockRestore();
    const noPresence = new Prisma.Sql(query.strings.map(part => part.replace(`AND (btrim(coalesce(s."speakerName", ''), r.ws) <> '' OR p.id IS NOT NULL)`, '')), query.values);
    expect(await db.$queryRaw(noPresence)).not.toEqual(await loadEventFeaturedSpeakers(input));
  });
  it('returns eight unique reachable people after repeated speakers and a five-person panel, with bounded transfer', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 4000 }, (_, i) => ({ ...session, speakerName: ['Ada  Lovelace', ' ADA Lovelace ', 'Bob', 'Cara'][i % 4] })) });
    await db.session.create({ data: { ...session, speakerName: 'A panel', speakers: { create: ['Ada Lovelace', 'Bob', 'Cara', 'Dan', 'Eve'].map((name, displayOrder) => ({ name, displayOrder })) } } });
    await db.session.createMany({ data: ['Fay', 'Gus', 'Hal', 'Ivy'].map(speakerName => ({ ...session, speakerName })) });
    const raw = vi.spyOn(db, '$queryRaw');
    const result = await loadEventFeaturedSpeakers(input);
    expect(result).toHaveLength(8); expect(new Set(result.map(person => strictSpeakerNameKey(person.name))).size).toBe(8); expect(result.some(person => person.name === 'Fay')).toBe(true); expect(await loadEventFeaturedSpeakers(input)).toEqual(result);
    const read = vi.spyOn(db.session, 'findMany');
    expect(read.mock.calls.every(([args]) => typeof args?.take === 'number' && args.take <= 8)).toBe(true); expect(raw).toHaveBeenCalledTimes(2);
    for (const result of raw.mock.results) expect((await result.value as unknown[]).length).toBeLessThanOrEqual(8);
    for (const [query] of raw.mock.calls) {
      expect((query as Prisma.Sql).text).not.toMatch(/SELECT [sp]\.\*/); expect(Buffer.byteLength(JSON.stringify((query as Prisma.Sql).values))).toBeLessThan(20000); expect((query as { text: string }).text).toContain('s."endTime" > s."startTime"'); expect((query as Prisma.Sql).text).toMatch(/LIMIT \$\d+/); expect((query as Prisma.Sql).values.at(-1)).toBe(PUBLIC_PREVIEW_BUDGETS.featuredSpeakers.fetched);
    }
    const query = raw.mock.calls[0][0] as Prisma.Sql;
    read.mockRestore(); raw.mockRestore();
    const sessions = await db.session.findMany({ where: { eventId: input.eventId }, take: 5000, orderBy: [{ sessionType: 'asc' }, { speakerName: 'asc' }, { startTime: 'asc' }, { id: 'asc' }], include: { speakers: { orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }] } } }); const directory = new Map<string, (typeof result)[number]>();
    for (const session of sessions) for (const person of directorySpeakerIdentities(session)) { const key = strictSpeakerNameKey(person.name); if (!directory.has(key)) directory.set(key, { name: person.name, photo: person.photo, title: person.jobTitle, company: person.organization }); } expect(result).toEqual([...directory.values()].slice(0, 8));
    const unbounded = new Prisma.Sql(query.strings.map(part => part.replace('LIMIT ', 'OFFSET ')), [...query.values.slice(0, -1), 0]);
    expect((await db.$queryRaw<unknown[]>(unbounded)).length).toBeGreaterThan(8);
    const plan = await db.$queryRaw(Prisma.sql`EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${query}`); const nodes = JSON.stringify(plan);
    expect(plan).toMatchObject([{ 'QUERY PLAN': [{ Plan: { 'Node Type': 'Limit', 'Actual Loops': 1 } }] }]); expect(nodes).not.toContain('SubPlan');
  });
  it('orders the bounded roster deterministically by session type and speaker name', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: [['KEYNOTE', 'Keynote'], ['TALK', 'Zulu'], ['TALK', 'Alpha'], ['PANEL', 'Panel']] .map(([sessionType, speakerName]) => ({ ...session, sessionType: sessionType as 'TALK', speakerName })) });
    expect((await loadEventFeaturedSpeakers(input)).map(person => person.name)).toEqual(['Alpha', 'Zulu', 'Keynote', 'Panel']); });
  it('preserves trimmed snapshot fields and flat-field ownership for panel people', async () => {
    const { db, input, session } = await fixture();
    await db.session.create({ data: { ...session, speakerName: 'Owner', speakerPhoto: ' /owner.png ', speakerTitle: '\tHost\t', speakerCompany: ' Origin ',
      speakers: { create: [{ name: 'Owner', imageUrl: '\u00a0', title: '\t', displayOrder: 0 }, { name: 'Other', title: '\tGuest\t', displayOrder: 1 }] } } });
    expect(await loadEventFeaturedSpeakers(input)).toEqual([{ name: 'Owner', photo: '/owner.png', title: 'Host', company: 'Origin' }, { name: 'Other', photo: null, title: 'Guest', company: null }]);
  });
  it('collapses case and internal whitespace while keeping different speaker identities', async () => {
    const { db, input, session } = await fixture(); await db.session.createMany({ data: ['Ada  Lovelace', ' ADA Lovelace ', 'Ada\tLovelace', 'Ada Lovelace II'].map(speakerName => ({ ...session, speakerName })) });
    expect((await loadEventFeaturedSpeakers(input)).map(person => strictSpeakerNameKey(person.name)).sort()).toEqual(['ada lovelace', 'ada lovelace ii']); });
  it('deduplicates Unicode identities before the bound without merging distinct lowercase keys', async () => {
    const { db, input, session } = await fixture(); const names = ['José', 'josé', 'JOSÉ', 'İpek', 'ipek', 'ΟΣ', 'οσ', 'Pia', 'Rae', 'Zoe'];
    await db.session.createMany({ data: names.map(speakerName => ({ ...session, speakerName })) });
    const read = vi.spyOn(db, '$queryRaw'); const result = await loadEventFeaturedSpeakers(input);
    expect(result).toHaveLength(8); expect(result.map(p => strictSpeakerNameKey(p.name)).sort()).toEqual([...new Set(names.map(strictSpeakerNameKey))].sort()); expect(read).toHaveBeenCalledTimes(1); expect(await read.mock.results[0].value).toHaveLength(new Set(names.map(strictSpeakerNameKey)).size);
    read.mockRestore();
  });
  it('matches ECMAScript casing and context for every cased or case-ignorable Unicode scalar', async () => {
    const { db, input, session } = await fixture(); const names = ['  José\t Lovelace\u00a0', 'İ', 'i', 'ΟΣ', 'οσ', 'AΣΣ', 'AΣ AΣ', 'A\ufeffΣ', 'AΣ\ufeffA'];
    for (let cp = 1; cp <= 0x10ffff; cp++) { const char = String.fromCodePoint(cp);
      if (/\p{Cased}|\p{Case_Ignorable}/u.test(char)) names.push(char, `A${char}Σ`, `AΣ${char}`, `AΣ${char}A`); }
    const inputs = Array.from({ length: Math.ceil(names.length / 4) }, () => ({ ...input, eventId: randomUUID() }));
    await db.event.createMany({ data: inputs.map(i => ({ id: i.eventId, slug: i.eventId, name: 'Unicode', startDate: i.startDate, endDate: i.endDate })) });
    const sources = names.flatMap((name, index) => [name, strictSpeakerNameKey(name)].map(alias => ({ ...session, eventId: inputs[Math.floor(index / 4)].eventId, speakerName: `${index} ${alias}` })));
    for (let i = 0; i < sources.length; i += 500) await db.session.createMany({ data: sources.slice(i, i + 500) });
    const rows: { name: string; key: string }[] = []; const raw = vi.spyOn(db, '$queryRaw');
    for (const [index, input] of inputs.entries()) { const people = await loadEventFeaturedSpeakers(input); expect(await raw.mock.results.at(-1)!.value).toHaveLength(Math.min(4, names.length - index * 4)); for (const person of people) rows.push({ name: names[parseInt(person.name, 10)], key: strictSpeakerNameKey(person.name).replace(/^\d+ ?/, '') }); } raw.mockRestore();
    expect(rows).toHaveLength(names.length); for (const row of rows) expect(row.key, JSON.stringify(row.name)).toBe(strictSpeakerNameKey(row.name));
  }, 120000);
  it('omits a panel split by the source bound instead of borrowing its absent owner snapshot', async () => {
    const { db, input, session } = await fixture(); const budget = PUBLIC_PREVIEW_BUDGETS.featuredSpeakers; const names = ['Guest', 'Other', ...Array.from({ length: 6 }, (_, i) => `Guest ${i}`), 'Owner'];
    await db.session.create({ data: { ...session, speakerName: 'Owner', speakerPhoto: '/owner.png', speakers: { create: names.map((name, displayOrder) => ({ name, displayOrder })) } } });
    expect(await loadEventFeaturedSpeakers(input)).toEqual(names.slice(0, 8).map(name => ({ name, photo: null, title: null, company: null }))); Object.assign(PUBLIC_PREVIEW_BUDGETS, { featuredSpeakers: { shown: 8, fetched: 3 } });
    try { expect(await loadEventFeaturedSpeakers(input)).toEqual([]); } finally { Object.assign(PUBLIC_PREVIEW_BUDGETS, { featuredSpeakers: budget }); }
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
    expect(preview).toEqual(rows ? [expected, other] : [expected]); expect(directorySpeakerIdentities(row)[0]).toMatchObject({ photo: expected.photo, jobTitle: expected.title, organization: expected.company });
    const profile = await findPublicEventSpeaker(row.event.slug, slugify('Flat Owner')); expect(profile?.display).toMatchObject({ photo: expected.photo, jobTitle: expected.title, company: expected.company });
  });
  it('keeps existence and teaser exact for empty identities, publication, event isolation and window boundaries', async () => {
    const { db, input, session } = await fixture(); const foreign = await fixture(); state.client = db;
    await db.session.create({ data: { ...foreign.session, speakerName: 'Foreign' } });
    for (const patch of [{ speakerName: '   ' }, { isPublished: false }, { sessionType: 'BREAK' as const }, { endTime: session.startTime },
      { endTime: new Date('2027-04-30') }, { startTime: new Date('2027-04-30') }, { endTime: new Date('2027-05-03') }]) {
      await db.session.create({ data: { ...session, speakerName: 'Ineligible', ...patch } });
      expect(await loadEventFeaturedSpeakers(input)).toEqual([]);
    }
    await db.session.create({ data: { ...session, speakerName: null, speakers: { create: { name: 'Boundary Speaker', displayOrder: 0 } } } });
    expect((await loadEventFeaturedSpeakers(input)).map(person => person.name)).toEqual(['Boundary Speaker']); expect(await loadEventFeaturedSpeakers({ ...input, scheduleStatus: 'DRAFT' })).toEqual([]);
  });
}, { runChild: createSetsidPostgresRunner() });
