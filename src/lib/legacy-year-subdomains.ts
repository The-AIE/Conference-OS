/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Legacy per-year conference sites (2025.allthingsai.org,
 * 2026.allthingsai.org) move into the events.allthingsai.org archive.
 *
 * The old WordPress sites are retired. Once their DNS points at this
 * deployment, every request on those hosts gets a permanent (308) redirect
 * to the matching page of the archived event. Nothing on a legacy host is
 * served locally: the last rule for each host is a catch-all to the event
 * home, so no legacy URL 404s or falls through to tenant/custom-domain
 * handling in middleware. next.config `redirects()` run before middleware
 * (see node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md,
 * "Execution order").
 *
 * Talk pages (`/talk/<slug>/`, the WordPress format) cannot be mapped
 * statically: the public session page is keyed by the database id. They go
 * to `/events/<event>/talk/<slug>`, which looks the session up by its
 * imported `Session.slug` (the WordPress slug; see
 * prisma/seed-data/ata-2025-import.json and sessions-2026.json) and falls
 * back to the schedule.
 */

/** Canonical origin of the All Things AI event archive. */
export const LEGACY_YEAR_ARCHIVE_ORIGIN = 'https://events.allthingsai.org';

export interface LegacyYearSite {
  /** Legacy apex host, lowercase, no port. `www.` is matched too. */
  host: string;
  /** Public slug of the archived event on events.allthingsai.org. */
  eventSlug: string;
}

/**
 * Slugs verified against the public routes: /events/all-things-open-ai-2025
 * renders; /events/all-things-ai-2025 is a 404 (no such event).
 */
export const LEGACY_YEAR_SITES: readonly LegacyYearSite[] = [
  { host: '2025.allthingsai.org', eventSlug: 'all-things-open-ai-2025' },
  { host: '2026.allthingsai.org', eventSlug: 'all-things-ai-2026' },
];

/**
 * Ordered legacy path rules: the first match wins. `target` is appended to
 * `/events/<eventSlug>`; `:talkSlug` is carried through.
 */
export const LEGACY_YEAR_PATH_RULES: readonly { source: string; target: string }[] = [
  { source: '/', target: '' },
  // Individual talk / session pages.
  { source: '/talk/:talkSlug', target: '/talk/:talkSlug' },
  { source: '/talks/:talkSlug', target: '/talk/:talkSlug' },
  { source: '/session/:talkSlug', target: '/talk/:talkSlug' },
  { source: '/sessions/:talkSlug', target: '/talk/:talkSlug' },
  // Program listings. /events/<slug>/sessions itself 308s to /schedule.
  { source: '/schedule/:path*', target: '/schedule' },
  { source: '/agenda/:path*', target: '/schedule' },
  { source: '/sessions', target: '/schedule' },
  { source: '/talks', target: '/schedule' },
  { source: '/talk', target: '/schedule' },
  // WordPress speaker slugs do not map to speaker ids; use the listing.
  { source: '/speakers/:path*', target: '/speakers' },
  { source: '/speaker/:path*', target: '/speakers' },
  { source: '/sponsors/:path*', target: '/sponsors' },
  { source: '/sponsor/:path*', target: '/sponsors' },
  { source: '/venue/:path*', target: '/venue' },
  // Everything else, including /wp-content/*, /about and old blog posts.
  { source: '/:path*', target: '' },
];

export interface HostRedirect {
  source: string;
  destination: string;
  permanent: true;
  has: { type: 'host'; value: string }[];
}

function hostPattern(host: string): string {
  return `(?:www\\.)?${host.replace(/\./g, '\\.')}`;
}

/** next.config `redirects()` entries for every legacy year host. */
export function buildLegacyYearSubdomainRedirects(
  sites: readonly LegacyYearSite[] = LEGACY_YEAR_SITES,
  origin: string = LEGACY_YEAR_ARCHIVE_ORIGIN,
): HostRedirect[] {
  return sites.flatMap((site) =>
    LEGACY_YEAR_PATH_RULES.map((rule) => ({
      source: rule.source,
      destination: `${origin}/events/${site.eventSlug}${rule.target}`,
      permanent: true as const,
      has: [{ type: 'host' as const, value: hostPattern(site.host) }],
    })),
  );
}
