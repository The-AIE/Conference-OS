/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'; import { NextRequest } from 'next/server';
const requestFor = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://localhost${path}`, init);
import { readFileSync, readdirSync } from 'node:fs'; import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), registration: vi.fn(), staff: vi.fn(), brand: vi.fn(), banner: vi.fn(), headers: vi.fn(), invitee: vi.fn(), sponsorCompTicket: vi.fn(), cfpReviewer: vi.fn(), groupSeat: vi.fn(), groupOrder: vi.fn(), mediaRegistration: vi.fn(), directoryConnectToken: vi.fn(), embedConfig: vi.fn(), promoterReport: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.findUnique, findFirst: mocks.banner }, registration: { findFirst: mocks.registration }, auditLog: { findFirst: async () => null }, ...Object.fromEntries(['invitee', 'sponsorCompTicket', 'cfpReviewer', 'groupSeat', 'groupOrder', 'mediaRegistration', 'directoryConnectToken', 'embedConfig', 'promoterReport'].map((model) => [model, { findUnique: mocks[model as keyof typeof mocks], findFirst: mocks[model as keyof typeof mocks] }])) } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.staff }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); }, notFound: () => { throw new Error('not found'); } }));
vi.mock('next/headers', () => ({ headers: mocks.headers, cookies: async () => ({ get: () => undefined }) }));
import DemoPreviewPage from '@/app/(public)/demo-preview/page'; import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { EVENT_API_ACCESS_EXCEPTIONS, EVENT_API_MIDDLEWARE_ROUTES, eventApiAccessViolations, eventCapabilityAccessViolations } from '@/lib/event-api-access-guard'; import middleware, { config, isProtectedRouteFallback } from '@/middleware';
import { enforceEventAccess } from '@/lib/middleware/event-access'; import { eventAccessCookieName, evaluateEventAccessGate, issueEventAccessToken, EVENT_CAPABILITY_ROUTES } from '@/lib/event-access';
import { hashInviteClaimToken } from '@/lib/invite-lists'; import { hashCompClaimToken } from '@/lib/sponsor-comp-tickets';
import { issueCfpReviewerInviteToken, issueCfpReviewerSessionToken, CFP_REVIEWER_SESSION_COOKIE } from '@/lib/cfp-reviewer-invite'; import { issueConfirmationToken } from '@/lib/confirmation-token';
import { clientIpForEventAccess } from '@/lib/event-access-server';
beforeEach(() => {
  vi.stubEnv('VERCEL', undefined); vi.stubEnv('TRUSTED_PROXY_HOPS', undefined);
  mocks.staff.mockResolvedValue(null);
  for (const model of ['invitee', 'sponsorCompTicket', 'cfpReviewer', 'groupSeat', 'groupOrder', 'mediaRegistration', 'directoryConnectToken', 'embedConfig', 'promoterReport'] as const) mocks[model].mockResolvedValue(null);
  vi.stubEnv('EVENT_ACCESS_SECRET', 'unit-signing-key'); mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', demoMode: true, status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'current-hash' }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it.each(['/events/gated/schedule', '/events/gated/new-child', '/events/gated/export.csv'])('gates %s before rendering even with spoofed navigation headers', async (path) => { const req = requestFor(path, { headers: {
    RSC: '1', 'x-pathname': '/events/gated/access', 'x-invoke-path': '/events/gated/access', 'next-url': '/events/gated/access', } }); const res = await middleware(req); expect(res.status).toBe(307); expect(res.headers.get('location')).toContain('/events/gated/access'); expect(res.headers.get('cache-control')).toBe('private, no-store'); });
it('lets only the exact access form bypass the gate', async () => { expect((await middleware(requestFor('/events/gated/access'))).status).toBe(200); expect((await middleware(requestFor('/events/gated/access/child'))).status).toBe(307); });
it('invalidates a previously valid unlock after a password change', () => { const env = { EVENT_ACCESS_SECRET: 'unit-signing-key' }; const token = issueEventAccessToken('gated', 'current-hash', Date.now(), env); expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'current-hash', cookieToken: token, env }).allowed).toBe(true);
  expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'rotated-hash', cookieToken: token, env }).allowed).toBe(false); });
