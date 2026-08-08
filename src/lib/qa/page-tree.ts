/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Hierarchical page registry for QA walkthrough mode (#1059).
 *
 * Code-only catalog — new surfaces can be added here without a redesign or
 * schema migration. Paths may include `:param` placeholders; matching is
 * done by `matchPageKey` / `findPageByPathname`.
 */

export type QaPageStatus =
  | 'not_started'
  | 'in_progress'
  | 'reviewed'
  | 'blocked';

export const QA_PAGE_STATUSES: readonly QaPageStatus[] = [
  'not_started',
  'in_progress',
  'reviewed',
  'blocked',
] as const;

export function isQaPageStatus(value: unknown): value is QaPageStatus {
  return (
    typeof value === 'string' &&
    (QA_PAGE_STATUSES as readonly string[]).includes(value)
  );
}

export type QaPageLeaf = {
  key: string;
  label: string;
  /** Route pattern; `:param` segments match any single path segment. */
  path: string;
};

export type QaPageGroup = {
  key: string;
  label: string;
  children: QaPageLeaf[];
};

/** Top-level walkthrough hierarchy (public → events → organizer → admin). */
export const QA_PAGE_TREE: readonly QaPageGroup[] = [
  {
    key: 'public',
    label: 'Public site',
    children: [
      { key: 'public.home', label: 'Homepage', path: '/' },
      { key: 'public.events-index', label: 'Events index', path: '/events' },
    ],
  },
  {
    key: 'events',
    label: 'Events',
    children: [
      { key: 'events.landing', label: 'Event landing', path: '/events/:eventSlug' },
      { key: 'events.schedule', label: 'Schedule', path: '/events/:eventSlug/schedule' },
      {
        key: 'events.session',
        label: 'Session detail',
        path: '/events/:eventSlug/schedule/:sessionId',
      },
      { key: 'events.speakers', label: 'Speakers', path: '/events/:eventSlug/speakers' },
      {
        key: 'events.speaker',
        label: 'Speaker detail',
        path: '/events/:eventSlug/speakers/:speakerId',
      },
      { key: 'events.tracks', label: 'Tracks', path: '/events/:eventSlug/tracks' },
      {
        key: 'events.track',
        label: 'Track detail',
        path: '/events/:eventSlug/tracks/:trackId',
      },
      { key: 'events.cfp', label: 'CFP', path: '/events/:eventSlug/cfp' },
      { key: 'events.register', label: 'Register', path: '/events/:eventSlug/register' },
      { key: 'events.sponsors', label: 'Sponsors', path: '/events/:eventSlug/sponsors' },
      {
        key: 'events.prospectus',
        label: 'Sponsor prospectus',
        path: '/events/:eventSlug/sponsors/prospectus',
      },
      {
        key: 'events.scholarships',
        label: 'Scholarships',
        path: '/events/:eventSlug/scholarships',
      },
      { key: 'events.volunteers', label: 'Volunteers', path: '/events/:eventSlug/volunteers' },
      { key: 'events.recap', label: 'Recap', path: '/events/:eventSlug/recap' },
      { key: 'events.faq', label: 'FAQ', path: '/events/:eventSlug/faq' },
      { key: 'events.venue', label: 'Venue', path: '/events/:eventSlug/venue' },
      {
        key: 'events.convince',
        label: 'Convince your boss',
        path: '/events/:eventSlug/convince-your-boss',
      },
      { key: 'events.me', label: 'Attendee hub', path: '/events/:eventSlug/me' },
      {
        key: 'events.directory',
        label: 'Attendee directory',
        path: '/events/:eventSlug/directory',
      },
    ],
  },
  {
    key: 'organizer',
    label: 'Organizer workspace',
    children: [
      { key: 'organizer.home', label: 'Organizer home', path: '/organizer' },
      {
        key: 'organizer.event',
        label: 'Event dashboard',
        path: '/organizer/events/:slug',
      },
      {
        key: 'organizer.schedule',
        label: 'Schedule builder',
        path: '/organizer/events/:slug/schedule',
      },
      {
        key: 'organizer.cfp',
        label: 'CFP review',
        path: '/organizer/events/:slug/cfp',
      },
      {
        key: 'organizer.tickets',
        label: 'Tickets / registrations',
        path: '/organizer/events/:slug/tickets',
      },
      {
        key: 'organizer.sponsors',
        label: 'Sponsorship',
        path: '/organizer/events/:slug/sponsorship',
      },
      {
        key: 'organizer.settings',
        label: 'Event settings',
        path: '/organizer/events/:slug/settings',
      },
      {
        key: 'organizer.checkin',
        label: 'Check-in',
        path: '/organizer/events/:slug/checkin',
      },
      {
        key: 'organizer.bug-reports',
        label: 'Bug reports triage',
        path: '/organizer/bug-reports',
      },
    ],
  },
  {
    key: 'admin',
    label: 'Admin / site settings',
    children: [
      { key: 'admin.site', label: 'Site administration', path: '/organizer/admin' },
      { key: 'admin.demo-mode', label: 'Demo Mode hub', path: '/organizer/admin/demo-mode' },
      { key: 'admin.test-mode', label: 'Test Mode hub', path: '/organizer/admin/test-mode' },
      { key: 'admin.qa-mode', label: 'QA walkthrough hub', path: '/organizer/admin/qa-mode' },
      { key: 'admin.system', label: 'System / deployment identity', path: '/organizer/admin/system' },
      { key: 'admin.bug-reports', label: 'Bug reports triage', path: '/organizer/bug-reports' },
      { key: 'admin.venues', label: 'Venues', path: '/organizer/venues' },
      { key: 'admin.integrations', label: 'Integrations', path: '/organizer/admin/integrations' },
    ],
  },
] as const;

/** Flat list of every leaf in registry order. */
export function flattenQaPages(
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf[] {
  return tree.flatMap((group) => [...group.children]);
}

/** Total leaf count (for progress "N / M reviewed"). */
export function countQaPages(
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): number {
  return flattenQaPages(tree).length;
}

function patternToRegex(pathPattern: string): RegExp {
  const escaped = pathPattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) return '[^/]+';
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${escaped}/?$`);
}

/**
 * Match a pathname to the most specific leaf (longest pattern wins).
 * Returns null when the path is outside the registry.
 */
export function findPageByPathname(
  pathname: string,
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf | null {
  const normalized =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname || '/';

  let best: QaPageLeaf | null = null;
  let bestLen = -1;

  for (const leaf of flattenQaPages(tree)) {
    if (patternToRegex(leaf.path).test(normalized)) {
      if (leaf.path.length > bestLen) {
        best = leaf;
        bestLen = leaf.path.length;
      }
    }
  }
  return best;
}

export function findPageByKey(
  key: string,
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf | null {
  return flattenQaPages(tree).find((leaf) => leaf.key === key) ?? null;
}
