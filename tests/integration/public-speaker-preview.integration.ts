/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
import { loadEventFeaturedSpeakers } from '@/lib/public-preview-queries';
import { hasEventPublicSpeakerRoster } from '@/lib/public-speaker-roster';
import { strictSpeakerNameKey } from '@/lib/speaker-display';

describeWithPostgres('bounded public speaker selection (#726)', getDb => {
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    const event = await db.event.create({ data: { slug: randomUUID(), name: 'Preview proof',
      startDate: new Date('2027-05-01'), endDate: new Date('2027-05-02'), scheduleStatus: 'PUBLISHED' } });
    const input = { eventId: event.id, startDate: event.startDate, endDate: event.endDate, scheduleStatus: event.scheduleStatus };
    const session = { eventId: event.id, title: 'Talk', startTime: event.startDate, endTime: event.endDate, isPublished: true, sessionType: 'TALK' as const };
    return { db, input, session };
  }
  it('returns eight unique reachable people after repeated speakers and a five-person panel, with bounded transfer', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 400 }, (_, i) => ({ ...session, speakerName: ['Ada  Lovelace', ' ADA Lovelace ', 'Bob', 'Cara'][i % 4] })) });
    await db.session.create({ data: { ...session, speakerName: 'A panel', speakers: { create: ['Ada Lovelace', 'Bob', 'Cara', 'Dan', 'Eve'].map((name, displayOrder) => ({ name, displayOrder })) } } });
    await db.session.createMany({ data: ['Fay', 'Gus', 'Hal', 'Ivy'].map(speakerName => ({ ...session, speakerName })) });
    const raw = vi.spyOn(db, '$queryRaw');
    const result = await loadEventFeaturedSpeakers(input);
    expect(result).toHaveLength(8);
    expect(new Set(result.map(person => strictSpeakerNameKey(person.name))).size).toBe(8);
    expect(result.some(person => person.name === 'Fay')).toBe(true);
    expect(await loadEventFeaturedSpeakers(input)).toEqual(result);
    const read = vi.spyOn(db.session, 'findMany');
    expect(await hasEventPublicSpeakerRoster(input)).toBe(true);
    expect(read.mock.calls.every(([args]) => typeof args?.take === 'number' && args.take <= 16)).toBe(true);
    expect(raw).toHaveBeenCalledTimes(3);
    for (const result of raw.mock.results) expect((await result.value as unknown[]).length).toBeLessThanOrEqual(8);
    for (const [query] of raw.mock.calls) {
      expect((query as { text: string }).text).toContain('s."endTime" > s."startTime"');
      expect((query as { text: string }).text).toContain('LIMIT 8');
    }
    read.mockRestore(); raw.mockRestore();
  });
  it('preserves trimmed snapshot fields and flat-field ownership for panel people', async () => {
    const { db, input, session } = await fixture();
    await db.session.create({ data: { ...session, speakerName: 'Owner', speakerPhoto: ' /owner.png ', speakerTitle: '\tHost\t', speakerCompany: ' Origin ',
      speakers: { create: [{ name: 'Owner', imageUrl: '\u00a0', title: '\t', displayOrder: 0 }, { name: 'Other', title: '\tGuest\t', displayOrder: 1 }] } } });
    expect(await loadEventFeaturedSpeakers(input)).toEqual([
      { name: 'Owner', photo: '/owner.png', title: 'Host', company: 'Origin' },
      { name: 'Other', photo: null, title: 'Guest', company: null },
    ]);
  });
  it('collapses case and internal whitespace while keeping different speaker identities', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: ['Ada  Lovelace', ' ADA Lovelace ', 'Ada\tLovelace', 'Ada Lovelace II'].map(speakerName => ({ ...session, speakerName })) });
    expect((await loadEventFeaturedSpeakers(input)).map(person => strictSpeakerNameKey(person.name)).sort()).toEqual(['ada lovelace', 'ada lovelace ii']);
  });
  it('never fetches a large roster for existence and pushes positive duration into SQL', async () => {
    const { db, input, session } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 400 }, () => ({ ...session, speakerName: 'Repeated' })) });
    const read = vi.spyOn(db.session, 'findMany');
    expect(await hasEventPublicSpeakerRoster(input)).toBe(true);
    for (const result of read.mock.results) expect.soft((await result.value).length).toBeLessThanOrEqual(8);
    for (const [args] of read.mock.calls) expect.soft(args?.where?.endTime).toHaveProperty('gt');
    read.mockRestore();
  });
  it('keeps existence and teaser exact for empty identities, publication, event isolation and window boundaries', async () => {
    const { db, input, session } = await fixture();
    const foreign = await fixture(); state.client = db;
    await db.session.create({ data: { ...foreign.session, speakerName: 'Foreign' } });
    for (const patch of [{ speakerName: '   ' }, { isPublished: false }, { sessionType: 'BREAK' as const },
      { endTime: session.startTime }, { endTime: new Date('2027-04-30') },
      { startTime: new Date('2027-04-30') }, { endTime: new Date('2027-05-03') }]) {
      await db.session.create({ data: { ...session, speakerName: 'Ineligible', ...patch } });
      expect(await hasEventPublicSpeakerRoster(input)).toBe(false);
      expect(await loadEventFeaturedSpeakers(input)).toEqual([]);
    }
    await db.session.create({ data: { ...session, speakerName: null, speakers: { create: { name: 'Boundary Speaker', displayOrder: 0 } } } });
    expect(await hasEventPublicSpeakerRoster(input)).toBe(true);
    expect((await loadEventFeaturedSpeakers(input)).map(person => person.name)).toEqual(['Boundary Speaker']);
    expect(await hasEventPublicSpeakerRoster({ ...input, scheduleStatus: 'DRAFT' })).toBe(false);
    expect(await loadEventFeaturedSpeakers({ ...input, scheduleStatus: 'DRAFT' })).toEqual([]);
  });
}, { runChild: createSetsidPostgresRunner() });