it.each([{ NODE_ENV: 'production' }, { NODE_ENV: 'test' }, { VERCEL_ENV: 'preview' }, {}])('refuses an unconfigured signing key outside explicit development: %j', (env) => { expect(() => issueEventAccessToken('gated', 'current-hash', Date.now(), env)).toThrow(/EVENT_ACCESS_SECRET/); });
it('keys attempts on the platform address rather than a spoofed forwarding chain', async () => { vi.stubEnv('VERCEL', '1');
  mocks.headers.mockResolvedValue(new Headers({ 'x-vercel-forwarded-for': '192.0.2.10', 'x-forwarded-for': '192.0.2.99' })); expect(await clientIpForEventAccess()).toBe('192.0.2.10');
  vi.stubEnv('VERCEL', undefined); expect(await clientIpForEventAccess()).toBe('unknown'); });
it('fails closed when the event lookup fails', async () => { mocks.findUnique.mockRejectedValue(new Error('database unavailable')); const res = await middleware(requestFor('/events/gated/schedule')); expect(res.status).toBe(503); expect(await res.text()).toBe(''); });
it('allows published public events and denies private events without a password', async () => { for (const visibility of [null, 'PUBLIC', 'PRIVATE']) {
    mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility, accessPasswordHash: null }); expect((await middleware(requestFor('/events/open/schedule'))).status).toBe(visibility === 'PRIVATE' ? 404 : 200); } });
const childPaths = readdirSync('src/app/(public)/events/[eventSlug]', { recursive: true, encoding: 'utf8' })
  .filter((file) => /(?:^|\/)(?:page|route)\.tsx?$/.test(file))
  .map((file) => `/events/gated/${file.replace(/(?:page|route)\.tsx?$/, '').replace(/\[[^/]+\]/g, 'child')}`)
  .filter((path) => path !== '/events/gated/access/');
it('covers every event page and route, including future additions, in the middleware matcher and gate (#528)', async () => { const token = issueEventAccessToken('gated', 'current-hash'); expect(childPaths.length).toBeGreaterThan(0);
  for (const path of [...childPaths, '/events/gated/future/export']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path }), path).toBe(true); expect((await middleware(requestFor(path))).status, path).toBe(307);
    const request = requestFor(path, { headers: { cookie: `${eventAccessCookieName('gated')}=${token}`, RSC: '1' } }); expect(await enforceEventAccess(request), path).toBeNull();
    const unlocked = await middleware(request); expect(unlocked.status, path).toBe(isProtectedRouteFallback(path) ? 307 : 200); expect(unlocked.headers.get('location') ?? '', path).not.toContain('/events/gated/access');
    if (!isProtectedRouteFallback(path)) expect(unlocked.headers.get('cache-control'), path).toBe('private, no-store'); } });
it('gates custom-domain rewrites without caching the access redirect (#528)', async () => { for (const path of ['/', '/schedule']) {
    const response = await middleware(new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example' } }));
  expect(response.status).toBe(307); expect(response.headers.get('location')).toBe('https://private.example/events/gated/access'); expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(await response.text()).toBe('');
  const unlocked = await middleware(new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example', cookie: `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'current-hash')}` } }));
  expect(unlocked.headers.get('x-middleware-rewrite')).toBe(`https://private.example/events/gated${path === '/' ? '' : path}`); expect(unlocked.headers.get('cache-control')).toBe('private, no-store'); } });
it.each(['GET', 'POST'])('preserves public request headers and body for %s navigation and actions (#528)', async (method) => { mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null });
  const headers = { cookie: 'fixture=value', RSC: '1', 'next-router-prefetch': '1', 'next-action': 'fixture-action', 'content-type': 'text/plain' };
  for (const path of ['/events/open/register', '/api/events/open/notify', '/api/track']) {
    const request = requestFor(path, { method, headers, ...(method === 'POST' ? { body: 'fixture body' } : {}) }); const response = await middleware(request); expect(response.headers.get('x-middleware-next')).toBe('1');
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(`x-middleware-request-${name}`)).toBe(value); expect(await request.text()).toBe(method === 'POST' ? 'fixture body' : ''); } });
it.each(['GET', 'POST'])('hides draft and invite-only access pages like missing slugs for %s (#528)', async (method) => { for (const event of [null, { status: 'DRAFT', visibility: 'PRIVATE', accessPasswordHash: 'hash' }, { status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: null }]) {
    mocks.findUnique.mockResolvedValue(event && { id: 'gated', slug: 'gated', ...event });
    for (const path of ['access', 'access/child', 'register', 'register/group/claim/bearer', 'register/transfer/bearer', 'volunteer', 'calendar.ics']) {
      const response = await middleware(requestFor(`/events/gated/${path}`, { method, headers: path === 'access' ? { cookie: `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'hash')}` } : {} })); expect([response.status, await response.text()], path).toEqual([404, '']); } } });
