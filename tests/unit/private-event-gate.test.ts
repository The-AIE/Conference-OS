/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'; import { NextRequest } from 'next/server'; const requestFor = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(`http://localhost${path}`, init);
import { readFileSync, readdirSync } from 'node:fs'; import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), registration: vi.fn(), staff: vi.fn(), brand: vi.fn(), banner: vi.fn(), headers: vi.fn(), invitee: vi.fn(), sponsorCompTicket: vi.fn(), cfpReviewer: vi.fn(), groupSeat: vi.fn(), groupOrder: vi.fn(), mediaRegistration: vi.fn(), directoryConnectToken: vi.fn(), embedConfig: vi.fn(), promoterReport: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.findUnique, findFirst: mocks.banner }, registration: { findFirst: mocks.registration }, auditLog: { findFirst: async () => null }, ...Object.fromEntries(['invitee', 'sponsorCompTicket', 'cfpReviewer', 'groupSeat', 'groupOrder', 'mediaRegistration', 'directoryConnectToken', 'embedConfig', 'promoterReport'].map((model) => [model, { findUnique: mocks[model as keyof typeof mocks], findFirst: mocks[model as keyof typeof mocks] }])) } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.staff })); vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); }, notFound: () => { throw new Error('not found'); } }));
vi.mock('next/headers', () => ({ headers: mocks.headers, cookies: async () => ({ get: () => undefined }) })); import DemoPreviewPage from '@/app/(public)/demo-preview/page'; import { resolvePublicEventAccess as resolveAccess } from '@/lib/public-event-access';
import { EVENT_API_ACCESS_EXCEPTIONS, EVENT_API_MIDDLEWARE_ROUTES, eventApiAccessViolations as apiViolations, eventCapabilityAccessViolations as capabilityViolations } from '@/lib/event-api-access-guard'; import middleware, { config, isProtectedRouteFallback } from '@/middleware';
import { enforceEventAccess } from '@/lib/middleware/event-access'; import { eventAccessCookieName as cookieName, evaluateEventAccessGate, issueEventAccessToken as issueUnlock, EVENT_CAPABILITY_ROUTES } from '@/lib/event-access';
import { hashInviteClaimToken } from '@/lib/invite-lists'; import { hashCompClaimToken } from '@/lib/sponsor-comp-tickets';
import { issueCfpReviewerInviteToken, issueCfpReviewerSessionToken, CFP_REVIEWER_SESSION_COOKIE } from '@/lib/cfp-reviewer-invite'; import { issueConfirmationToken } from '@/lib/confirmation-token'; import { clientIpForEventAccess } from '@/lib/event-access-server';
const setEvent = (fields: Record<string, unknown>) => mocks.findUnique.mockResolvedValue({ id: 'gated', slug: 'gated', ...fields });

