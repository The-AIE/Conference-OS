/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { assertClassified, scalarColumns, privateColumns, sentinelRow, sentinel, unexpectedSentinels } from '../../scripts/public-row-contract';

const mocks = vi.hoisted(() => ({ event: vi.fn(), session: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { findUnique: mocks.event }, session: { findUnique: mocks.session },
} }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/referral-click-server', () => ({ captureReferralClickFromRequest: vi.fn() }));
vi.mock('@/lib/terms-acceptance', () => ({ getTermsDocumentUpdatedAtForForm: vi.fn().mockResolvedValue('template') }));
vi.mock('@/lib/api-auth', () => ({
  validateApiKey: vi.fn().mockResolvedValue({ eventId: 'event-1' }),
  apiResponse: (data: unknown) => Response.json({ data }),
  apiError: (error: string, status: number) => Response.json({ error }, { status }),
}));
vi.mock('../../src/app/(public)/events/[eventSlug]/register/inventory', () => ({
  cleanupExpiredPendingRegistrations: vi.fn(),
  getTicketInventoryCounts: vi.fn().mockResolvedValue(new Map([['ticket-1', { sold: 1, held: 0, occupied: 1, remaining: 9 }]])),
}));
// Render the exact client boundary payload, including props the UI does not display.
function assertPublicScalars(value: unknown, model?: string) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { value.forEach(item => assertPublicScalars(item, model)); return; }
  if (model) expect(Object.keys(value).filter(field => privateColumns[model].includes(field))).toEqual([]);
  const relations: Record<string, string> = { event: 'Event', session: 'Session',
    virtualSession: 'VirtualSession', ticketTypes: 'TicketType', questions: 'RegistrationQuestion',
    venue: 'Venue', room: 'Room', track: 'Track', tracks: 'Track', sessions: 'Session', faqItems: 'FaqItem' };
  for (const [key, child] of Object.entries(value)) assertPublicScalars(child, relations[key]);
}
function Boundary(props: unknown) {
  assertPublicScalars(props);
  return createElement('pre', null, JSON.stringify(props));
}
vi.mock('../../src/app/(public)/events/[eventSlug]/register/register-client', () => ({ default: (props: unknown) => Boundary(props) }));
vi.mock('../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/virtual-session-client', () => ({ default: (props: unknown) => Boundary(props) }));
vi.mock('../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/virtual-link-only-client', () => ({ default: (props: unknown) => Boundary(props) }));

import RegisterPage from '../../src/app/(public)/events/[eventSlug]/register/page';
import VirtualPage, { generateMetadata } from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/page';
import { GET } from '../../src/app/api/v1/events/[slug]/route';

