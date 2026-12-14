/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { findPublicEventSpeaker } from '@/lib/public-speaker-session';

const mocks = vi.hoisted(() => ({ first: vi.fn(), many: vi.fn(), raw: vi.fn(), profile: vi.fn(), event: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  session: { findFirst: mocks.first, findMany: mocks.many },
  $queryRaw: mocks.raw, userProfile: { findMany: mocks.profile },
  event: { findUnique: mocks.event },
} }));
const start = new Date('2099-06-01T10:00:00Z');
const end = new Date('2099-06-01T11:00:00Z');
const event = { slug: 'flat-speakers', status: 'PUBLISHED', visibility: 'PUBLIC',
  scheduleStatus: 'PUBLISHED', startDate: start, endDate: end };
const session = (id: string, speakerName = 'Ada Lovelace') => ({
  id, eventId: 'event-flat', event, speakerName, speakerTitle: `Owned ${id}`, speakerClerkUserId: null,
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
    expect(query.values[0]).toBe('event-flat');
    expect(query.values[5]).toBe('ada lovelace');
    expect(query.values.at(-1)).toBe(100);
    expect(mocks.many).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { eventId: 'event-flat', id: { in: ['first', 'second'] }, isPublished: true,
        sessionType: { notIn: ['BREAK', 'LUNCH', 'NETWORKING'] } }, take: 100,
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
