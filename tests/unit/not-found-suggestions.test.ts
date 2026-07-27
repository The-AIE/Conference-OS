/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  eventPathCandidates,
  eventSlugFromPath,
  LEGACY_PATH_REDIRECTS,
  pathSimilarity,
  resolveLegacyRedirect,
  ROOT_PATH_CANDIDATES,
  suggestPaths,
} from '@/lib/not-found-suggestions';

describe('not-found path suggestions (#15)', () => {
  it('ranks a near-miss speaker path above unrelated roots', () => {
    const candidates = [
      ...ROOT_PATH_CANDIDATES,
      ...eventPathCandidates('/events/all-things-ai-2026'),
    ];
    const hits = suggestPaths(
      '/events/all-things-ai-2026/speakrs',
      candidates,
      { limit: 5, minScore: 0.2 }
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].href).toBe('/events/all-things-ai-2026/speakers');
    expect(hits[0].label).toMatch(/speaker/i);
  });

  it('scores identical paths as 1 and distant paths lower', () => {
    expect(pathSimilarity('/events/foo/speakers', '/events/foo/speakers')).toBe(
      1
    );
    expect(
      pathSimilarity('/events/foo/speakers', '/events/foo/sponsors')
    ).toBeGreaterThan(pathSimilarity('/events/foo/speakers', '/status'));
  });

  it('extracts event slug and builds section candidates', () => {
    expect(eventSlugFromPath('/events/demo-2027/schedule')).toBe('demo-2027');
    expect(eventSlugFromPath('/search')).toBeNull();
    const sections = eventPathCandidates('/events/demo-2027');
    expect(sections.some((s) => s.path === '/events/demo-2027/register')).toBe(
      true
    );
  });

  it('resolves legacy retired paths to real destinations', () => {
    expect(resolveLegacyRedirect('/events/demo/tickets')).toEqual({
      destination: '/events/demo/register',
      permanent: true,
    });
    expect(resolveLegacyRedirect('/events/demo/agenda')).toEqual({
      destination: '/events/demo/schedule',
      permanent: true,
    });
    // #719: Sessions (and talks) permanently fold into Schedule.
    expect(resolveLegacyRedirect('/events/demo/sessions')).toEqual({
      destination: '/events/demo/schedule',
      permanent: true,
    });
    expect(resolveLegacyRedirect('/events/demo/talks')).toEqual({
      destination: '/events/demo/schedule',
      permanent: true,
    });
    expect(resolveLegacyRedirect('/events/demo/speaker')).toEqual({
      destination: '/events/demo/speakers',
      permanent: true,
    });
    expect(resolveLegacyRedirect('/events/demo/schedule')).toBeNull();
    expect(LEGACY_PATH_REDIRECTS.length).toBeGreaterThanOrEqual(5);
  });
});