const cardRequest = (origin: string, cookie: string) => new NextRequest(`${origin}/api/og/card?eventSlug=gated&quoteId=quote&sessionId=session`, { headers: { cookie } });
const unlockCookie = () => `${cookieName('gated')}=${issueUnlock('gated', 'current-hash')}`;
const expectPrivate = (res: Response) => expect(res.headers.get('cache-control')).toBe('private, no-store');
const gate = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => enforceEventAccess(requestFor(path, init)); const visit = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => middleware(requestFor(path, init)); beforeEach(() => {
  vi.stubEnv('VERCEL', undefined); vi.stubEnv('TRUSTED_PROXY_HOPS', undefined); mocks.staff.mockResolvedValue(null);
  for (const model of ['invitee', 'sponsorCompTicket', 'cfpReviewer', 'groupSeat', 'groupOrder', 'mediaRegistration', 'directoryConnectToken', 'embedConfig', 'promoterReport'] as const) mocks[model].mockResolvedValue(null);
  vi.stubEnv('EVENT_ACCESS_SECRET', 'unit-signing-key'); setEvent({ demoMode: true, status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'current-hash' }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it.each(['/events/gated/schedule', '/events/gated/new-child', '/events/gated/export.csv'])('gates spoofed RSC requests: %s', async (path) => { const req = requestFor(path, { headers: {
    RSC: '1', 'x-pathname': '/events/gated/access', 'x-invoke-path': '/events/gated/access', 'next-url': '/events/gated/access', } }); const res = await middleware(req); expect(res.status).toBe(307); expect(res.headers.get('location')).toContain('/events/gated/access'); expectPrivate(res); });
it('only exempts the exact access form', async () => { expect((await visit('/events/gated/access')).status).toBe(200); expect((await visit('/events/gated/access/child')).status).toBe(307); });
it('invalidates unlocks on password rotation', () => { const env = { EVENT_ACCESS_SECRET: 'unit-signing-key' }; const token = issueUnlock('gated', 'current-hash', Date.now(), env); expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'current-hash', cookieToken: token, env }).allowed).toBe(true);
  expect(evaluateEventAccessGate({ eventSlug: 'gated', visibility: 'PRIVATE', accessPasswordHash: 'rotated-hash', cookieToken: token, env }).allowed).toBe(false); });
it.each([{ NODE_ENV: 'production' }, { NODE_ENV: 'test' }, { VERCEL_ENV: 'preview' }, {}])('requires a signing key outside development: %j', (env) => { expect(() => issueUnlock('gated', 'current-hash', Date.now(), env)).toThrow(/EVENT_ACCESS_SECRET/); });
it('rate-limits by trusted platform IP', async () => { vi.stubEnv('VERCEL', '1');
  mocks.headers.mockResolvedValue(new Headers({ 'x-vercel-forwarded-for': '192.0.2.10', 'x-forwarded-for': '192.0.2.99' })); expect(await clientIpForEventAccess()).toBe('192.0.2.10'); vi.stubEnv('VERCEL', undefined); expect(await clientIpForEventAccess()).toBe('unknown'); });
it('fails closed on lookup errors', async () => { mocks.findUnique.mockRejectedValue(new Error('database unavailable')); const res = await visit('/events/gated/schedule'); expect(res.status).toBe(503); expect(await res.text()).toBe(''); });
it('opens public events; hides passwordless private events', async () => { for (const visibility of [null, 'PUBLIC', 'PRIVATE']) {
    mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility, accessPasswordHash: null }); expect((await visit('/events/open/schedule')).status).toBe(visibility === 'PRIVATE' ? 404 : 200); } });
