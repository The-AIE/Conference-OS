/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeAttendeeOrgLogo } from '@/lib/attendee-org-logo';
import * as trackers from '@/lib/tracker-hosts';
import { buildContentSecurityPolicy } from '@/lib/security-headers';
import { nextWithCsp } from '@/lib/middleware/request-id';
import { rewriteCustomDomainHost } from '@/lib/middleware/custom-domain';
vi.mock('@/lib/middleware/event-access', () => ({ resolveEventAccessReference: async () => 'conference', enforceEventAccess: async () => null }));
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config } from '@/middleware';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it.each([
  ['/org-marks/Logo.SVG', true],
  ['/org-marks/Logo.SvG', true],
  ['/org-marks/Logo.PNG?theme=dark#mark', true],
  ['/org-marks/Logo.svg?theme=dark#mark', false],
  ['/org-marks/Logo.png', false],
  ['/org-marks/Logo.svg/extra', false],
  ['/org-marks/Logo.svgJSON', false],
  ['/org-marks/Logo.json', true],
  ['/org-marks/Logo.SVG?download=.svg', true],
  ['/events/other/Logo.svg', true],
  ['/brand/dynamic', true],
] as const)('preserves actual custom-domain routing for typed URLs and paths: %s', async (pathname, rewrites) => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  const currentOrigin = 'https://event.example.org';
  const original = currentOrigin + pathname;
  const matches = unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: original });
  expect(matches).toBe(rewrites);
  const route = async (url: string) => {
    if (!unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })) return new URL(url).pathname;
    const response = await rewriteCustomDomainHost(new NextRequest(url, { headers: { host: new URL(url).host } }));
    return new URL(response?.headers.get('x-middleware-rewrite') ?? url).pathname;
  };
  expect(await route(original)).toBe((rewrites ? '/events/conference' : '') + new URL(original).pathname);
  const portable = ['/org-marks/Logo.svg?theme=dark#mark', '/org-marks/Logo.png'].includes(pathname);
  const ctx = { installOrigin: 'https://install.example.org', currentOrigin };
  if (!portable) {
    expect(() => normalizeAttendeeOrgLogo(pathname, ctx)).toThrow();
    expect(() => normalizeAttendeeOrgLogo(original, ctx)).toThrow('image policy');
    vi.stubEnv('IMAGE_REMOTE_HOSTS', 'event.example.org');
  }
  const saved = normalizeAttendeeOrgLogo(original, ctx);
  expect(saved).toBe(portable ? pathname : original);
  expect(await route(new URL(saved!, currentOrigin).href)).toBe(await route(original));
  if (portable) expect(normalizeAttendeeOrgLogo(pathname, ctx)).toBe(pathname);
});
it.each(['https://install.example.org', 'https://preview-144.vercel.app'])('retains nonportable install and preview origins: %s', currentOrigin => {
  const ctx = { installOrigin: 'https://install.example.org', currentOrigin, customDomain: 'event.example.org' };
  for (const pathname of ['/org-marks/Logo.SVG', '/org-marks/Logo.SvG', '/brand/dynamic']) {
    expect(() => normalizeAttendeeOrgLogo(pathname, ctx)).toThrow();
    vi.stubEnv('IMAGE_REMOTE_HOSTS', '');
    expect(() => normalizeAttendeeOrgLogo(currentOrigin + pathname, ctx)).toThrow('image policy');
    vi.stubEnv('IMAGE_REMOTE_HOSTS', new URL(currentOrigin).hostname);
    expect(normalizeAttendeeOrgLogo(currentOrigin + pathname, ctx)).toBe(currentOrigin + pathname);
  }
});
it('keeps the Edge security-header import graph free of generic URL validation and zod', () => {
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
      const name = (statement.moduleSpecifier as ts.StringLiteral).text;
      expect(name).not.toMatch(/zod|url-validation/);
      if (name.startsWith('.')) visit(path.resolve(path.dirname(file), name + '.ts'));
      if (name.startsWith('@/')) visit(path.resolve('src', name.slice(2) + '.ts'));
    }
  }
  visit(path.resolve('src/lib/security-headers.ts'));
});
it('parses tracker configuration once per policy and preserves literal image sources', () => {
  vi.stubEnv('TRACKER_VENDORS', 'ga,meta,linkedin');
  vi.stubEnv('VERCEL_ENV', 'production');
  const spy = vi.spyOn(trackers, 'trackerCspSources');
  const csp = buildContentSecurityPolicy({ nonce: 'test-nonce' });
  expect(spy).toHaveBeenCalledTimes(1);
  const img = csp.split('; ').find(value => value.startsWith('img-src '))!.split(' ');
  expect(img).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https://www.google-analytics.com', 'https://www.facebook.com']));
  expect(img).not.toContain('https:');
});
it.each(['https://install.example.org', 'https://preview-144.vercel.app', 'https://www.install.example.org', 'http://localhost:3111'])('overwrites spoofed origin metadata with the serving origin %s', origin => {
  const response = nextWithCsp(new NextRequest(origin + '/organizer', { headers: { 'x-csp-request-origin': 'https://untrusted.example.org' } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe(origin);
});

it('forwards the original serving origin on custom-domain rewrites', async () => {
  const response = await rewriteCustomDomainHost(new NextRequest('https://conference.example.org/cfp', {
    headers: { host: 'conference.example.org', 'x-csp-request-origin': 'https://untrusted.example.org' },
  }));
  expect(response?.headers.get('x-middleware-request-x-csp-request-origin')).toBe('https://conference.example.org');
  expect(response?.headers.get('x-middleware-rewrite')).toBe('https://conference.example.org/events/conference/cfp');
});

it.each(['', ':443', ':8443'])('uses the public reverse-proxy origin with effective port %s', port => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const response = nextWithCsp(new NextRequest('http://localhost:3000/organizer', { headers: {
    host: 'localhost:3000', 'x-forwarded-host': `www.example.org${port}`, 'x-forwarded-proto': 'https',
    'x-csp-request-origin': 'https://spoof.example.org',
  } }));
  const currentOrigin = response.headers.get('x-middleware-request-x-csp-request-origin')!;
  expect(currentOrigin).toBe(`https://www.example.org${port === ':443' ? '' : port}`);
  expect(normalizeAttendeeOrgLogo(currentOrigin + '/brand/logo.png', { installOrigin: 'https://example.org', currentOrigin })).toBe('/brand/logo.png');
});
it.each(['evil.example.org/path', 'user@evil.example.org', 'one.example.org,two.example.org', 'evil.example.org:bad', 'evil.example.org\\path'])('fails closed on malformed public authority %s', host => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const response = nextWithCsp(new NextRequest('http://localhost:3000/organizer', { headers: {
    'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-csp-request-origin': 'https://spoof.example.org',
  } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe('');
});
it('ignores untrusted forwarded metadata and overwrites client origin metadata', () => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  const response = nextWithCsp(new NextRequest('https://install.example.org/organizer', { headers: {
    host: 'install.example.org', 'x-forwarded-host': 'spoof.example.org', 'x-forwarded-proto': 'http',
    'x-csp-request-origin': 'https://spoof.example.org',
  } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe('https://install.example.org');
});

it.each(['https,http', 'ftp', 'HTTPS', ''])('rejects malformed trusted protocols: %s', protocol => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const response = nextWithCsp(new NextRequest('http://localhost:3000/organizer', { headers: { 'x-forwarded-host': 'www.example.org', 'x-forwarded-proto': protocol } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe('');
});
it('shares public host resolution and path mapping with custom-domain rewrites', async () => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  const response = await rewriteCustomDomainHost(new NextRequest('http://localhost:3000/brand/dynamic', { headers: {
    host: 'localhost:3000', 'x-forwarded-host': 'conference.example.org:8443', 'x-forwarded-proto': 'https',
    'x-csp-request-origin': 'https://spoof.example.org',
  } }));
  expect(response?.headers.get('x-middleware-request-x-csp-request-origin')).toBe('https://conference.example.org:8443');
  expect(response?.headers.get('x-middleware-rewrite')).toBe('http://localhost:3000/events/conference/brand/dynamic');
});

it('preserves custom-domain middleware mapping before and after saving a mapped image URL', async () => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'event.example.org');
  const original = 'https://event.example.org/events/other/logo.png';
  const saved = normalizeAttendeeOrgLogo(original, {
    installOrigin: 'https://install.example.org', currentOrigin: 'https://event.example.org',
  });
  const mapped = async (url: string) => (await rewriteCustomDomainHost(new NextRequest(url, {
    headers: { host: 'event.example.org' },
  })))?.headers.get('x-middleware-rewrite');
  expect(saved).toBe(original);
  expect(await mapped(original)).toBe('https://event.example.org/events/conference/events/other/logo.png');
  expect(await mapped(saved!)).toBe(await mapped(original));
});
it.each([':80', ':8080'])('retains direct public HTTP effective port %s', port => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '0');
  const response = nextWithCsp(new NextRequest('http://localhost:3000/organizer', { headers: { host: `www.example.org${port}` } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe(`http://www.example.org${port === ':80' ? '' : port}`);
});

it.each([
  { 'x-forwarded-host': 'event.example.org,event.example.org', 'x-forwarded-proto': 'https' },
  { 'x-forwarded-host': 'event.example.org', 'x-forwarded-proto': 'https,https' },
  { 'x-forwarded-host': 'event.example.org/path', 'x-forwarded-proto': 'https' },
  { 'x-forwarded-host': 'event.example.org' },
  { 'x-forwarded-proto': 'https' },
])('isolates malformed forwarding from unrelated routes: %j', async forwarding => {
  vi.stubEnv('VERCEL', ''); vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://install.example.org');
  for (const host of ['install.example.org', 'event.example.org']) {
    for (const pathname of ['/api/v1/events', '/api/webhooks/stripe', '/api/inngest', '/api/health', '/_next/static/a.js', '/organizer', '/sign-in']) {
      expect(await rewriteCustomDomainHost(new NextRequest(`https://${host}${pathname}`, {
        headers: { host, ...forwarding } as Record<string, string>,
      }))).toBeNull();
    }
    const response = await rewriteCustomDomainHost(new NextRequest(`https://${host}/`, {
      headers: { host, ...forwarding } as Record<string, string>,
    }));
    if (host === 'install.example.org') expect(response).toBeNull();
    else { expect(response?.status).toBe(400); expect(response?.headers.has('x-middleware-rewrite')).toBe(false); }
  }
});