// Emulate Prisma's recursive projection; absent select deliberately returns the whole row.
type Row = Record<string, unknown>;
type Query = { select?: Record<string, boolean | Query>; include?: Record<string, boolean | Query> };
function project(row: Row, query: Query): Row {
  if (!query.select) return row;
  return Object.fromEntries(Object.entries(query.select).filter(([, value]) => value).map(([key, value]) => {
    const field = row[key];
    return [key, typeof value === 'boolean' || field == null ? field : Array.isArray(field)
      ? field.map(item => project(item, value)) : project(field as Row, value)];
  }));
}
// Every scalar starts with a unique sentinel. Overrides supply stable public display
// values and valid control-flow inputs; field-name assertions also cover those overrides.
const date = new Date('2099-01-01T12:00:00Z');
const event = {
  ...sentinelRow('Event'),
  id: 'event-1', slug: 'test-event', name: 'Public conference', description: 'Public description',
  startDate: date, endDate: date, timezone: 'UTC', status: 'PUBLISHED', scheduleStatus: 'PUBLISHED',
  eventFormat: 'VIRTUAL', features: { virtual_link_only: false }, ticketSaleOpen: true,
  externalTicketUrl: null, totalCapacity: 10, createdAt: date,
  ticketTypes: [{ ...sentinelRow('TicketType'),
    id: 'ticket-1', name: 'General', description: 'Admission', price: 0, quantity: 10,
    isComped: false, isScholarship: false, publishRemainingCount: false,
    saleStartsAt: null, saleEndsAt: null, tierGroup: null, tierOrder: null, tierProgressionRule: null }],
  registrationQuestions: [{ ...sentinelRow('RegistrationQuestion'), id: 'question-1',
    label: 'Public question', type: 'TEXT', options: [], required: false, displayOrder: 0,
    ticketTypeIds: [], conditionalQuestionId: null, conditionalEquals: null }],
  tracks: [], sessions: [], faqItems: [{ ...sentinelRow('FaqItem') }],
  venue: { ...sentinelRow('Venue'),
    id: 'venue-1', name: 'Public hall', address: '1 Main St', city: 'City', state: 'State', country: 'US' },
};
const session = {
  ...sentinelRow('Session'),
  id: 'session-1', title: 'Public session', description: 'Session description', isPublished: true,
  recordingUrl: 'https://example.com/public-replay', eventId: event.id, event, startTime: date, endTime: date, createdAt: date,
  track: { ...sentinelRow('Track'), id: 'track-1', name: 'Public track', color: '#123456' },
  room: { ...sentinelRow('Room'), id: 'room-1', name: 'Public room' }, speakerName: null,
  virtualSession: { ...sentinelRow('VirtualSession'),
    id: 'virtual-1', provider: 'ZOOM', status: 'SCHEDULED',
    recordingUrl: 'https://example.com/public-replay', createdAt: date, updatedAt: date },
};
const params = Promise.resolve({ eventSlug: event.slug, sessionId: session.id });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.event.mockImplementation((query: Query) => project(event, query));
  mocks.session.mockImplementation((query: Query) => project(session, query));
});
it('register page excludes every private sentinel from HTML and serialized client props', async () => {
  const page = await RegisterPage({ params });
  expect(unexpectedSentinels(JSON.stringify(page.props, (key, value) => key === 'type' || key === '_owner' ? undefined : value))).toEqual([]);
  const html = renderToStaticMarkup(page);
  expect(unexpectedSentinels(html)).toEqual([]);
  expect(html).toContain('Public conference');
  expect(html).toContain('General');
});
it.each([false, true])('virtual page excludes private sentinels in both layouts (link only: %s)', async (linkOnly) => {
  mocks.session.mockImplementation((query: Query) => project({ ...session, event: { ...event, features: { virtual_link_only: linkOnly } } }, query));
  const page = await VirtualPage({ params });
  expect(unexpectedSentinels(JSON.stringify(page.props, (key, value) => key === 'type' || key === '_owner' ? undefined : value))).toEqual([]);
  expect(unexpectedSentinels(renderToStaticMarkup(page))).toEqual([]);
  expect(renderToStaticMarkup(page)).toContain('Public session');
  expect(renderToStaticMarkup(page)).not.toContain('https://example.com/public-replay');
  expect(renderToStaticMarkup(page)).toContain('A confirmed event registration is required to join live sessions. Event staff can also join.');
  const query = JSON.stringify(mocks.session.mock.calls[0][0]);
  for (const field of ['hostUrl', 'streamKey', 'youtubeStreamKey', 'joinUrl', 'externalId', 'speakerClerkUserId']) expect(query).not.toContain(field);
});
it('virtual metadata never queries private virtual credentials', async () => {
  expect(await generateMetadata({ params })).toEqual({ title: 'Public session - Public conference', description: 'Session description' });
  expect(mocks.session.mock.calls[0][0]).toHaveProperty('select');
  expect(mocks.session.mock.calls[0][0].select).not.toHaveProperty('virtualSession');
});
it('v1 detail excludes event and venue sentinels from JSON', async () => {
  mocks.event.mockImplementation((query: Query) => project({ ...event, sessions: [session], tracks: [session.track] }, query));
  const response = await GET(new NextRequest('https://example.com/api/v1/events/test-event'), { params: Promise.resolve({ slug: event.slug }) });
  expect(response.status).toBe(200);
  const body = await response.json();
  assertPublicScalars(body.data, 'Event');
  expect(unexpectedSentinels(JSON.stringify(body))).toEqual([]);
  expect(body.data.name).toBe('Public conference');
  expect(body.data.venue.name).toBe('Public hall');
  expect(body.data.sessions[0].room).toEqual({ id: 'room-1', name: 'Public room' });
  expect(body.data.sessions[0].track).toEqual({ id: 'track-1', name: 'Public track' });
  expect(Object.keys(body.data).sort()).toEqual(['id', 'name', 'slug', 'description', 'startDate', 'endDate', 'status', 'totalCapacity', 'eventFormat', 'createdAt', 'venue', 'ticketTypes', 'tracks', 'sessions', 'faqItems'].sort());
});

