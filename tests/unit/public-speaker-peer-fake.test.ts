/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
import { publicSpeakerPeerFake } from '../helpers/public-speaker-peer-fake';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';

import { findPublicEventSpeaker } from '@/lib/public-speaker-session';
import { Prisma } from '@prisma/client';
import { speakerPeerQuery, speakerSqlRules } from '@/lib/public-speaker-sql';
const mocks = vi.hoisted(() => ({ first: vi.fn(), raw: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { session: { findFirst: mocks.first }, $queryRaw: mocks.raw } }));
async function peerQuery() {
  mocks.first.mockResolvedValue({ id: 'fixture-session', eventId: 'fixture', speakerName: 'Ada Lovelace',
    startTime: new Date(0), endTime: new Date(1), event: {} });
  mocks.raw.mockResolvedValue([]);
  await findPublicEventSpeaker('fixture', 'fixture-session');
  return mocks.raw.mock.lastCall![0] as Prisma.Sql;
}

it('makes fixture delegates honor named rows and eligibility in one complete read', async () => {
  const start = new Date('2099-06-01T10:00:00Z');
  const end = new Date('2099-06-01T11:00:00Z');
  const event = { id: 'fixture', status: 'PUBLISHED', visibility: 'PUBLIC', scheduleStatus: 'PUBLISHED', startDate: start, endDate: end };
  const sessions = Array.from({ length: 105 }, (_, i) => ({ id: `peer-${String(i).padStart(3, '0')}`, eventId: event.id,
    speakerName: 'Ada Lovelace', sessionType: 'TALK', isPublished: true, startTime: start, endTime: end }));
  const base = sessions[0];
  const candidates = [...sessions,
    { ...base, id: 'row-match', speakerName: 'Stale label', speakers: [{ name: ' ADA\t Lovelace ' }] },
    { ...base, id: 'stale', speakers: [{ name: 'Grace Hopper' }] },
    { ...base, id: 'unpublished', isPublished: false },
    { ...base, id: 'foreign', eventId: 'foreign' },
    { ...base, id: 'before', startTime: new Date(start.getTime() - 1) },
    { ...base, id: 'after', endTime: new Date(end.getTime() + 1) },
    { ...base, id: 'zero', endTime: start },
    ...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES.map((sessionType) => ({ ...base, id: sessionType, sessionType })),
  ];
  const query = await peerQuery();
  expect(publicSpeakerPeerFake(query, candidates, [event]).map(({ id }) => ({ id }))).toEqual([
    ...sessions.map(({ id }) => ({ id })), { id: 'row-match' },
  ]);
  for (const change of [{ status: 'DRAFT' }, { status: 'CANCELLED' }, { visibility: 'PRIVATE' }, { scheduleStatus: 'DRAFT' }]) {
    expect(publicSpeakerPeerFake(query, candidates, [{ ...event, ...change }])).toEqual([]);
  }
  expect(publicSpeakerPeerFake(query, sessions.slice(0, 1), [event], [{ sessionId: base.id, name: 'Grace Hopper' }])).toEqual([]);
});

it('fails clearly when a rules parameter is inserted or reordered instead of returning an empty result', async () => {
  const query = await peerQuery();
  const rules = speakerSqlRules();
  const reordered = Prisma.sql`SELECT ${rules.values[1]}::text upper, ${rules.values[0]}::text w,
 ${rules.values[2]}::text lower, ${rules.values[3]}::text[] excluded`;
  for (const replacement of [Prisma.sql`${rules}, ${'extra'}::text extra`, reordered]) {
    const mutated = { sql: query.sql.replace(rules.sql, replacement.sql),
      values: [...replacement.values, ...query.values.slice(rules.values.length)] };
    expect(() => publicSpeakerPeerFake(mutated, [], [])).toThrow('Unexpected fixture peer SQL contract');
  }
});

it('accepts harmless SQL whitespace and rejects changed eligibility or bound identity parameters', async () => {
  const query = await peerQuery();
  expect(publicSpeakerPeerFake({ sql: query.sql.replace(/\s+/g, ' ').trim(), values: query.values }, [], [])).toEqual([]);
  expect(() => publicSpeakerPeerFake({ sql: query.sql.replace('s."isPublished" = true', 's."isPublished" = false'), values: query.values }, [], []))
    .toThrow('Unexpected fixture peer SQL contract');
  expect(() => publicSpeakerPeerFake({ sql: query.sql, values: [...query.values, 'extra'] }, [], []))
    .toThrow('Unexpected fixture peer SQL contract');
});


it('binds named inputs correctly when the production rules builder adds a parameter', async () => {
  const tag = Prisma.sql;
  const spy = vi.spyOn(Prisma, 'sql').mockImplementation((strings, ...values) => {
    const fragment = tag(strings, ...values);
    return strings[1]?.includes('::text w') ? tag`${fragment}, ${'new rule'}::text extra` : fragment;
  });
  try {
    const query = speakerPeerQuery('fixture', 'ada');
    expect(query.values).toContain('new rule');
    const event = { id: 'fixture', status: 'PUBLISHED' };
    const row = { id: 'match', eventId: event.id, speakerName: 'Ada', isPublished: true, startTime: new Date(0), endTime: new Date(1) };
    expect(publicSpeakerPeerFake(query, [row], [event])).toEqual([{ ...row, speakers: [], event }]);
  } finally { spy.mockRestore(); }
});


it('returns the same complete ordered lineup from embedded and separate fixture tables', async () => {
  const query = await peerQuery();
  const event = { id: 'fixture', status: 'PUBLISHED' };
  const speakers = ['a', 'B', '\u{10000}', '\uE000'].map((id) => ({ id, sessionId: 'match', name: id === 'a' ? '---' : 'Ada Lovelace', displayOrder: 0 }));
  const row = { id: 'match', eventId: event.id, speakerName: 'Stale', isPublished: true, startTime: new Date(0), endTime: new Date(1), speakers };
  const result = publicSpeakerPeerFake(query, [row], [event]);
  expect(result).toEqual(publicSpeakerPeerFake(query, [row], [event], speakers));
  expect((result[0].speakers as typeof speakers).map(({ id }) => id)).toEqual(['B', 'a', '\uE000', '\u{10000}']);
  expect(row.speakers.map(({ id }) => id)).toEqual(['a', 'B', '\u{10000}', '\uE000']);
});
