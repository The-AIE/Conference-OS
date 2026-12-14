/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { publicSpeakerPeerFake } from '../helpers/public-speaker-peer-fake';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';

it('makes fixture delegates honor named rows, eligibility, cursor and limit', () => {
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
  const query = (cursor?: string) => ({ sql: 'SELECT s.id FROM "Session" s',
    values: [null, null, null, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, event.id, 'ada lovelace', ...(cursor ? [cursor] : []), 100] });
  expect(publicSpeakerPeerFake(query(), candidates, [event])).toEqual(sessions.slice(0, 100).map(({ id }) => ({ id })));
  expect(publicSpeakerPeerFake(query(sessions[99].id), candidates, [event])).toEqual([
    ...sessions.slice(100).map(({ id }) => ({ id })), { id: 'row-match' },
  ]);
  expect(publicSpeakerPeerFake(query('row-match'), candidates, [event])).toEqual([]);
  for (const change of [{ status: 'DRAFT' }, { status: 'CANCELLED' }, { visibility: 'PRIVATE' }, { scheduleStatus: 'DRAFT' }]) {
    expect(publicSpeakerPeerFake(query(), candidates, [{ ...event, ...change }])).toEqual([]);
  }
  expect(publicSpeakerPeerFake(query(), sessions.slice(0, 1), [event], [{ sessionId: base.id, name: 'Grace Hopper' }])).toEqual([]);
});
