/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import ProfilePage, { generateMetadata } from '@/app/(public)/events/[eventSlug]/speakers/[speakerId]/page';
import { loadPublicSpeakerRoster } from '@/lib/public-speaker-roster';
import type { Prisma } from '@prisma/client';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';

const mocks = vi.hoisted(() => ({ first: vi.fn(), many: vi.fn(), raw: vi.fn(), profile: vi.fn(), event: vi.fn(), quotes: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  session: { findFirst: mocks.first, findMany: mocks.many },
  $queryRaw: mocks.raw, userProfile: { findMany: mocks.profile },
  event: { findUnique: mocks.event }, sessionPullQuote: { findMany: mocks.quotes },
} }));
vi.mock('@/lib/public-speaker-people', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/public-speaker-people')>();
  return { ...actual, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES: [...actual.PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, 'KEYNOTE'] };
});
const start = new Date('2099-06-01T10:00:00Z');
const end = new Date('2099-06-01T11:00:00Z');
const event = { name: 'Roster gathering', timezone: 'UTC', slug: 'flat-speakers', status: 'PUBLISHED', visibility: 'PUBLIC',
  scheduleStatus: 'PUBLISHED', startDate: start, endDate: end };
const session = (id: string, speakerName = 'Ada Lovelace') => ({
  id, title: `Appearance ${id}`, sessionType: 'TALK', eventId: 'event-flat', event, speakerName, speakerTitle: `Owned ${id}`, speakerClerkUserId: null,
  startTime: start, endTime: end, speakers: [],
});

beforeEach(() => vi.resetAllMocks());

it('uses one canonical key for either flat entry while preserving each owned snapshot', async () => {
  const peers = [session('first'), session('second', '  ada\t  LOVELACE ')];
  mocks.raw.mockResolvedValue(peers.map(({ id }) => ({ id })));
  mocks.many.mockResolvedValue(peers);
  for (const own of peers) {
    mocks.first.mockResolvedValue(own);
    const result = await findPublicEventSpeaker(event.slug, own.id);
    expect(result?.sessions.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(result?.display.jobTitle).toBe(own.speakerTitle);
    const query: Prisma.Sql = mocks.raw.mock.lastCall![0];
    expect(query.values[4]).toBe('event-flat');
    expect(query.values[5]).toBe('ada lovelace');
    expect(query.values).toHaveLength(6);
    expect(mocks.many).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { eventId: 'event-flat', id: { in: ['first', 'second'] }, isPublished: true,
        sessionType: { notIn: ['BREAK', 'LUNCH', 'NETWORKING', 'KEYNOTE'] } }, take: 2,
    }));
  }
  expect(mocks.profile).not.toHaveBeenCalled();
});

it('rechecks changed names, named rows, event privacy and eligibility after hydrating flat peers', async () => {
  const own = session('first');
  const changes = [
    session('changed-name', 'Grace Hopper'),
    { ...session('new-row'), speakers: [{ name: 'Grace Hopper', displayOrder: 0 }] },
    { ...session('private'), event: { ...event, visibility: 'PRIVATE' } },
    { ...session('draft'), event: { ...event, status: 'DRAFT' } },
    { ...session('schedule'), event: { ...event, scheduleStatus: 'DRAFT' } },
    { ...session('outside'), endTime: new Date(end.getTime() + 1) },
    { ...session('empty-duration'), endTime: start },
  ];
  mocks.first.mockResolvedValue(own);
  mocks.raw.mockResolvedValue([own, ...changes].map(({ id }) => ({ id })));
  mocks.many.mockResolvedValue([own, ...changes]);
  const result = await findPublicEventSpeaker(event.slug, own.id);
  expect(result?.sessions.map(({ id }) => id)).toEqual(['first']);
  expect(result?.display.jobTitle).toBe('Owned first');
  expect(mocks.profile).not.toHaveBeenCalled();
});