it('preserves only valid issued ticket links on a draft event (#528)', async () => { vi.stubEnv('CONFIRMATION_TOKEN_SECRET', 'unit-signing-key'); vi.useFakeTimers({ now: new Date('2026-01-01') }); mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'DRAFT', visibility: 'PUBLIC', accessPasswordHash: null });
  const token = issueConfirmationToken('registration', 'gated'); const expiresAt = new Date();
  for (const path of [`confirmation?token=${token}`, `verify/email?token=${'v'.repeat(43)}`, `register/transfer/${'t'.repeat(43)}`]) {
    mocks.registration.mockImplementation(async ({ where }) => (!where.transferTokenExpiresAt || (where.transferTokenExpiresAt.gt ? expiresAt > where.transferTokenExpiresAt.gt : expiresAt >= where.transferTokenExpiresAt.gte)) ? { id: 'registration' } : null);
    for (const method of ['GET', 'POST']) expect(await enforceEventAccess(requestFor(`/events/gated/${path}`, { method }))).toBeNull();
    mocks.registration.mockResolvedValue(null); expect((await enforceEventAccess(requestFor(`/events/gated/${path}`)))?.status).toBe(404); }
  for (const path of ['/preferences?token=fixture', '/api/webhooks/stripe', '/api/webhooks/resend', '/api/webhooks/twilio/sms']) expect(await enforceEventAccess(requestFor(path))).toBeNull(); });
it.each(['/events/gated.svg/access', '/events/gated/schedule/hidden.svg'])('does not exempt dynamic event content by extension: %s (#528)', (path) => { expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true); });
const paths = [...Object.values(EVENT_API_MIDDLEWARE_ROUTES), '/api/public/session-card-data?eventSlug=gated&sessionId=session'];
it.each(paths)('denies protected content before the handler: %s (#528)', async (path) => { for (const host of ['localhost', 'private.example']) {
    const response = await middleware(new NextRequest(`https://${host}${path}`, { headers: { host } })); expect(response.status).toBe(path.startsWith('/api/') ? 401 : 307); expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(await response.text()).not.toContain('current-hash'); } });