const childPaths = readdirSync('src/app/(public)/events/[eventSlug]', { recursive: true, encoding: 'utf8' })
  .filter((file) => /(?:^|\/)(?:page|route)\.tsx?$/.test(file))
  .map((file) => `/events/gated/${file.replace(/(?:page|route)\.tsx?$/, '').replace(/\[[^/]+\]/g, 'child')}`)
  .filter((path) => path !== '/events/gated/access/'); it('matches and gates all current and future event routes', async () => { const token = issueUnlock('gated', 'current-hash'); expect(childPaths.length).toBeGreaterThan(0);
  for (const path of [...childPaths, '/events/gated/future/export']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path }), path).toBe(true); expect((await visit(path)).status, path).toBe(307);
    const req = requestFor(path, { headers: { cookie: `${cookieName('gated')}=${token}`, RSC: '1' } }); expect(await enforceEventAccess(req), path).toBeNull();
    const unlocked = await middleware(req); expect(unlocked.status, path).toBe(isProtectedRouteFallback(path) ? 307 : 200); expect(unlocked.headers.get('location') ?? '', path).not.toContain('/events/gated/access');
    if (!isProtectedRouteFallback(path)) expect(unlocked.headers.get('cache-control'), path).toBe('private, no-store'); } }); it('gates domain rewrites with private redirects', async () => { for (const path of ['/', '/schedule']) {
    const res = await middleware(new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example' } }));
  expect(res.status).toBe(307); expect(res.headers.get('location')).toBe('https://private.example/events/gated/access'); expectPrivate(res); expect(await res.text()).toBe('');
  const unlocked = await middleware(new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example', cookie: unlockCookie() } }));
  expect(unlocked.headers.get('x-middleware-rewrite')).toBe(`https://private.example/events/gated${path === '/' ? '' : path}`); expectPrivate(unlocked); } });
it.each(['GET', 'POST'])('preserves public %s headers and body', async (method) => { mocks.findUnique.mockResolvedValue({ id: 'open', slug: 'open', status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null });
  const headers = { cookie: 'fixture=value', RSC: '1', 'next-router-prefetch': '1', 'next-action': 'fixture-action', 'content-type': 'text/plain' }; for (const path of ['/events/open/register', '/api/events/open/notify', '/api/track']) {
    const req = requestFor(path, { method, headers, ...(method === 'POST' ? { body: 'fixture body' } : {}) }); const res = await middleware(req); expect(res.headers.get('x-middleware-next')).toBe('1');
    for (const [name, value] of Object.entries(headers)) expect(res.headers.get(`x-middleware-request-${name}`)).toBe(value); expect(await req.text()).toBe(method === 'POST' ? 'fixture body' : ''); } });
it.each(['GET', 'POST'])('makes hidden and missing access pages identical: %s', async (method) => { for (const event of [null, { status: 'DRAFT', visibility: 'PRIVATE', accessPasswordHash: 'hash' }, { status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: null }]) {
    mocks.findUnique.mockResolvedValue(event && { id: 'gated', slug: 'gated', ...event }); for (const path of ['access', 'access/child', 'register', 'register/group/claim/bearer', 'register/transfer/bearer', 'volunteer', 'calendar.ics']) {
      const res = await visit(`/events/gated/${path}`, { method, headers: path === 'access' ? { cookie: `${cookieName('gated')}=${issueUnlock('gated', 'hash')}` } : {} }); expect([res.status, await res.text()], path).toEqual([404, '']); } } });
it('admits only valid ticket links on drafts', async () => { vi.stubEnv('CONFIRMATION_TOKEN_SECRET', 'unit-signing-key'); vi.useFakeTimers({ now: new Date('2026-01-01') }); setEvent({ status: 'DRAFT', visibility: 'PUBLIC', accessPasswordHash: null });
  const token = issueConfirmationToken('registration', 'gated'); const expiresAt = new Date(); for (const path of [`confirmation?token=${token}`, `verify/email?token=${'v'.repeat(43)}`, `register/transfer/${'t'.repeat(43)}`]) {
    mocks.registration.mockImplementation(async ({ where }) => (!where.transferTokenExpiresAt || (where.transferTokenExpiresAt.gt ? expiresAt > where.transferTokenExpiresAt.gt : expiresAt >= where.transferTokenExpiresAt.gte)) ? { id: 'registration' } : null);
    for (const method of ['GET', 'POST']) expect(await gate(`/events/gated/${path}`, { method })).toBeNull(); mocks.registration.mockResolvedValue(null); expect((await gate(`/events/gated/${path}`))?.status).toBe(404); }
  for (const path of ['/preferences?token=fixture', '/api/webhooks/stripe', '/api/webhooks/resend', '/api/webhooks/twilio/sms']) expect(await gate(path)).toBeNull(); });
it.each(['/events/gated.svg/access', '/events/gated/schedule/hidden.svg'])('gates dynamic extensions: %s', (path) => { expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true); });
const paths = [...Object.values(EVENT_API_MIDDLEWARE_ROUTES), '/api/public/session-card-data?eventSlug=gated&sessionId=session']; it.each(paths)('denies before handler execution: %s', async (path) => { for (const host of ['localhost', 'private.example']) {
    const res = await middleware(new NextRequest(`https://${host}${path}`, { headers: { host } })); expect(res.status).toBe(path.startsWith('/api/') ? 401 : 307); expectPrivate(res); expect(await res.text()).not.toContain('current-hash'); } });
it.each(paths)('accepts event-bound unlocks: %s', async (path) => { const res = await visit(path, { headers: { cookie: unlockCookie() } }); expect(res.status).toBe(200); expectPrivate(res); });
it.each(['DRAFT', 'CANCELLED', 'COMING_SOON'])('hides unpublished events: %s', async (status) => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', status, visibility: 'PUBLIC', accessPasswordHash: null }); expect(await resolveAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 }); });
it.each(['DRAFT', 'CANCELLED', 'COMING_SOON', 'PUBLISHED', 'COMPLETED'])('checks publication before unlock cookies: %s', async (status) => { const cookie = unlockCookie();
  const event = { id: 'gated', slug: 'gated', status, visibility: 'PRIVATE', accessPasswordHash: 'current-hash' }; mocks.findUnique.mockImplementation(async ({ where }) => where.slug === 'gated' ? event : null); for (const path of ['/events/gated/schedule', '/api/public/brand?slug=gated']) {
    const res = await visit(path, { headers: { cookie } }); const missing = await visit(path.replace('gated', 'missing'), { headers: { cookie } });
    const absent = [missing.status, await missing.text(), missing.headers.get('cache-control')]; expect(absent).toEqual([404, '', 'private, no-store']);
    if (['PUBLISHED', 'COMPLETED'].includes(status)) expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'private, no-store']); else expect.soft([res.status, await res.text(), res.headers.get('cache-control')], path).toEqual(absent); } });
