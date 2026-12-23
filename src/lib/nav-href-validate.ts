/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Validate internal navigation against maintained route shapes from the public App Router tree,
 * with exact dynamic-segment counts so extra path segments cannot pass. Exclude bearer-capability
 * routes and token-bearing query links from public navigation, while allowing their token-free
 * landing pages; keep the allowlist and its tests synchronized with public page routes.
 */

export type HrefValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

/** Static, exact-match site-level routes (no dynamic segment). */
const SITE_STATIC_EXACT = new Set<string>([
  '/',
  '/about',
  '/accessibility',
  '/checkin',
  '/code-of-conduct',
  '/cookies',
  '/dashboard',
  '/events',
  '/news',
  '/preferences',
  '/privacy',
  '/promoter',
  '/refunds',
  '/reviewer',
  '/search',
  '/speaker',
  '/speakers',
  '/sponsor',
  '/status',
  '/terms',
]);

/**
 * Site-level routes with a dynamic segment, matched by an exact-depth
 * regex (not a loose prefix — see the file header for why that matters).
 * `/profile` is Clerk's catch-all (`[[...user-profile]]`): the bare path
 * and any depth beneath it are both real.
 */
const SITE_DYNAMIC_PATTERNS: RegExp[] = [
  /^\/news\/[^/]+$/,
  /^\/checkin\/[^/]+$/,
  /^\/sponsor\/[^/]+$/,
  /^\/profile(?:\/.*)?$/,
];

/** Static segments directly under `/events/{slug}/`, no dynamic part. */
const EVENT_SUBROUTE_STATIC = new Set<string>([
  '', // the event home itself, "/events/{slug}"
  'access',
  'cfp',
  'confirmation',
  'directory',
  'faq',
  'get-involved',
  'me',
  'me/agenda',
  'me/directory',
  'me/messages',
  'offsite',
  'partners',
  'policies',
  'privacy',
  'recap',
  'register',
  'register/group',
  'register/group/claim', // generic "enter your claim code" page; the
  // tokened child register/group/claim/[claimToken] is deliberately NOT
  // in the dynamic list below (bearer capability — see file header).
  'register/transfer', // generic landing page; register/transfer/[token]
  // (the tokened child) is deliberately NOT in the dynamic list below.
  'review',
  'reviewer',
  'save-the-date',
  'schedule',
  'scholarships',
  'scholarships/apply',
  'scholarships/confirm',
  'sessions',
  'speak',
  'speakers',
  'speakers/directory',
  'sponsor-claim', // generic landing page; sponsor-claim/[claimToken] (the
  // tokened child) is deliberately NOT in the dynamic list below.
  'sponsors',
  'sponsors/prospectus',
  'tracks',
  'venue',
  'verify',
  'verify/email',
  'volunteers',
]);

/**
 * Segments under `/events/{slug}/` with a further, non-bearer-capability
 * dynamic part, matched by exact-depth regex.
 */
const EVENT_SUBROUTE_DYNAMIC: RegExp[] = [
  /^schedule\/[^/]+$/,
  /^speakers\/[^/]+$/,
  /^speakers\/[^/]+\/share$/,
  /^sponsors\/[^/]+$/,
  /^tracks\/[^/]+$/,
  /^offsite\/[^/]+$/,
  /^virtual\/[^/]+$/,
  /^me\/messages\/[^/]+$/,
  /^policies\/[^/]+$/,
];

/** True when `rest` (the path after `/events/{slug}/`) is a known shape. */
function isKnownEventSubRoute(rest: string): boolean {
  return (
    EVENT_SUBROUTE_STATIC.has(rest) ||
    EVENT_SUBROUTE_DYNAMIC.some((pattern) => pattern.test(rest))
  );
}

/** Strips a trailing `#hash` — anchors are always a valid extension of whatever page they're attached to; this guardrail checks the PATH shape, not that a specific anchor id exists. */
function stripHash(href: string): string {
  const cut = href.indexOf('#');
  return cut === -1 ? href : href.slice(0, cut);
}

/**
 * Reject protocol-relative links and data, JavaScript, or VBScript schemes before route matching so
 * a future path pattern cannot accidentally admit them. Return a refusal reason or null when
 * validation may continue.
 */
function disallowedNavScheme(href: string): string | null {
  const trimmed = href.trim();
  if (trimmed.startsWith('//')) {
    return 'Protocol-relative links are not allowed.';
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) return 'data: links are not allowed.';
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return 'This link scheme is not allowed.';
  }
  return null;
}

/**
 * Validates an internal href for the given nav scope. `eventSlug` is
 * required (and used) for EVENT scope only — SITE hrefs never carry an
 * event slug since they render on non-event pages, but a SITE-scope href
 * MAY still point at a specific event (e.g. a site-header "This year's
 * event" link), which is why `/events/...` is also recognized here, with
 * any slug accepted rather than one fixed slug.
 */
