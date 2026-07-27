/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure fuzzy path suggestions for smart 404 pages (#15).
 * No DB / network — candidates come from the caller (known routes, live events).
 */

export type PathSuggestion = {
  href: string;
  label: string;
  score: number;
};

/** Known public site sections under the root. */
export const ROOT_PATH_CANDIDATES: ReadonlyArray<{ path: string; label: string }> = [
  { path: '/', label: 'Home' },
  { path: '/events', label: 'Events' },
  { path: '/search', label: 'Search' },
  { path: '/speakers', label: 'Speakers' },
  { path: '/status', label: 'System status' },
  { path: '/profile', label: 'Profile' },
  { path: '/preferences', label: 'Preferences' },
];

/** Human sitemap of an event's public sections (routes that exist on disk). */
export const EVENT_SECTION_CANDIDATES: ReadonlyArray<{
  sub: string;
  label: string;
}> = [
  { sub: '', label: 'Event home' },
  { sub: '/schedule', label: 'Schedule' },
  { sub: '/tracks', label: 'Tracks' },
  { sub: '/speakers', label: 'Speakers' },
  { sub: '/sponsors', label: 'Sponsors' },
  { sub: '/partners', label: 'Partners' },
  { sub: '/register', label: 'Tickets & register' },
  { sub: '/cfp', label: 'Call for proposals' },
  { sub: '/scholarships', label: 'Scholarships' },
  { sub: '/venue', label: 'Venue' },
  { sub: '/volunteers', label: 'Volunteer' },
  { sub: '/recap', label: 'Recap' },
  { sub: '/directory', label: 'Directory' },
  { sub: '/virtual', label: 'Virtual' },
  { sub: '/policies', label: 'Policies' },
  { sub: '/privacy', label: 'Privacy' },
];

/** Legacy / retired path fragments → preferred destination (relative when possible). */
export const LEGACY_PATH_REDIRECTS: ReadonlyArray<{
  /** Pathname pattern; `:eventSlug` is a single segment. */
  source: string;
  destination: string;
  permanent: boolean;
}> = [
  {
    source: '/events/:eventSlug/tickets',
    destination: '/events/:eventSlug/register',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/ticket',
    destination: '/events/:eventSlug/register',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/agenda',
    destination: '/events/:eventSlug/schedule',
    permanent: true,
  },
  // #719: Sessions (and talks) fold into Schedule.
  {
    source: '/events/:eventSlug/sessions',
    destination: '/events/:eventSlug/schedule',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/talks',
    destination: '/events/:eventSlug/schedule',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/speaker',
    destination: '/events/:eventSlug/speakers',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/sponsor',
    destination: '/events/:eventSlug/sponsors',
    permanent: true,
  },
  {
    source: '/events/:eventSlug/volunteer',
    destination: '/events/:eventSlug/volunteers',
    permanent: true,
  },
];

function normalizePath(path: string): string {
  if (!path) return '/';
  let p = path.split(/[?#]/, 1)[0] || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  // Collapse // and trailing slash (except root)
  p = p.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

function pathSegments(path: string): string[] {
  return normalizePath(path).split('/').filter(Boolean);
}

/**
 * Cheap string similarity in [0, 1]. Combines exact-prefix, shared segments,
 * and a bounded Levenshtein ratio on the last path segment.
 */
export function pathSimilarity(a: string, b: string): number {
  const na = normalizePath(a);
  const nb = normalizePath(b);
  if (na === nb) return 1;

  const sa = pathSegments(na);
  const sb = pathSegments(nb);
  if (sa.length === 0 && sb.length === 0) return 1;

  let shared = 0;
  const setB = new Set(sb.map((s) => s.toLowerCase()));
  for (const seg of sa) {
    if (setB.has(seg.toLowerCase())) shared += 1;
  }
  const segmentScore =
    shared / Math.max(sa.length, sb.length, 1);

  const lastA = (sa[sa.length - 1] ?? '').toLowerCase();
  const lastB = (sb[sb.length - 1] ?? '').toLowerCase();
  const lastScore =
    lastA && lastB ? levenshteinRatio(lastA, lastB) : 0;

  let prefixScore = 0;
  const minLen = Math.min(na.length, nb.length);
  if (minLen > 1) {
    let i = 0;
    while (i < minLen && na[i] === nb[i]) i += 1;
    prefixScore = i / Math.max(na.length, nb.length);
  }

  return Math.min(1, segmentScore * 0.45 + lastScore * 0.4 + prefixScore * 0.15);
}

function levenshteinRatio(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  // Cap cost for long tokens
  if (maxLen > 64) {
    return a.includes(b) || b.includes(a) ? 0.6 : 0;
  }
  const dist = levenshtein(a, b);
  return 1 - dist / maxLen;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const row = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) row[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return row[n];
}

/**
 * Rank candidate paths against a requested (missing) path.
 * Returns top-N with score >= minScore, sorted best-first.
 */
export function suggestPaths(
  requestedPath: string,
  candidates: ReadonlyArray<{ path: string; label: string }>,
  options: { limit?: number; minScore?: number } = {}
): PathSuggestion[] {
  const limit = options.limit ?? 5;
  const minScore = options.minScore ?? 0.28;
  const requested = normalizePath(requestedPath);

  const scored: PathSuggestion[] = [];
  for (const c of candidates) {
    const href = normalizePath(c.path);
    if (href === requested) continue;
    const score = pathSimilarity(requested, href);
    if (score >= minScore) {
      scored.push({ href, label: c.label, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.href.localeCompare(b.href));
  return scored.slice(0, limit);
}

/**
 * Build event-scoped candidates from a base `/events/<slug>` path.
 */
export function eventPathCandidates(
  eventBase: string
): Array<{ path: string; label: string }> {
  const base = normalizePath(eventBase);
  return EVENT_SECTION_CANDIDATES.map(({ sub, label }) => ({
    path: sub ? `${base}${sub}` : base,
    label,
  }));
}

/**
 * Extract event slug from `/events/<slug>/...` paths.
 */
export function eventSlugFromPath(pathname: string): string | null {
  const match = normalizePath(pathname).match(/^\/events\/([^/]+)/);
  return match ? match[1] : null;
}

/**
 * Resolve a legacy redirect destination for a pathname, if any.
 * Pure; next.config.ts should mirror LEGACY_PATH_REDIRECTS for edge redirects.
 */
export function resolveLegacyRedirect(
  pathname: string
): { destination: string; permanent: boolean } | null {
  const path = normalizePath(pathname);
  for (const rule of LEGACY_PATH_REDIRECTS) {
    const parts = rule.source.split('/');
    const pathParts = path.split('/');
    if (parts.length !== pathParts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const expected = parts[i];
      const actual = pathParts[i];
      if (expected.startsWith(':')) {
        if (!actual) {
          ok = false;
          break;
        }
        params[expected.slice(1)] = actual;
      } else if (expected !== actual) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    let dest = rule.destination;
    for (const [key, value] of Object.entries(params)) {
      dest = dest.replace(`:${key}`, value);
    }
    return { destination: dest, permanent: rule.permanent };
  }
  return null;
}