it.each(['/', '/schedule', '/access'])('hides domain mappings in route and middleware: %s', async (path) => { const { GET } = await import('@/app/api/public/custom-domain/route');
  const signatures = []; for (const event of [null, { status: 'DRAFT', accessPasswordHash: 'current-hash' }, { status: 'PUBLISHED', accessPasswordHash: null }]) {
    mocks.findUnique.mockResolvedValue(event && { id: 'gated', slug: 'gated', name: 'Confidential conference', visibility: 'PRIVATE', ...event }); const req = new NextRequest(`https://private.example${path}`, { headers: { host: 'private.example' } });
    const responses = [await GET(requestFor('/api/public/custom-domain?host=private.example')), await middleware(req)];
    for (const res of responses) signatures.push([res.status, await res.text(), res.headers.get('cache-control'), ...['location', 'x-middleware-rewrite', 'x-middleware-next', 'x-event-slug', 'x-event-custom-domain'].map((header) => res.headers.get(header))]); }
  for (const signature of signatures) expect.soft(signature).toEqual([404, '', 'private, no-store', null, null, null, null, null]); });
it('admits staff to private events', async () => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', status: 'DRAFT', visibility: 'PRIVATE', accessPasswordHash: null }); expect(await resolveAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 });
  mocks.staff.mockResolvedValue({ kind: 'member', eventMemberRole: 'ADMIN' }); expect(await resolveAccess('gated', undefined)).toMatchObject({ ok: true }); });
it.each(readdirSync('public/events', { recursive: true, encoding: 'utf8' }).filter((path) => path.includes('.')))('serves only exact static assets without lookups: %s', async (asset) => { expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/${asset}` })).toBe(true); expect((await visit(`/events/${asset}`)).status).toBe(200); expect(mocks.findUnique).not.toHaveBeenCalled(); expect((await visit(`/events/${asset}/child`)).status).toBe(307); });
it('matches generated documents and icons', () => { for (const path of ['calendar.ics', 'sponsors/prospectus/pdf', 'icon/dark', 'apple-icon']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/gated/${path}` })).toBe(true); } });
it.each(['/events/gated/schedule', '/api/public/brand?slug=gated'])('rejects forged, stale and cross-event cookies: %s', async (path) => { for (const token of ['forged.cookie', issueUnlock('gated', 'old-hash'), issueUnlock('other-event', 'current-hash')]) {
    const res = await middleware(new NextRequest(`https://conference.example${path}`, { headers: { cookie: `${cookieName('gated')}=${token}` } })); expect(res.status).toBe(path.startsWith('/api/') ? 401 : 307); } });