it.each(paths)('permits an event-bound unlock: %s (#528)', async (path) => { const response = await middleware(requestFor(path, { headers: { cookie: `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'current-hash')}` } })); expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store'); });
it.each(['DRAFT', 'CANCELLED', 'COMING_SOON'])('hides unpublished %s events from anonymous requests (#528)', async (status) => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', status, visibility: 'PUBLIC', accessPasswordHash: null }); expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 }); });
it.each(['DRAFT', 'CANCELLED', 'COMING_SOON', 'PUBLISHED', 'COMPLETED'])('checks publication before accepting a current-password cookie on %s content (#528)', async (status) => { const cookie = `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'current-hash')}`;
  const event = { id: 'gated', slug: 'gated', status, visibility: 'PRIVATE', accessPasswordHash: 'current-hash' }; mocks.findUnique.mockImplementation(async ({ where }) => where.slug === 'gated' ? event : null);
  for (const path of ['/events/gated/schedule', '/api/public/brand?slug=gated']) {
    const response = await middleware(requestFor(path, { headers: { cookie } }));
    const missing = await middleware(requestFor(path.replace('gated', 'missing'), { headers: { cookie } }));
    const absent = [missing.status, await missing.text(), missing.headers.get('cache-control')]; expect(absent).toEqual([404, '', 'private, no-store']);
    if (['PUBLISHED', 'COMPLETED'].includes(status)) expect([response.status, response.headers.get('cache-control')]).toEqual([200, 'private, no-store']);
    else expect.soft([response.status, await response.text(), response.headers.get('cache-control')], path).toEqual(absent);
  } });
it.each(['/', '/schedule', '/access'])('makes hidden and unmapped domains equivalent at %s in the route and middleware (#528)', async (path) => { const { GET } = await import('@/app/api/public/custom-domain/route');
  const signatures = []; for (const event of [null, { status: 'DRAFT', accessPasswordHash: 'current-hash' }, { status: 'PUBLISHED', accessPasswordHash: null }]) {
    mocks.findUnique.mockResolvedValue(event && { id: 'gated', slug: 'gated', name: 'Confidential conference', visibility: 'PRIVATE', ...event });
    const request = new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example' } });
    const responses = [await GET(requestFor('/api/public/custom-domain?host=private.example')), await middleware(request)];
    for (const response of responses) signatures.push([response.status, await response.text(), response.headers.get('cache-control'), ...['location', 'x-middleware-rewrite', 'x-middleware-next', 'x-event-slug', 'x-event-custom-domain'].map((header) => response.headers.get(header))]);
  }
  for (const signature of signatures) expect.soft(signature).toEqual([404, '', 'private, no-store', null, null, null, null, null]); });
it('denies private events without an unlock, but admits event staff (#528)', async () => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', status: 'DRAFT', visibility: 'PRIVATE', accessPasswordHash: null }); expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 });
  mocks.staff.mockResolvedValue({ kind: 'member', eventMemberRole: 'ADMIN' }); expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: true }); });
it.each(readdirSync('public/events', { recursive: true, encoding: 'utf8' }).filter((path) => path.includes('.')))('keeps exact public event assets accessible without lookups: %s (#528)', async (asset) => { expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/${asset}` })).toBe(true); expect((await middleware(requestFor(`/events/${asset}`))).status).toBe(200); expect(mocks.findUnique).not.toHaveBeenCalled(); expect((await middleware(requestFor(`/events/${asset}/child`))).status).toBe(307); });
it('still matches generated event documents and icons (#528)', () => { for (const path of ['calendar.ics', 'sponsors/prospectus/pdf', 'icon/dark', 'apple-icon']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/gated/${path}` })).toBe(true); } });
it.each(['/events/gated/schedule', '/api/public/brand?slug=gated'])('rejects forged, rotated, and other-event cookies at %s (#528)', async (path) => { for (const token of ['forged.cookie', issueEventAccessToken('gated', 'old-hash'), issueEventAccessToken('other-event', 'current-hash')]) {
    const response = await middleware(new NextRequest(`https://conference.example${path}`, { headers: { cookie: `${eventAccessCookieName('gated')}=${token}` } })); expect(response.status).toBe(path.startsWith('/api/') ? 401 : 307); } });
it('uses the first decoded query value just like parseQuery and rejects lookup failures (#528)', async () => { await middleware(new NextRequest('https://conference.example/api/public/brand?slug=%67ated&slug=other')); expect(mocks.findUnique.mock.calls.at(-1)?.[0].where).toEqual({ slug: 'gated' }); mocks.findUnique.mockRejectedValue(new Error('unavailable'));
  const response = await middleware(new NextRequest('https://conference.example/api/public/brand?slug=gated')); expect(response.status).toBe(503); expect(await response.text()).toBe(''); });
it.each(['/embed/fixture-capability/schedule', '/reports/fixture-capability', '/demo-preview?event=gated'])('gates other event content at %s (#528)', async (path) => { const response = await middleware(new NextRequest(`https://conference.example${path}`));
  if (path.startsWith('/demo-preview')) {
    expect(response.status).toBe(200); await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/sign-in?redirect_url=%2Forganizer%2Fevents%2Fgated'); } else {
    expect(response.status).toBe(404); expect(await response.text()).toBe(''); } });