it('all three public surfaces explicitly select relation columns', async () => {
  await RegisterPage({ params });
  const registration = mocks.event.mock.calls[0][0].select;
  expect(registration.ticketTypes.select.id).toBe(true);
  expect(registration.registrationQuestions.select.label).toBe(true);
  await VirtualPage({ params });
  const virtual = mocks.session.mock.calls[0][0].select;
  expect(virtual.event.select.slug).toBe(true);
  expect(virtual.room).toEqual({ select: { name: true } });
  expect(virtual.track).toEqual({ select: { name: true, color: true } });
  expect(virtual.virtualSession).toEqual({ select: {
    id: true, provider: true, status: true, recordingUrl: true,
    attendeeCount: true, peakConcurrent: true, avgWatchTime: true,
  } });
  await GET(new NextRequest('https://example.com/api/v1/events/test-event'), { params: Promise.resolve({ slug: event.slug }) });
  const detail = mocks.event.mock.calls[1][0].select;
  expect(detail.venue).toEqual({ select: {
    id: true, name: true, address: true, city: true, state: true,
    zip: true, country: true, website: true, mapUrl: true,
    parkingInfo: true, accessibilityInfo: true,
  } });
  expect(detail.sessions.select.room).toEqual({ select: { id: true, name: true } });
  expect(detail.sessions.select.track).toEqual({ select: { id: true, name: true } });
  expect(detail.sessions.select).not.toHaveProperty('virtualSession');
});

it.each([false, true])('virtual page keeps ended-session recordings public (link only: %s)', async linkOnly => {
  mocks.session.mockImplementation((query: Query) => project({ ...session,
    startTime: new Date('2020-01-01T12:00:00Z'), endTime: new Date('2020-01-01T13:00:00Z'),
    event: { ...event, features: { virtual_link_only: linkOnly } },
  }, query));
  const page = await VirtualPage({ params });
  expect(renderToStaticMarkup(page)).toContain('https://example.com/public-replay');
  expect(unexpectedSentinels(renderToStaticMarkup(page))).toEqual([]);
});
it.each([false, true])('cancelled sessions withhold recordings even after their end time (link only: %s)', async linkOnly => {
  mocks.session.mockImplementation((query: Query) => project({ ...session,
    startTime: new Date('2020-01-01T12:00:00Z'), endTime: new Date('2020-01-01T13:00:00Z'),
    virtualSession: { ...session.virtualSession, status: 'CANCELLED' },
    event: { ...event, features: { virtual_link_only: linkOnly } },
  }, query));
  expect(renderToStaticMarkup(await VirtualPage({ params }))).not.toContain('https://example.com/public-replay');
});


it('legacy virtual DTO discards extra selected columns', async () => {
  mocks.session.mockImplementation((query: Query) => {
    const selected = project(session, query);
    return { ...selected, virtualSession: { ...selected.virtualSession as Row,
      registrationUrl: sentinel('VirtualSession', 'registrationUrl'),
    } };
  });
  expect(unexpectedSentinels(renderToStaticMarkup(await VirtualPage({ params })))).toEqual([]);
});


it('requires explicit classification of every generated scalar column', () => {
  expect(() => assertClassified()).not.toThrow();
  expect(() => assertPublicScalars({ externalTicketUrl: null }, 'Event')).toThrow();
  expect(() => assertPublicScalars({ ticketSaleOpen: true }, 'Event')).toThrow();
  expect(() => assertClassified({ ...scalarColumns, Event: [...scalarColumns.Event, 'futureColumn'] })).toThrow('Classify every Event scalar');
  for (const [model, fields] of Object.entries(scalarColumns)) {
    const row = sentinelRow(model);
    expect(Object.keys(row)).toEqual(fields);
    expect(new Set(Object.values(row)).size).toBe(fields.length);
  }
  for (const [model, field] of [['Venue', 'wifiNetwork'], ['VirtualSession', 'registrationUrl'],
    ['Event', 'gaMeasurementId'], ['Event', 'metaPixelId'], ['Event', 'linkedinPartnerId'],
    ['Event', 'espProvider'], ['Event', 'espEnabled'], ['Event', 'webinarProvider'],
    ['Event', 'scholarshipDenialDiscountPercent']]) {
    expect(unexpectedSentinels(JSON.stringify(sentinelRow(model)))).toContain(sentinel(model, field));
  }
});
