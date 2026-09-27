/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
// Next's own matchers, so the table is exercised with the same semantics
// the router applies to next.config `redirects()` (source path-to-regexp,
// `has` host regex anchored ^…$, destination compilation).
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import {
  matchHas,
  prepareDestination,
} from 'next/dist/shared/lib/router/utils/prepare-destination';
import {
  buildLegacyYearSubdomainRedirects,
  LEGACY_YEAR_SITES,
} from '../../src/lib/legacy-year-subdomains';
import ata2025 from '../../prisma/seed-data/ata-2025-import.json';
import sessions2026 from '../../prisma/seed-data/sessions-2026.json';

const redirects = buildLegacyYearSubdomainRedirects();

/** First matching redirect for host+path, as Next would pick it. */
function redirectFor(host: string, pathWithQuery: string) {
  const url = new URL(pathWithQuery, 'https://placeholder.invalid');
  const query = Object.fromEntries(url.searchParams);
  const req = { headers: { host } } as unknown as Parameters<typeof matchHas>[0];
  for (const route of redirects) {
    const params = getPathMatch(route.source, { removeUnnamedParams: true, strict: true })(
      url.pathname,
    );
    if (!params) continue;
    const hasParams = matchHas(req, query, route.has);
    if (!hasParams) continue;
    const { newUrl, parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: route.destination,
      params: { ...params, ...hasParams },
      query,
    });
    // The router serialises parsedDestination.query (incoming query merged
    // with the destination's) onto the Location header.
    const search = new URLSearchParams(
      parsedDestination.query as Record<string, string>,
    ).toString();
    return {
      permanent: route.permanent,
      location: `${parsedDestination.protocol}//${parsedDestination.hostname}${newUrl}${search ? `?${search}` : ''}`,
    };
  }
  return null;
}

const ORIGIN = 'https://events.allthingsai.org';

describe('legacy year subdomain redirects', () => {
  it.each([
    // 2026
    ['2026.allthingsai.org', '/', '/events/all-things-ai-2026'],
    ['2026.allthingsai.org', '/schedule', '/events/all-things-ai-2026/schedule'],
    ['2026.allthingsai.org', '/agenda', '/events/all-things-ai-2026/schedule'],
    ['2026.allthingsai.org', '/agenda/day-2', '/events/all-things-ai-2026/schedule'],
    ['2026.allthingsai.org', '/sessions', '/events/all-things-ai-2026/schedule'],
    ['2026.allthingsai.org', '/speakers', '/events/all-things-ai-2026/speakers'],
    ['2026.allthingsai.org', '/speakers/bj-hargrave', '/events/all-things-ai-2026/speakers'],
    ['2026.allthingsai.org', '/sponsors', '/events/all-things-ai-2026/sponsors'],
    ['2026.allthingsai.org', '/venue', '/events/all-things-ai-2026/venue'],
    [
      '2026.allthingsai.org',
      '/sessions/building-agents-with-granite',
      '/events/all-things-ai-2026/talk/building-agents-with-granite',
    ],
    ['2026.allthingsai.org', '/hands-on-workshops-at-all-things-ai-2026', '/events/all-things-ai-2026'],
    ['2026.allthingsai.org', '/code-of-conduct', '/events/all-things-ai-2026'],
    ['www.2026.allthingsai.org', '/speakers', '/events/all-things-ai-2026/speakers'],
    // 2025 — the real public slug is all-things-open-ai-2025
    ['2025.allthingsai.org', '/', '/events/all-things-open-ai-2025'],
    ['2025.allthingsai.org', '/schedule', '/events/all-things-open-ai-2025/schedule'],
    [
      '2025.allthingsai.org',
      '/talk/building-rag-implementations',
      '/events/all-things-open-ai-2025/talk/building-rag-implementations',
    ],
    ['2025.allthingsai.org', '/speakers/john-willis', '/events/all-things-open-ai-2025/speakers'],
    ['2025.allthingsai.org', '/sponsors', '/events/all-things-open-ai-2025/sponsors'],
    ['2025.allthingsai.org', '/venue', '/events/all-things-open-ai-2025/venue'],
    ['2025.allthingsai.org', '/about', '/events/all-things-open-ai-2025'],
    [
      '2025.allthingsai.org',
      '/wp-content/uploads/2025/01/markhinkle.jpg',
      '/events/all-things-open-ai-2025',
    ],
    ['2025.allthingsai.org:443', '/schedule', '/events/all-things-open-ai-2025/schedule'],
    ['WWW.2025.AllThingsAI.org', '/', '/events/all-things-open-ai-2025'],
  ])('%s%s -> %s', (host, path, expected) => {
    expect(redirectFor(host, path)).toEqual({ permanent: true, location: `${ORIGIN}${expected}` });
  });

  it('every legacy talk slug in the repo data lands on the talk resolver', () => {
    const cases: [string, string, string[]][] = [
      ['2025.allthingsai.org', 'all-things-open-ai-2025', ata2025.sessions.map((s) => s.slug)],
      ['2026.allthingsai.org', 'all-things-ai-2026', sessions2026.map((s) => s.slug)],
    ];
    for (const [host, eventSlug, slugs] of cases) {
      expect(slugs.length).toBeGreaterThan(0);
      for (const slug of slugs) {
        expect(redirectFor(host, `/talk/${slug}`)?.location).toBe(
          `${ORIGIN}/events/${eventSlug}/talk/${slug}`,
        );
      }
    }
  });

  it('keeps the legacy query string', () => {
    expect(redirectFor('2025.allthingsai.org', '/schedule?utm_source=x')?.location).toBe(
      `${ORIGIN}/events/all-things-open-ai-2025/schedule?utm_source=x`,
    );
  });

  it('never matches other hosts', () => {
    for (const host of [
      'events.allthingsai.org',
      'allthingsai.org',
      'www.allthingsai.org',
      '2027.allthingsai.org',
      '2025.allthingsai.org.evil.example',
      'x2025.allthingsai.org',
      'localhost:3000',
    ]) {
      expect(redirectFor(host, '/')).toBeNull();
      expect(redirectFor(host, '/talk/building-rag-implementations')).toBeNull();
    }
  });

  it('ends every host with a catch-all so no legacy URL is served locally', () => {
    for (const site of LEGACY_YEAR_SITES) {
      const forHost = redirects.filter((r) => r.has[0].value.includes(site.host.split('.')[0]));
      expect(forHost.at(-1)).toMatchObject({
        source: '/:path*',
        destination: `${ORIGIN}/events/${site.eventSlug}`,
        permanent: true,
      });
    }
  });

  it('is wired into next.config redirects ahead of the path-only rules', async () => {
    const config = (await import('../../next.config')).default;
    const list = await config.redirects!();
    expect(list.slice(0, redirects.length)).toEqual(redirects);
    // Cold import of next.config pulls in the Sentry/BotID wrappers.
  }, 60_000);
});