it('keeps non-demo organizer sign-in reachable for unpublished events (#528)', async () => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', demoMode: false, status: 'DRAFT' }); expect((await middleware(new NextRequest('https://conference.example/demo-preview?event=gated'))).status).toBe(200);
  await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/sign-in?'); expect(mocks.staff).not.toHaveBeenCalled(); });
it('denies private custom-domain metadata from the public API (#528)', async () => { const { GET } = await import('@/app/api/public/custom-domain/route'); const response = await GET(new NextRequest('https://conference.example/api/public/custom-domain?host=private.example'));
  expect(response.status).toBe(401); expect(await response.text()).not.toContain('PUBLISHED'); expect(response.headers.get('cache-control')).toBe('private, no-store'); });
const sources = Object.fromEntries(readdirSync('src/app/api', { recursive: true, encoding: 'utf8' })
  .filter((path) => /(?:^|\/)route\.tsx?$/.test(path))
  .map((path) => [`src/app/api/${path}`, readFileSync(`src/app/api/${path}`, 'utf8')]));
it('inventories every API handler, including event-owned record identifiers (#528)', () => { expect(eventApiAccessViolations(sources)).toEqual([]);
  for (const [path, reason] of Object.entries(EVENT_API_ACCESS_EXCEPTIONS)) {
    expect(sources, path).toHaveProperty(path); expect(reason.length, path).toBeGreaterThan(20); } });
it('rejects new event-slug and owned-record handlers without an actual gate call (#528)', () => { for (const source of [
    'export async function GET(req) { return lookup(req.eventSlug); }',
    'export async function GET(req) { return lookup(req.sessionId); }',
    'import { requirePublicEventAccess } from "@/lib/public-event-access";', '// requirePublicEventAccess(req, slug)',
    'const example = "requirePublicEventAccess(req, slug)";',
  ]) expect(eventApiAccessViolations({ 'src/app/api/new/route.ts': source })).toEqual(['src/app/api/new/route.ts']);
  expect(eventApiAccessViolations({ 'src/app/api/new/route.ts': 'await requirePublicEventAccess(req, slug)' })).toEqual([]); });
it('exceptions apply to exact paths only, and deleting a gate fails (#528)', () => { const unregistered = 'src/app/api/new/route.ts'; expect(eventApiAccessViolations({ [unregistered]: 'return event;' }, Object.create({ [unregistered]: 'inherited exception' }))).toEqual([unregistered]);
  const existing = 'src/app/api/public/session-card-data/route.ts'; expect(eventApiAccessViolations({ [existing]: sources[existing].replace('await requirePublicEventAccess(req, eventSlug)', 'undefined') })).toEqual([existing]);
  for (const path of Object.keys(EVENT_API_ACCESS_EXCEPTIONS)) {
    const neighbor = path.replace('/route.', '/extra/route.'); expect(eventApiAccessViolations({ [neighbor]: 'return event;' })).toEqual([neighbor]); expect(eventApiAccessViolations({ [path]: 'return event;' }, {})).toEqual([path]); } });
it('every middleware exception actually resolves and denies its event before a handler (#528)', async () => { for (const [path, url] of Object.entries(EVENT_API_MIDDLEWARE_ROUTES)) {
    expect(sources, path).toHaveProperty(path); expect((await enforceEventAccess(new NextRequest(`https://conference.example${url}`)))?.status, path).toBe(401); expect(eventApiAccessViolations({ [path]: 'return event;' }, {}, {})).toEqual([path]); } });
vi.mock('@/lib/public-brand', () => ({ getPublicBrand: mocks.brand }));
vi.mock('next/og', () => ({ ImageResponse: class extends Response {
  constructor(_element: unknown, options: ResponseInit) { super('image', options); }
} }));
import { GET as brand } from '@/app/api/public/brand/route'; import { GET as banner } from '@/app/api/events/[eventSlug]/banner/route';
import { GET as quote } from '@/app/api/og/quote-card/route'; import { GET as speaker } from '@/app/api/og/speaker-card/route';
it('does not share-cache event branding or generated banner bytes (#528)', async () => { mocks.brand.mockResolvedValue({ eventSlug: 'gated', name: 'Confidential' }); mocks.banner.mockResolvedValue({ bannerUrl: 'data:image/png;base64,aW1hZ2U=' });
  const req = requestFor('/api/public/brand?slug=gated', { headers: { cookie: `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'current-hash')}` } }); expect((await brand(req)).headers.get('cache-control')).toBe('private, no-store'); expect((await banner(req, { params: Promise.resolve({ eventSlug: 'gated' }) })).headers.get('cache-control')).toBe('private, no-store'); });
function mockCardFetch() { const fetch = vi.fn().mockResolvedValue(Response.json({ eventSlug: 'gated', eventName: 'Event', title: 'Session', sessionTitle: 'Session', quoteText: 'Quote', speakerName: 'Speaker' })); vi.stubGlobal('fetch', fetch); return fetch; }
it.each([quote, speaker])('passes request credentials only to the configured card-data origin and prevents shared caching (#528)', async (handler) => { vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://conference.example');
  const fetch = mockCardFetch();   const response = await handler(new NextRequest('https://spoofed.example/api/og/card?eventSlug=gated&quoteId=quote&sessionId=session', { headers: { cookie: 'unrelated=private; cos_evt_access_gated=fixture; __session=staff-session' } }));
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(String(fetch.mock.calls[0][0])).toMatch(/^https:\/\/conference\.example\/api\/public\//);
  expect(fetch.mock.calls[0][1]).toMatchObject({ cache: 'no-store', headers: { cookie: 'cos_evt_access_gated=fixture; __session=staff-session' } }); });
it.each([quote, speaker])('never forwards credentials to an HTTP card-data origin (#528)', async (handler) => { vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://conference.example');
  const fetch = mockCardFetch();   await handler(new NextRequest('https://conference.example/api/og/card?eventSlug=gated&quoteId=quote&sessionId=session', { headers: { cookie: 'cos_evt_access_gated=fixture; __session=staff-session' } })); expect(fetch.mock.calls[0][1].headers.cookie).toBe(''); });
it.each(['invite', 'sponsor-claim', 'reviewer-invite', 'register/group/claim', 'group-order', 'media/resources', 'media-download', 'connect', 'embed', 'report'])('retains only the issued %s capability on DRAFT (#528)', async (family) => { vi.stubEnv('CFP_REVIEWER_INVITE_SECRET', 'unit-signing-key');
  const event = { id: 'gated', slug: 'gated', name: 'Private name', status: 'DRAFT', visibility: 'PUBLIC', accessPasswordHash: null }; mocks.findUnique.mockImplementation(async ({ where }) => where.slug === 'gated' ? event : null);
  const issued = issueCfpReviewerInviteToken({ eventId: event.id, reviewerId: 'reviewer' }); const token = family === 'reviewer-invite' ? issued.token : 't'.repeat(43); const expires = new Date(Date.now() + 60_000);
  mocks.invitee.mockImplementation(async ({ where }) => where.claimTokenHash === hashInviteClaimToken(token) ? { status: 'SENT', suppressed: false, claimTokenHash: where.claimTokenHash, claimTokenExpiresAt: expires, inviteList: { event } } : null);
  mocks.sponsorCompTicket.mockImplementation(async ({ where }) => where.claimTokenHash === hashCompClaimToken(token) ? { status: 'SENT', claimTokenExpiresAt: expires, event } : null);
  mocks.cfpReviewer.mockResolvedValue({ eventId: event.id, event, status: 'INVITED', inviteTokenJti: issued.jti, inviteTokenExpiresAt: issued.expiresAt });
  mocks.groupSeat.mockImplementation(async ({ where }) => where.claimToken === token ? { registration: { status: 'GROUP_RESERVED' }, groupOrder: { event, status: 'ACTIVE', paymentStatus: 'PAID', claimExpiresAt: expires } } : null);
  mocks.groupOrder.mockImplementation(async ({ where }) => where.accessToken === token && where.event.slug === event.slug ? { id: 'order' } : null);
  mocks.mediaRegistration.mockImplementation(async ({ where }) => where.accessToken === token ? { event, eventId: event.id, status: 'APPROVED', accessToken: token } : null);
  mocks.directoryConnectToken.mockImplementation(async ({ where }) => where.token === token && where.eventId === event.id ? { eventId: event.id, registrationId: 'owner' } : null); mocks.registration.mockResolvedValue({ id: 'owner', eventId: event.id });
  for (const model of ['embedConfig', 'promoterReport'] as const) mocks[model].mockImplementation(async ({ where }) => where.token === token ? { event, enabled: true, kind: 'SCHEDULE' } : null);
  const path = family === 'group-order' ? `/events/gated/register/group?order=${token}` : family === 'embed' ? `/embed/${token}/schedule` : family === 'report' ? `/reports/${token}` : family === 'media-download' ? `/api/events/gated/media/resources/${token}/download` : `/events/gated/${family}/${token}`;
  expect(await enforceEventAccess(requestFor(path)), family).toBeNull();
  for (const denied of [path.replace(token, 'wrong'), path.replace(token, ''), path.replace('/gated/', '/missing/'), path.includes('?') ? path.replace('?', '/child?') : `${path}/child`]) {
    if (denied === path) continue; const response = await enforceEventAccess(requestFor(denied)); expect([response?.status, await response?.text()], denied).toEqual([404, '']); } });
it.each(['media/confirm?id=application', 'media-partners/confirm?id=application', 'scholarships/confirm?id=application', 'save-the-date', 'register/group/claim', 'invite', 'volunteers'])('does not treat %s as a bearer token (#528)', async (path) => { mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'DRAFT', visibility: 'PUBLIC' }); const response = await enforceEventAccess(requestFor(`/events/gated/${path}`)); expect([response?.status, await response?.text()]).toEqual([404, '']); });
it('rejects a bearer allowlist entry without its handler token check (#528)', () => { const handlers = Object.fromEntries(EVENT_CAPABILITY_ROUTES.map(([, file]) => [file, readFileSync(`src/app/${file}`, 'utf8')])); expect(eventCapabilityAccessViolations(handlers)).toEqual([]);
  const invite = '(public)/events/[eventSlug]/invite/[claimToken]/page.tsx'; expect(eventCapabilityAccessViolations({ ...handlers, [invite]: handlers[invite].replace('prisma.invitee.findUnique(', 'removedLookup(') })).toContain(invite);
  for (const [, file, check] of EVENT_CAPABILITY_ROUTES) {
    for (const source of ['', `// ${check}(token)`, `const s = "${check}(token)";`, handlers[file].replaceAll(`${check}(`, 'removedCheck(')]) {
      expect(eventCapabilityAccessViolations({ ...handlers, [file]: source }), file).toContain(file); }
    expect(eventCapabilityAccessViolations({ ...handlers, [file]: undefined as unknown as string })).toContain(file); } });