it('keeps matching named rows through both session IDs and the slug while rejecting stale hydrated identities', async () => {
  const flat = session('first');
  const mixed = { ...session('second', '  ada\tLOVELACE '), speakers: [
    { name: '\u00a0ADA  Lovelace\ufeff', displayOrder: 0, title: 'Row-owned title' },
    { name: 'Grace Hopper', displayOrder: 1, title: 'Unrelated title' },
  ] };
  const stale = { ...session('stale'), speakers: [{ name: 'Grace Hopper', displayOrder: 0 }] };
  const different = session('different', 'Ada Lovelace Jr');
  // Simulate candidates that acquired unrelated identities after the SQL read.
  mocks.raw.mockResolvedValue([flat, mixed, stale, different].map(({ id }) => ({ id })));
  mocks.many.mockResolvedValue([flat, mixed, stale, different]);
  mocks.event.mockResolvedValue(event);
  for (const [key, own, title] of [
    [flat.id, flat, flat.speakerTitle],
    [mixed.id, mixed, 'Row-owned title'],
    ['ada-lovelace', null, flat.speakerTitle],
  ] as const) {
    mocks.first.mockResolvedValue(own);
    const result = await findPublicEventSpeaker(event.slug, key);
    expect(result?.sessions.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(result?.display.jobTitle).toBe(title);
  }
  expect(mocks.profile).not.toHaveBeenCalled();
});

it('consumes one SQL authority for canonical keys, usable names and public eligibility in both consumers', () => {
  for (const file of ['public-speaker-roster', 'public-speaker-session']) {
    const source = readFileSync(`src/lib/${file}.ts`, 'utf8');
    expect(source).toContain("from '@/lib/public-speaker-sql'");
    for (const authority of ['speakerSqlRules', 'speakerNameKeySql', 'publicSpeakerEligibilitySql', 'usableSpeakerNameSql']) {
      expect(source).toContain(`${authority}(`);
    }
    expect(source).not.toContain('translate(regexp_replace');
    expect(source).not.toContain("e.status IN ('PUBLISHED', 'COMPLETED')");
    expect(source).not.toContain("'[A-Za-z0-9]'");
  }
});
it('binds the shared excluded types in both SQL consumers and hydration', async () => {
  const own = session('first');
  mocks.first.mockResolvedValue(own);
  mocks.many.mockResolvedValue([own]);
  mocks.raw.mockResolvedValue([{ id: own.id }]);
  await findPublicEventSpeaker(event.slug, own.id);
  const excluded = ['BREAK', 'LUNCH', 'NETWORKING', 'KEYNOTE'];
  expect(mocks.raw.mock.lastCall![0].values).toContainEqual(excluded);
  expect(mocks.many.mock.lastCall![0].where.sessionType.notIn).toEqual(excluded);
  mocks.raw.mockResolvedValue([]);
  await loadPublicSpeakerRoster('event-flat');
  expect(mocks.raw.mock.lastCall![0].values).toContainEqual(excluded);
});
it('uses the same clean canonical heading, slug, metadata and pull-quote alt for both IDs and the slug', async () => {
  const peers = [session('first', ' Ada Lovelace '), session('second', ' ada\t LOVELACE ')];
  mocks.raw.mockResolvedValue(peers.map(({ id }) => ({ id })));
  mocks.many.mockResolvedValue(peers);
  mocks.event.mockResolvedValue(event);
  mocks.quotes.mockResolvedValue([{ id: 'quote-fixture', session: { title: 'Appearance first' } }]);
  for (const own of [...peers, null]) {
    mocks.first.mockResolvedValue(own);
    const key = own?.id ?? 'ada-lovelace';
    const result = await findPublicEventSpeaker(event.slug, key);
    expect(result).toMatchObject({ speakerName: 'Ada Lovelace', speakerSlug: 'ada-lovelace' });
    expect(result?.sessions.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(result?.display.jobTitle).toBe(own?.speakerTitle ?? peers[0].speakerTitle);
    const props = { params: Promise.resolve({ eventSlug: event.slug, speakerId: key }) };
    expect(await generateMetadata(props)).toEqual({ title: 'Ada Lovelace — Roster gathering',
      description: 'Speaker profile for Ada Lovelace at Roster gathering' });
    const html = renderToStaticMarkup(await ProfilePage(props));
    expect(html).toContain('id="ada-lovelace"');
    expect(html).toMatch(/<h1[^>]*>Ada Lovelace<\/h1>/);
    expect(html).toContain('alt="Pull quote from Ada Lovelace"');
    for (const peer of peers) expect(html).toContain(`Appearance ${peer.id}`);
  }
});
it('loads 1,005 matching peers with one ID query and one hydration query', async () => {
  const peers = Array.from({ length: 1005 }, (_, i) => session(`peer-${String(i).padStart(4, '0')}`));
  mocks.first.mockResolvedValue(peers[0]);
  mocks.raw.mockImplementation(async () => {
    if (mocks.raw.mock.calls.length > 1) throw new Error('Repeated peer ID scan');
    return peers.map(({ id }) => ({ id }));
  });
  mocks.many.mockImplementation(async ({ where }) => peers.filter(({ id }) => where.id.in.includes(id)));
  const result = await findPublicEventSpeaker(event.slug, peers[0].id);
  expect(result?.sessions.map(({ id }) => id)).toEqual(peers.map(({ id }) => id));
  expect(mocks.raw).toHaveBeenCalledTimes(1);
  expect(mocks.many).toHaveBeenCalledTimes(1);
  expect(mocks.many.mock.lastCall![0].take).toBe(peers.length);
});

it('orders all entrypoints by time and C byte order before choosing the canonical appearance', async () => {
  const flat = session('a', ' ada LOVELACE ');
  const first = { ...session('B', ' Ada Lovelace '), speakers: [{ name: ' Ada Lovelace ', title: 'Row title' }] };
  const peers = [session('𐀀'), session('\ue000'), flat, first];
  mocks.raw.mockResolvedValue(peers.map(({ id }) => ({ id })));
  mocks.many.mockResolvedValue(peers);
  mocks.event.mockResolvedValue(event);
  for (const own of [flat, first, null]) {
    mocks.first.mockResolvedValue(own);
    const result = await findPublicEventSpeaker(event.slug, own?.id ?? 'ada-lovelace');
    expect(result?.sessions.map(({ id }) => id)).toEqual(['B', 'a', '\ue000', '𐀀']);
    expect(result).toMatchObject({ speakerName: 'Ada Lovelace', speakerSlug: 'ada-lovelace' });
  }
});

it('encodes each sortable session ID at most once, never once per comparison', async () => {
  const peers = Array.from({ length: 100 }, (_, i) => session(`peer-${(i * 37) % 100}`));
  mocks.first.mockResolvedValue(null);
  mocks.event.mockResolvedValue(event);
  mocks.many.mockResolvedValue(peers);
  const encode = vi.spyOn(Buffer, 'from');
  let count: number;
  try {
    const result = await findPublicEventSpeaker(event.slug, 'ada-lovelace');
    count = encode.mock.calls.filter(([value]) => typeof value === 'string' && value.startsWith('peer-')).length;
    expect(result?.sessions.map(({ id }) => id)).toEqual(peers.map(({ id }) => id).sort());
  } finally { encode.mockRestore(); }
  expect(count).toBeLessThanOrEqual(peers.length);
});
it('returns null safely when hydration is empty or the source has no usable identity', async () => {
  mocks.raw.mockResolvedValue([]);
  mocks.many.mockResolvedValue([]);
  mocks.event.mockResolvedValue(event);
  for (const own of [session('empty'), session('punctuation', '---'),
    { ...session('cfp', ''), cfpSubmission: { firstName: 'Ada', lastName: 'Lovelace', eventId: 'event-flat' } }]) {
    mocks.first.mockResolvedValue(own);
    await expect(findPublicEventSpeaker(event.slug, own.id)).resolves.toBeNull();
  }
});