it('uses the first decoded slug and fails closed on lookup errors', async () => { await middleware(new NextRequest('https://conference.example/api/public/brand?slug=%67ated&slug=other')); expect(mocks.findUnique.mock.calls.at(-1)?.[0].where).toEqual({ slug: 'gated' }); mocks.findUnique.mockRejectedValue(new Error('unavailable'));
  const res = await middleware(new NextRequest('https://conference.example/api/public/brand?slug=gated')); expect(res.status).toBe(503); expect(await res.text()).toBe(''); });
it.each(['/embed/fixture-capability/schedule', '/reports/fixture-capability', '/demo-preview?event=gated'])('gates other event content: %s', async (path) => { const res = await middleware(new NextRequest(`https://conference.example${path}`)); if (path.startsWith('/demo-preview')) {
    expect(res.status).toBe(200); await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/sign-in?redirect_url=%2Forganizer%2Fevents%2Fgated'); } else {
    expect(res.status).toBe(404); expect(await res.text()).toBe(''); } });
it('preserves organizer sign-in on unpublished events', async () => { mocks.findUnique.mockResolvedValue({ id: 'event', slug: 'gated', demoMode: false, status: 'DRAFT' }); expect((await middleware(new NextRequest('https://conference.example/demo-preview?event=gated'))).status).toBe(200);
  await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/sign-in?'); expect(mocks.staff).not.toHaveBeenCalled(); });
it('hides private domain metadata', async () => { const { GET } = await import('@/app/api/public/custom-domain/route'); const res = await GET(new NextRequest('https://conference.example/api/public/custom-domain?host=private.example'));
  expect(res.status).toBe(401); expect(await res.text()).not.toContain('PUBLISHED'); expectPrivate(res); }); const sources = Object.fromEntries(readdirSync('src/app/api', { recursive: true, encoding: 'utf8' })
  .filter((path) => /(?:^|\/)route\.tsx?$/.test(path))
  .map((path) => [`src/app/api/${path}`, readFileSync(`src/app/api/${path}`, 'utf8')])); it('inventories all event and owned-record APIs', () => { expect(apiViolations(sources)).toEqual([]);
  for (const [path, reason] of Object.entries(EVENT_API_ACCESS_EXCEPTIONS)) {
    expect(sources, path).toHaveProperty(path); expect(reason.length, path).toBeGreaterThan(20); } }); it('requires actual gate calls on new APIs', () => { for (const source of [
    'export async function GET(req) { return lookup(req.eventSlug); }',
    'export async function GET(req) { return lookup(req.sessionId); }',
    'import { requirePublicEventAccess } from "@/lib/public-event-access";', '// requirePublicEventAccess(req, slug)',
    'const example = "requirePublicEventAccess(req, slug)";',
  ]) expect(apiViolations({ 'src/app/api/new/route.ts': source })).toEqual(['src/app/api/new/route.ts']); expect(apiViolations({ 'src/app/api/new/route.ts': 'await requirePublicEventAccess(req, slug)' })).toEqual([]); });
it('rejects neighboring exemptions and removed gates', () => { const unregistered = 'src/app/api/new/route.ts'; expect(apiViolations({ [unregistered]: 'return event;' }, Object.create({ [unregistered]: 'inherited exception' }))).toEqual([unregistered]);
  const existing = 'src/app/api/public/session-card-data/route.ts'; expect(apiViolations({ [existing]: sources[existing].replace('await requirePublicEventAccess(req, eventSlug)', 'undefined') })).toEqual([existing]); for (const path of Object.keys(EVENT_API_ACCESS_EXCEPTIONS)) {
    const neighbor = path.replace('/route.', '/extra/route.'); expect(apiViolations({ [neighbor]: 'return event;' })).toEqual([neighbor]); expect(apiViolations({ [path]: 'return event;' }, {})).toEqual([path]); } });
it('enforces every middleware exception before its handler', async () => { for (const [path, url] of Object.entries(EVENT_API_MIDDLEWARE_ROUTES)) {
    expect(sources, path).toHaveProperty(path); expect((await enforceEventAccess(new NextRequest(`https://conference.example${url}`)))?.status, path).toBe(401); expect(apiViolations({ [path]: 'return event;' }, {}, {})).toEqual([path]); } });
vi.mock('@/lib/public-brand', () => ({ getPublicBrand: mocks.brand })); vi.mock('next/og', () => ({ ImageResponse: class extends Response {
  constructor(_element: unknown, options: ResponseInit) { super('image', options); }
} })); import { GET as brand } from '@/app/api/public/brand/route'; import { GET as banner } from '@/app/api/events/[eventSlug]/banner/route'; import { GET as quote } from '@/app/api/og/quote-card/route'; import { GET as speaker } from '@/app/api/og/speaker-card/route';
it('prevents shared brand and banner caching', async () => { mocks.brand.mockResolvedValue({ eventSlug: 'gated', name: 'Confidential' }); mocks.banner.mockResolvedValue({ bannerUrl: 'data:image/png;base64,aW1hZ2U=' });
  const req = requestFor('/api/public/brand?slug=gated', { headers: { cookie: unlockCookie() } }); expect((await brand(req)).headers.get('cache-control')).toBe('private, no-store'); expect((await banner(req, { params: Promise.resolve({ eventSlug: 'gated' }) })).headers.get('cache-control')).toBe('private, no-store'); });
function mockCardFetch() { const fetch = vi.fn().mockResolvedValue(Response.json({ eventSlug: 'gated', eventName: 'Event', title: 'Session', sessionTitle: 'Session', quoteText: 'Quote', speakerName: 'Speaker' })); vi.stubGlobal('fetch', fetch); return fetch; }
it.each([quote, speaker])('forwards scoped credentials to configured HTTPS card origins only', async (handler) => { vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://conference.example');
  const fetch = mockCardFetch();   const res = await handler(cardRequest('https://spoofed.example', 'unrelated=private; cos_evt_access_gated=fixture; __session=staff-session'));
  expect(res.status).toBe(200); expectPrivate(res); expect(String(fetch.mock.calls[0][0])).toMatch(/^https:\/\/conference\.example\/api\/public\//);
  expect(fetch.mock.calls[0][1]).toMatchObject({ cache: 'no-store', headers: { cookie: 'cos_evt_access_gated=fixture; __session=staff-session' } }); });
it.each([quote, speaker])('strips credentials on HTTP card fetches', async (handler) => { vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://conference.example');
  const fetch = mockCardFetch();   await handler(cardRequest('https://conference.example', 'cos_evt_access_gated=fixture; __session=staff-session')); expect(fetch.mock.calls[0][1].headers.cookie).toBe(''); });
it.each(['invite', 'sponsor-claim', 'reviewer-invite', 'register/group/claim', 'group-order', 'media/resources', 'media-download', 'connect', 'embed', 'report'])('admits only issued draft capabilities: %s', async (family) => { vi.stubEnv('CFP_REVIEWER_INVITE_SECRET', 'unit-signing-key');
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
  expect(await gate(path), family).toBeNull(); for (const denied of [path.replace(token, 'wrong'), path.replace(token, ''), path.replace('/gated/', '/missing/'), path.includes('?') ? path.replace('?', '/child?') : `${path}/child`]) {
    if (denied === path) continue; const res = await gate(denied); expect([res?.status, await res?.text()], denied).toEqual([404, '']); } });
it.each(['media/confirm?id=application', 'media-partners/confirm?id=application', 'scholarships/confirm?id=application', 'save-the-date', 'register/group/claim', 'invite', 'volunteers'])('rejects non-bearer parameters: %s', async (path) => { setEvent({ status: 'DRAFT', visibility: 'PUBLIC' }); const res = await gate(`/events/gated/${path}`); expect([res?.status, await res?.text()]).toEqual([404, '']); });
it('requires real token checks for capability entries', () => { const handlers = Object.fromEntries(EVENT_CAPABILITY_ROUTES.map(([, file]) => [file, readFileSync(`src/app/${file}`, 'utf8')])); expect(capabilityViolations(handlers)).toEqual([]);
  const invite = '(public)/events/[eventSlug]/invite/[claimToken]/page.tsx'; expect(capabilityViolations({ ...handlers, [invite]: handlers[invite].replace('prisma.invitee.findUnique(', 'removedLookup(') })).toContain(invite); for (const [, file, check] of EVENT_CAPABILITY_ROUTES) {
    for (const source of ['', `// ${check}(token)`, `const s = "${check}(token)";`, handlers[file].replaceAll(`${check}(`, 'removedCheck(')]) {
      expect(capabilityViolations({ ...handlers, [file]: source }), file).toContain(file); }
    expect(capabilityViolations({ ...handlers, [file]: undefined as unknown as string })).toContain(file); } }); it('scopes reviewer sessions to their draft queue', async () => { vi.stubEnv('CFP_REVIEWER_INVITE_SECRET', 'unit-signing-key');
  setEvent({ status: 'DRAFT', visibility: 'PRIVATE' }); mocks.cfpReviewer.mockResolvedValue({ event: { slug: 'gated' }, eventId: 'gated', status: 'ACTIVE' });
  const { token } = issueCfpReviewerSessionToken({ eventId: 'gated', reviewerId: 'reviewer' }); const headers = { cookie: `${CFP_REVIEWER_SESSION_COOKIE}=${token}` }; expect(await gate('/events/gated/reviewer', { headers })).toBeNull();
  for (const path of ['/events/gated/reviewer/child', '/events/other/reviewer', '/events/gated/schedule']) expect((await gate(path, { headers }))?.status).toBe(404);
  for (const cookie of ['', `${CFP_REVIEWER_SESSION_COOKIE}=wrong`]) expect((await gate('/events/gated/reviewer', { headers: { cookie } }))?.status).toBe(404); mocks.cfpReviewer.mockResolvedValue(null); expect((await gate('/events/gated/reviewer', { headers }))?.status).toBe(404); }); it.each([
  [true, 'SCHEDULE', 'PUBLISHED', 'partner.example', '', true], [true, 'SCHEDULE', 'DRAFT', 'partner.example', '', false],
  [true, 'SCHEDULE', 'PUBLISHED', 'evil.example', '', false], [false, 'SCHEDULE', 'PUBLISHED', 'partner.example', '', false],
  [true, 'OTHER', 'PUBLISHED', 'partner.example', '', false], [true, 'SCHEDULE', 'PUBLISHED', '', '203.0.113.9', true],
  [true, 'SCHEDULE', 'PUBLISHED', '', '203.0.114.9', false],
])('gates embed metadata by token, origin/IP and schedule: %s %s %s %s %s', async (enabled, kind, scheduleStatus, host, ip, allowed) => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1'); const { generateMetadata } = await import('@/app/(embed)/embed/[token]/schedule/page');
  mocks.embedConfig.mockResolvedValue({ enabled, kind, allowedDomains: ['partner.example'], allowedCidrs: ['203.0.113.0/24'], event: { name: 'Confidential conference', scheduleStatus } }); mocks.headers.mockResolvedValue(new Headers({ origin: host ? `https://${host}` : '', 'x-forwarded-for': ip }));
  expect(await generateMetadata({ params: Promise.resolve({ token: 'issued-embed-token' }) })).toEqual({ title: allowed ? 'Schedule — Confidential conference' : 'Embed unavailable', robots: { index: false, follow: false } });
  if (ip) { vi.stubEnv('TRUSTED_PROXY_HOPS', undefined); expect((await generateMetadata({ params: Promise.resolve({ token: 'issued-embed-token' }) })).title).toBe('Embed unavailable'); }
  mocks.embedConfig.mockResolvedValue(null); expect((await generateMetadata({ params: Promise.resolve({ token: 'unknown-embed-token' }) })).title).toBe('Embed unavailable'); });
it('limits reduced chrome to verified capabilities and unlock forms', async () => { setEvent({ status: 'PUBLISHED', visibility: 'PUBLIC' });
  for (const path of ['/events/gated/register/group', '/events/gated/register/group?order=forged&x-event-shell=minimal', '/events/gated/schedule']) {
    const res = await visit(path, { headers: { 'x-event-shell': 'minimal', 'x-pathname': '/events/gated/access' } }); expect(res.status).toBe(200); expect(res.headers.get('x-middleware-request-x-event-shell')).toBe('full'); }
  mocks.groupOrder.mockResolvedValue({ id: 'order' }); expect((await visit('/events/gated/register/group?order=issued')).headers.get('x-middleware-request-x-event-shell')).toBe('minimal'); setEvent({ status: 'DRAFT', visibility: 'PRIVATE' });
  expect((await visit('/events/gated/register/group?order=issued')).headers.get('x-middleware-request-x-event-shell')).toBe('minimal'); mocks.groupOrder.mockResolvedValue(null); for (const path of ['register/group?order=forged', 'schedule?token=issued', 'access']) {
    const res = await visit('/events/gated/' + path, { headers: { 'x-event-shell': 'full', 'x-pathname': '/events/gated/register/group?order=issued' } }); expect([res.status, await res.text()]).toEqual([404, '']); } });
it('forces document loads before RSC capability navigation', async () => {
  for (const path of ['/events/gated/access', '/events/gated/register/group?order=issued']) {
    mocks.groupOrder.mockResolvedValue({ id: 'issued' }); for (const method of ['GET', 'POST']) { const res = await visit(path, { method, headers: { RSC: '1', 'next-router-state-tree': '[]' } }); expect(res.headers.get('content-type')).toBe(method === 'GET' ? 'text/html' : null);
      if (method === 'GET') { expect(await res.text()).toBe(''); expectPrivate(res); } } }
}); it('blocks bearer and searchless route-tree caching', async () => {
  setEvent({ status: 'PUBLISHED', visibility: 'PUBLIC' }); mocks.groupOrder.mockResolvedValue({ id: 'issued' }); mocks.registration.mockResolvedValue({ id: 'reg', transferCount: 0 });
  for (const path of ['/events/gated/confirmation', `/events/gated/confirmation?token=${issueConfirmationToken('reg', 'gated')}`, '/events/gated/register/group', '/events/gated/register/group?order=issued']) {
    for (const headers of [{ 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' }, { RSC: '1', 'next-router-state-tree': '[]' }, { RSC: '1', 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/_tree' }] as Record<string, string>[]) {
      const res = await visit(path, { headers }); expect([res.headers.get('content-type'), res.headers.get('cache-control'), await res.text()]).toEqual(['text/html', 'private, no-store', '']); }
  }
});

it('renders native navigations with empty fetch destinations', async () => {
  setEvent({ status: 'PUBLISHED', visibility: 'PUBLIC' }); mocks.groupOrder.mockResolvedValue({ id: 'issued' });
  expect(await gate('/events/gated/register/group?order=issued', { headers: { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'navigate' } })).toBeNull();
});