export function validateInternalHref(
  scope: 'SITE' | 'EVENT',
  hrefInput: string,
  eventSlug?: string
): HrefValidationResult {
  const href = hrefInput.trim();
  const blocked = disallowedNavScheme(href);
  if (blocked) return { ok: false, reason: blocked };
  if (href.length === 0) {
    return { ok: false, reason: 'Enter a link.' };
  }
  if (!href.startsWith('/')) {
    return { ok: false, reason: 'Internal links must start with "/".' };
  }
  if (/\s/.test(href)) {
    return { ok: false, reason: 'Links cannot contain spaces.' };
  }
  if (href.includes('?')) {
    // Reject every query string on internal navigation links because optional query tokens can grant
    // the same bearer access as path tokens, and checking only the pathname could publish a personal
    // capability to every visitor. External links retain their own query parameters, including ordinary
    // attribution tags.
    return {
      ok: false,
      reason: 'Internal links cannot include a query string ("?...").',
    };
  }
  const bare = stripHash(href) || '/';

  if (scope === 'SITE') {
    if (SITE_STATIC_EXACT.has(bare)) return { ok: true };
    if (SITE_DYNAMIC_PATTERNS.some((pattern) => pattern.test(bare))) {
      return { ok: true };
    }
    const eventMatch = /^\/events\/([^/]+)(?:\/(.*))?$/.exec(bare);
    if (eventMatch) {
      const rest = eventMatch[2] ?? '';
      if (isKnownEventSubRoute(rest)) return { ok: true };
    }
    return {
      ok: false,
      reason: `"${href}" doesn't match a known site route.`,
    };
  }

  // EVENT scope.
  const slug = eventSlug?.trim();
  if (!slug) {
    return { ok: false, reason: 'Missing event context for validation.' };
  }
  const prefix = `/events/${slug}`;
  if (bare !== prefix && !bare.startsWith(`${prefix}/`)) {
    return {
      ok: false,
      reason: `Event links must start with "${prefix}/".`,
    };
  }
  const rest = bare === prefix ? '' : bare.slice(prefix.length + 1);
  if (isKnownEventSubRoute(rest)) return { ok: true };
  return {
    ok: false,
    reason: `"${href}" doesn't match a known event route.`,
  };
}

/** Basic shape check for an https href. `http://` is rejected. */
export function validateExternalHref(hrefInput: string): HrefValidationResult {
  const href = hrefInput.trim();
  const blocked = disallowedNavScheme(href);
  if (blocked) return { ok: false, reason: blocked };
  if (href.length === 0) {
    return { ok: false, reason: 'Enter a link.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return { ok: false, reason: 'External links must be a full https:// URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'External links must use https://.' };
  }
  return { ok: true };
}

/**
 * `mailto:` links (the ATA footer contact address). Requires an address.
 * Query strings such as `?subject=` are allowed; the address itself cannot
 * contain whitespace.
 */
export function validateMailtoHref(hrefInput: string): HrefValidationResult {
  const href = hrefInput.trim();
  if (!href.toLowerCase().startsWith('mailto:')) {
    return { ok: false, reason: 'Email links must start with mailto:.' };
  }
  const address = href.slice(href.indexOf(':') + 1).split('?')[0]?.trim() ?? '';
  const at = address.indexOf('@');
  if (
    at <= 0 ||
    at !== address.lastIndexOf('@') ||
    at === address.length - 1 ||
    /\s/.test(address)
  ) {
    return { ok: false, reason: 'Email links need an address.' };
  }
  return { ok: true };
}

/**
 * Validate navigation destinations through one shared entry point before the editor or server
 * actions save them. The external flag means open in a new tab, so HTTPS and mailto links remain
 * valid in either tab mode while HTTP is always rejected.
 */
export function validateNavHref(
  scope: 'SITE' | 'EVENT',
  hrefInput: string,
  external: boolean,
  eventSlug?: string
): HrefValidationResult {
  const href = hrefInput.trim();
  const blocked = disallowedNavScheme(href);
  if (blocked) return { ok: false, reason: blocked };
  // A bare "#" is the editor's placeholder for a group label that is not
  // itself a link (its children carry the real destinations) — always
  // valid, regardless of scope, and never collides with a real route.
  if (href === '#') return { ok: true };
  if (href.toLowerCase().startsWith('mailto:')) {
    return validateMailtoHref(href);
  }
  if (/^https?:\/\//i.test(href)) {
    return validateExternalHref(href);
  }
  return external
    ? validateExternalHref(href)
    : validateInternalHref(scope, href, eventSlug);
}
