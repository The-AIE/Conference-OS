/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clientIpFromRequest, clientIpFromHeaders, checkRateLimit, assertPublicActionRateLimit, _resetRateLimitForTests } from '@/lib/rate-limit';
import { clientIpFromHeaders as embedIp, evaluateEmbedAccess } from '@/lib/embed-access';
import { clientIpForEventAccess } from '@/lib/event-access-server';
import { rateLimit as agentRateLimit, clientKey } from '@/lib/agent-guardrails';
import { recordEulaAcceptance } from '@/lib/legal/eula-acceptance';
import { resolveConsentSourceIp } from '@/lib/sponsor-consent-server';

import { verifyEventAccessPasswordAction } from '@/app/(public)/events/[eventSlug]/access/actions';
import { _resetEventAccessRateLimitForTests } from '@/lib/event-access';

const state = vi.hoisted(() => ({ headers: new Headers(), rows: [] as Record<string, unknown>[] }));
vi.mock('next/headers', () => ({ headers: async () => state.headers }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: vi.fn(async () => ({ status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null })) }, eulaAcceptance: { create: async ({ data }: { data: Record<string, unknown> }) => {
  state.rows.push(data); return { id: 'acceptance', version: data.version };
} } } }));

beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
  vi.stubEnv('RATE_LIMIT_BACKEND', 'memory');
  state.headers = new Headers(); state.rows = [];
  _resetRateLimitForTests();
});
afterEach(() => { vi.unstubAllEnvs(); _resetRateLimitForTests(); });

function forged(ip: string) {
  return new Headers({ 'x-vercel-forwarded-for': ip, 'x-forwarded-for': ip,
    'x-real-ip': ip, 'cf-connecting-ip': ip, forwarded: `for=${ip}` });
}

it('ignores all caller forwarding headers without a trusted proxy', async () => {
  state.headers = forged('203.0.113.9');
  expect(clientIpFromRequest({ headers: state.headers })).toBe('unknown');
  expect(await clientIpFromHeaders()).toBe('unknown');
  expect(clientKey(new Request('https://example.test', { headers: state.headers }), 'event')).toBe('event:unknown');
});

it.each(['x-forwarded-for', 'x-vercel-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'forwarded'])(
  'ignores an isolated caller header %s without a proxy', (header) => {
    expect(clientIpFromRequest({ headers: new Headers({ [header]: '203.0.113.9' }) })).toBe('unknown');
  },
);

it('uses the transport socket when supplied and no proxy is configured', () => {
  const request = { headers: forged('203.0.113.9'), socket: { remoteAddress: '192.0.2.5' } };
  expect(clientIpFromRequest(request)).toBe('192.0.2.5');
});

it('trusts only the Vercel platform address on Vercel and fails closed if absent', () => {
  vi.stubEnv('VERCEL', '1');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  state.headers = forged('203.0.113.9');
  state.headers.set('x-vercel-forwarded-for', '198.51.100.7');
  expect(clientIpFromRequest({ headers: state.headers })).toBe('198.51.100.7');
  state.headers.delete('x-vercel-forwarded-for');
  expect(clientIpFromRequest({ headers: state.headers })).toBe('unknown');
});

it('selects a configured trusted hop from the right, ignoring a forged prefix and platform header', async () => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
  state.headers = forged('203.0.113.9');
  state.headers.set('x-forwarded-for', '203.0.113.9, 198.51.100.7, 10.0.0.1');
  expect(clientIpFromRequest({ headers: state.headers })).toBe('198.51.100.7');
  expect(await clientIpFromHeaders()).toBe('198.51.100.7');
  expect(await clientIpForEventAccess()).toBe('198.51.100.7');
  expect(embedIp(state.headers)).toBe('198.51.100.7');
  expect(await resolveConsentSourceIp()).toBe('198.51.100.7');
});

it.each(['-1', '1.5', 'abc', '01', '99999999999999999'])('fails closed for invalid trusted-hop count %s', (hops) => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', hops);
  expect(clientIpFromRequest({ headers: forged('203.0.113.9') })).toBe('unknown');
});

it.each(['', 'not-an-address', '203.0.113.9:42', '203.0.113.9, 198.51.100.7'])('rejects malformed platform addresses: %s', (value) => {
  vi.stubEnv('VERCEL', '1');
  state.headers = forged('203.0.113.9');
  state.headers.set('x-vercel-forwarded-for', value);
  expect(clientIpFromRequest({ headers: state.headers })).toBe('unknown');
});

it('rejects a short proxy chain and canonicalizes IPv6 bucket addresses', () => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
  expect(clientIpFromRequest({ headers: forged('203.0.113.9') })).toBe('unknown');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const headers = new Headers({ 'x-forwarded-for': '2001:0db8:0:0:0:0:0:1' });
  expect(clientIpFromRequest({ headers })).toBe('2001:db8::1');
});

it('normalizes IPv4-mapped addresses for IPv4 CIDR checks', () => {
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const headers = new Headers({ 'x-forwarded-for': '::ffff:192.0.2.1' });
  expect(clientIpFromRequest({ headers })).toBe('192.0.2.1');
  expect(evaluateEmbedAccess({ enabled: true, allowedDomains: [], allowedCidrs: ['192.0.2.0/24'],
    requestHost: null, clientIp: embedIp(headers) }).allowed).toBe(true);
});

it('cannot reset a real abuse counter by rotating forged headers', async () => {
  for (let i = 1; i <= 3; i++) {
    const result = await checkRateLimit({ bucket: '533-abuse', limit: 2, windowMs: 60_000,
      key: clientIpFromRequest({ headers: forged(`203.0.113.${i}`) }) });
    expect(result.allowed).toBe(i <= 2);
  }
});