it('keeps the claimed reviewer session scoped to its draft queue (#528)', async () => { vi.stubEnv('CFP_REVIEWER_INVITE_SECRET', 'unit-signing-key');
  mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'DRAFT', visibility: 'PRIVATE' }); mocks.cfpReviewer.mockResolvedValue({ event: { slug: 'gated' }, eventId: 'gated', status: 'ACTIVE' });
  const { token } = issueCfpReviewerSessionToken({ eventId: 'gated', reviewerId: 'reviewer' }); const headers = { cookie: `${CFP_REVIEWER_SESSION_COOKIE}=${token}` }; expect(await enforceEventAccess(requestFor('/events/gated/reviewer', { headers }))).toBeNull();
  for (const path of ['/events/gated/reviewer/child', '/events/other/reviewer', '/events/gated/schedule']) expect((await enforceEventAccess(requestFor(path, { headers })))?.status).toBe(404);
  for (const cookie of ['', `${CFP_REVIEWER_SESSION_COOKIE}=wrong`]) expect((await enforceEventAccess(requestFor('/events/gated/reviewer', { headers: { cookie } })))?.status).toBe(404);
  mocks.cfpReviewer.mockResolvedValue(null); expect((await enforceEventAccess(requestFor('/events/gated/reviewer', { headers })))?.status).toBe(404); });
