/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  validateApiKey: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindMany: vi.fn(),
  eventCount: vi.fn(),
  eventCreate: vi.fn(),
  eventUpdate: vi.fn(),
  faqFindMany: vi.fn(),
  faqCount: vi.fn(),
  faqCreate: vi.fn(),
  roomFindMany: vi.fn(),
  roomCount: vi.fn(),
  roomCreate: vi.fn(),
  scholarshipFindMany: vi.fn(),
  scholarshipCount: vi.fn(),
  scholarshipCreate: vi.fn(),
}));

vi.mock('@/lib/api-auth', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const original = await importOriginal<typeof import('@/lib/api-auth')>();
  return { ...original, validateApiKey: mocks.validateApiKey };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
      findMany: mocks.eventFindMany,
      count: mocks.eventCount,
      create: mocks.eventCreate,
      update: mocks.eventUpdate,
    },
    faqItem: {
      findMany: mocks.faqFindMany,
      count: mocks.faqCount,
      create: mocks.faqCreate,
    },
    room: {
      findMany: mocks.roomFindMany,
      count: mocks.roomCount,
      create: mocks.roomCreate,
    },
    scholarshipApplication: {
      findMany: mocks.scholarshipFindMany,
      count: mocks.scholarshipCount,
      create: mocks.scholarshipCreate,
    },
    cfpSubmission: { findMany: vi.fn().mockResolvedValue([]) },
    ticketType: { findMany: vi.fn().mockResolvedValue([]) },
    registration: {
      findMany: vi.fn().mockResolvedValue([]),
      groupBy: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  },
}));

import { GET as eventsGET, POST as eventsPOST } from '@/app/api/v1/events/route';
import {
  GET as eventGET,
  PATCH as eventPATCH,
} from '@/app/api/v1/events/[slug]/route';
import {
  GET as faqGET,
  POST as faqPOST,
} from '@/app/api/v1/events/[slug]/faq/route';
import {
  GET as roomsGET,
  POST as roomsPOST,
} from '@/app/api/v1/events/[slug]/rooms/route';
import {
  GET as scholarshipsGET,
  POST as scholarshipsPOST,
} from '@/app/api/v1/events/[slug]/scholarships/route';
import { GET as statsGET } from '@/app/api/v1/events/[slug]/stats/route';

const OTHER_EVENT_AUTH = {
  keyId: 'key-1',
  eventId: 'event-1',
  scopes: [
    'events:read',
    'events:write',
    'faq:read',
    'faq:write',
    'rooms:read',
    'rooms:write',
    'scholarships:read',
    'scholarships:write',
  ],
  mcpRole: null,
};

function req(url: string, body?: Record<string, unknown>) {
  return new NextRequest(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer event-one-key',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const paramsFor = (slug: string) => ({ params: Promise.resolve({ slug }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-2',
    name: 'Event Two',
    venueId: 'venue-2',
  });
  mocks.eventFindMany.mockResolvedValue([]);
  mocks.eventCount.mockResolvedValue(0);
});

describe('v1 events API — partner key event scoping (#494)', () => {
  it('GET /events restricts a scoped key to its own event, never the full list', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    await eventsGET(req('http://localhost/api/v1/events'));
    expect(mocks.eventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'event-1' }) })
    );
  });

  it('POST /events rejects a scoped key from creating a new event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await eventsPOST(
      req('http://localhost/api/v1/events', { name: 'X', slug: 'x', startDate: '2026-01-01', endDate: '2026-01-02' })
    );
    expect(res.status).toBe(403);
    expect(mocks.eventCreate).not.toHaveBeenCalled();
  });

  it('GET /events/[slug] blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await eventGET(
      req('http://localhost/api/v1/events/event-two'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
  });

  it('PATCH /events/[slug] blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await eventPATCH(
      req('http://localhost/api/v1/events/event-two', { name: 'New name' }),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('GET /events/[slug]/faq blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await faqGET(
      req('http://localhost/api/v1/events/event-two/faq'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.faqFindMany).not.toHaveBeenCalled();
  });

  it('POST /events/[slug]/faq blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await faqPOST(
      req('http://localhost/api/v1/events/event-two/faq', {
        question: 'Q',
        answer: 'A',
      }),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.faqCreate).not.toHaveBeenCalled();
  });

  it('GET /events/[slug]/rooms blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await roomsGET(
      req('http://localhost/api/v1/events/event-two/rooms'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.roomFindMany).not.toHaveBeenCalled();
  });

  it('POST /events/[slug]/rooms blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await roomsPOST(
      req('http://localhost/api/v1/events/event-two/rooms', {
        name: 'Room A',
        capacity: 10,
      }),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.roomCreate).not.toHaveBeenCalled();
  });

  it('GET /events/[slug]/scholarships blocks a key scoped to a different event (PII)', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await scholarshipsGET(
      req('http://localhost/api/v1/events/event-two/scholarships'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.scholarshipFindMany).not.toHaveBeenCalled();
  });

  it('POST /events/[slug]/scholarships blocks a key scoped to a different event', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await scholarshipsPOST(
      req('http://localhost/api/v1/events/event-two/scholarships', {
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        category: 'student',
        careerSituation: 'x',
        whyAttending: 'x',
      }),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
  });

  it('GET /events/[slug]/stats blocks a key scoped to a different event (revenue data)', async () => {
    mocks.validateApiKey.mockResolvedValue(OTHER_EVENT_AUTH);
    const res = await statsGET(
      req('http://localhost/api/v1/events/event-two/stats'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(403);
  });

  it('an unscoped (account-level) key may still access any event', async () => {
    mocks.validateApiKey.mockResolvedValue({
      ...OTHER_EVENT_AUTH,
      eventId: null,
    });
    mocks.scholarshipFindMany.mockResolvedValue([]);
    mocks.scholarshipCount.mockResolvedValue(0);
    const res = await scholarshipsGET(
      req('http://localhost/api/v1/events/event-two/scholarships'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(200);
  });

  it('GET /events rejects an oversized page with 422, not a route-level 500', async () => {
    mocks.validateApiKey.mockResolvedValue({
      ...OTHER_EVENT_AUTH,
      eventId: null,
    });
    const res = await eventsGET(
      req(`http://localhost/api/v1/events?page=${'9'.repeat(20)}`)
    );
    expect(res.status).toBe(422);
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it('GET /events rejects a safe page×perPage whose skip overflows, never calling findMany', async () => {
    mocks.validateApiKey.mockResolvedValue({
      ...OTHER_EVENT_AUTH,
      eventId: null,
    });
    const res = await eventsGET(
      req(
        `http://localhost/api/v1/events?page=${Number.MAX_SAFE_INTEGER}&perPage=100`
      )
    );
    expect(res.status).toBe(422);
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it('a key correctly scoped to the requested event may access it', async () => {
    mocks.validateApiKey.mockResolvedValue({
      ...OTHER_EVENT_AUTH,
      eventId: 'event-2',
    });
    mocks.scholarshipFindMany.mockResolvedValue([]);
    mocks.scholarshipCount.mockResolvedValue(0);
    const res = await scholarshipsGET(
      req('http://localhost/api/v1/events/event-two/scholarships'),
      paramsFor('event-two')
    );
    expect(res.status).toBe(200);
  });
});