it('cannot enter a CIDR-only embed allowlist with a forged address', () => {
  const result = evaluateEmbedAccess({ enabled: true, allowedDomains: [], allowedCidrs: ['203.0.113.0/24'],
    requestHost: null, clientIp: embedIp(forged('203.0.113.9')) });
  expect(result.allowed).toBe(false);
});

it('cannot poison stored EULA evidence or consent source addresses', async () => {
  state.headers = forged('203.0.113.9');
  await recordEulaAcceptance({ acceptedByClerkId: 'user' });
  expect(state.rows[0].ipAddress).toBeUndefined();
  expect(await resolveConsentSourceIp()).toBeUndefined();
});

// Exercise every adapter with unavailable transport data, including duplicate
// platform headers (Headers combines them into a list, which must be rejected).
it.each([
  ['default', '', undefined, null],
  ['self-hosted missing chain', '', '2', null],
  ['Vercel missing', '1', '2', null],
  ['Vercel malformed', '1', '2', 'not-an-address'],
  ['Vercel repeated', '1', '2', '192.0.2.1, 192.0.2.2'],
] as const)('shares conservative adapter budgets and omits evidence: %s', async (_label, vercel, hops, platform) => {
  vi.stubEnv('VERCEL', vercel);
  vi.stubEnv('TRUSTED_PROXY_HOPS', hops);
  for (let i = 1; i <= 6; i++) {
    state.headers = forged(`203.0.113.${i}`);
    if (platform === null) state.headers.delete('x-vercel-forwarded-for');
    else state.headers.set('x-vercel-forwarded-for', platform);
    expect(clientIpFromRequest({ headers: state.headers })).toBe('unknown');
    expect(await clientIpFromHeaders()).toBe('unknown');
    expect(await clientIpForEventAccess()).toBe('unknown');
    expect(clientKey(new Request('https://example.test', { headers: state.headers }), 'event')).toBe('event:unknown');
    expect((await assertPublicActionRateLimit('533-action', 'publicSensitive')).ok).toBe(i <= 5);
    expect(embedIp(state.headers)).toBeNull();
    expect(evaluateEmbedAccess({ enabled: true, allowedDomains: [], allowedCidrs: ['203.0.113.0/24'],
      requestHost: null, clientIp: embedIp(state.headers) }).allowed).toBe(false);
    expect(await resolveConsentSourceIp()).toBeUndefined();
    await recordEulaAcceptance({ acceptedByClerkId: 'user' });
  }
  expect(state.rows).toHaveLength(6);
  expect(state.rows.every(row => row.ipAddress === undefined)).toBe(true);
  expect(JSON.stringify(state.rows)).not.toContain('203.0.113');
});

it.each(['198.51.100.7', '2001:0db8::1', '::ffff:192.0.2.1'])(
  'Vercel platform address survives forged alternatives: %s', (platform) => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('TRUSTED_PROXY_HOPS', 'invalid');
    for (let i = 1; i <= 3; i++) {
      const headers = forged(`203.0.113.${i}`);
      headers.set('x-vercel-forwarded-for', platform);
      expect(clientIpFromRequest({ headers })).toBe(
        platform === '198.51.100.7' ? platform : platform.startsWith('2001') ? '2001:db8::1' : '192.0.2.1');
    }
  },
);
it.each(['192.0.2.1', 'not-an-address'])('rejects repeated platform header containing %s', value => {
  vi.stubEnv('VERCEL', '1');
  const headers = forged('203.0.113.9');
  headers.set('x-vercel-forwarded-for', '192.0.2.1');
  headers.append('x-vercel-forwarded-for', value);
  expect(clientIpFromRequest({ headers })).toBe('unknown');
});
it.each(['192.0.2.1, bad', 'bad, 10.0.0.1', '192.0.2.1,', ',10.0.0.1'])(
  'rejects malformed trusted suffix %s without fallback', chain => {
    vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
    const headers = forged('203.0.113.9');
    headers.set('x-forwarded-for', chain);
    expect(clientIpFromRequest({ headers })).toBe('unknown');
  },
);

it.each([undefined, '1'])('keeps event unlock and agent budgets for unknown addresses (Vercel=%s)', async vercel => {
  vi.stubEnv('VERCEL', vercel);
  _resetEventAccessRateLimitForTests();
  const now = vercel ? 10_000_000 : 20_000_000;
  for (let i = 1; i <= 16; i++) {
    state.headers = forged(`203.0.113.${i}`);
    state.headers.delete('x-vercel-forwarded-for');
    const key = clientKey(new Request('https://example.test', { headers: state.headers }), `event-${vercel}`);
    expect(agentRateLimit(key, now).ok).toBe(i <= 15);
    const result = await verifyEventAccessPasswordAction({ eventSlug: 'event', password: '' });
    if (i <= 10) expect(result).toEqual({ ok: true, redirectTo: '/events/event' });
    else expect(result).toEqual({ ok: false, error: 'Too many attempts. Please wait a few minutes and try again.' });
  }
  _resetEventAccessRateLimitForTests();
});
it('rejects event unlock when the event status is missing (#528)', async () => { const { prisma } = await import('@/lib/db');
  vi.mocked(prisma.event.findUnique).mockResolvedValueOnce({ visibility: 'PUBLIC', accessPasswordHash: null } as never);
  expect(await verifyEventAccessPasswordAction({ eventSlug: 'event', password: '' })).toEqual({ ok: false, error: 'Event not found.' }); });