it.each([
  [true, 'SCHEDULE', 'PUBLISHED', 'partner.example', '', true], [true, 'SCHEDULE', 'DRAFT', 'partner.example', '', false],
  [true, 'SCHEDULE', 'PUBLISHED', 'evil.example', '', false], [false, 'SCHEDULE', 'PUBLISHED', 'partner.example', '', false],
  [true, 'OTHER', 'PUBLISHED', 'partner.example', '', false], [true, 'SCHEDULE', 'PUBLISHED', '', '203.0.113.9', true],
  [true, 'SCHEDULE', 'PUBLISHED', '', '203.0.114.9', false],
])('reveals embed title only after token, origin/IP and schedule checks: %s %s %s %s %s (#528)', async (enabled, kind, scheduleStatus, host, ip, allowed) => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const { generateMetadata } = await import('@/app/(embed)/embed/[token]/schedule/page');
  mocks.embedConfig.mockResolvedValue({ enabled, kind, allowedDomains: ['partner.example'], allowedCidrs: ['203.0.113.0/24'], event: { name: 'Confidential conference', scheduleStatus } });
  mocks.headers.mockResolvedValue(new Headers({ origin: host ? `https://${host}` : '', 'x-forwarded-for': ip }));
  expect(await generateMetadata({ params: Promise.resolve({ token: 'issued-embed-token' }) })).toEqual({ title: allowed ? 'Schedule — Confidential conference' : 'Embed unavailable', robots: { index: false, follow: false } });
  if (ip) { vi.stubEnv('TRUSTED_PROXY_HOPS', undefined); expect((await generateMetadata({ params: Promise.resolve({ token: 'issued-embed-token' }) })).title).toBe('Embed unavailable'); }
  mocks.embedConfig.mockResolvedValue(null); expect((await generateMetadata({ params: Promise.resolve({ token: 'unknown-embed-token' }) })).title).toBe('Embed unavailable'); });
it('only grants minimal chrome to verified capabilities or the unlock form (#528)', async () => { mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'PUBLISHED', visibility: 'PUBLIC' });
  for (const path of ['/events/gated/register/group', '/events/gated/register/group?order=forged&x-event-shell=minimal', '/events/gated/schedule']) {
    const response = await middleware(requestFor(path, { headers: { 'x-event-shell': 'minimal', 'x-pathname': '/events/gated/access' } }));
    expect(response.status).toBe(200); expect(response.headers.get('x-middleware-request-x-event-shell')).toBe('full'); }
  mocks.groupOrder.mockResolvedValue({ id: 'order' });
  expect((await middleware(requestFor('/events/gated/register/group?order=issued'))).headers.get('x-middleware-request-x-event-shell')).toBe('minimal');
  mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', status: 'DRAFT', visibility: 'PRIVATE' });
  expect((await middleware(requestFor('/events/gated/register/group?order=issued'))).headers.get('x-middleware-request-x-event-shell')).toBe('minimal');
  mocks.groupOrder.mockResolvedValue(null);
  for (const path of ['register/group?order=forged', 'schedule?token=issued', 'access']) {
    const response = await middleware(requestFor('/events/gated/' + path, { headers: { 'x-event-shell': 'full', 'x-pathname': '/events/gated/register/group?order=issued' } }));
    expect([response.status, await response.text()]).toEqual([404, '']); } });
it('forces a document load before an RSC navigation can mount a minimal destination (#528)', async () => {
  for (const path of ['/events/gated/access', '/events/gated/register/group?order=issued']) {
    mocks.groupOrder.mockResolvedValue({ id: 'issued' }); for (const method of ['GET', 'POST']) { const response = await middleware(requestFor(path, { method, headers: { RSC: '1', 'next-router-state-tree': '[]' } }));
      expect(response.headers.get('content-type')).toBe(method === 'GET' ? 'text/html' : null);
      if (method === 'GET') { expect(await response.text()).toBe(''); expect(response.headers.get('cache-control')).toBe('private, no-store'); } } }
});
