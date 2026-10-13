/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Internal-link validation for the navigation editor (#832 acceptance
 * criterion: "Internal-link validation prevents saving a href that 404s").
 *
 * This is a maintained allow-list of the app's own route shapes, not a live
 * router probe — there is no cheap way to ask Next.js's file-based router
 * "does this path resolve" from a server action without either a real HTTP
 * round-trip per keystroke or duplicating its route-matching logic exactly.
 * The allow-list is built from the actual `src/app/(public)` tree (see the
 * comment above each list) and is deliberately permissive on dynamic
 * segments (e.g. `/news/[slug]`) — it cannot know a specific slug exists,
 * only that the *shape* of the path matches a real route, which is exactly
 * the class of mistake this guardrail exists to catch (a fat-fingered
 * `/nws` or `/evnets/foo/regsiter`, not a slug that was since deleted).
 * Dynamic shapes are matched with an exact-segment-count regex, not a bare
 * `startsWith()` prefix — a prefix let `/news/a/extra-garbage` through as
 * "valid" (#832 PR #990 round 1 finding), since the real route is exactly
 * one segment deep (`/news/[slug]`), not arbitrarily deep.
 *
 * Deliberately excluded: routes whose only real form carries a bearer
 * capability token in the path itself (`/events/[slug]/invite/[claimToken]`,
 * `/connect/[token]`, `/reviewer-invite/[token]`, the tokened forms of
 * `sponsor-claim`, `register/group/claim`, and `register/transfer`, and the
 * site-level `/reports/[token]`). Those pages authorize whoever holds the
 * URL, not whoever is signed in — letting an organizer "link" one from a
 * PUBLIC nav would either be a dead link (no generic form exists) or, worse,
 * an organizer pasting one specific attendee's personal capability URL into
 * a menu every visitor sees (#832 PR #990 round 1 finding). Their *static*
 * sibling forms (e.g. `sponsor-claim` with no token, `register/transfer`
 * with no token) are legitimate generic landing pages and stay allowed.
 *
 * Keep this list in sync with `src/app/(public)/**\/page.tsx` when routes
 * are added or removed; `tests/unit/nav-href-validate.test.ts` pins the
 * current route shapes so a drift shows up as a failing test, not a silent
 * gap.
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
 * Schemes that must never be stored as a nav href (#2285 review).
 * `//evil.com` starts with `/`, so the internal allow-list would only reject
 * it when it fails to match a route — a later route pattern could accept it.
 * `data:` is a valid URL to `new URL` and is not https.
 * Returns the refusal reason, or null when the href may continue.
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
    // #832 PR #990 round 2 finding: several real routes
    // (sponsor-claim, register/group, register/group/claim,
    // register/transfer, confirmation, preferences, …) accept an OPTIONAL
    // query-string token (?token=/?order=) that grants the SAME bearer
    // capability their path-token siblings do — stripping the query before
    // matching (as this validator used to) let an organizer paste one
    // specific attendee's `?token=...` link into a menu every visitor
    // sees. Rather than chase every current and future sensitive param
    // name across every route, internal nav links simply may not carry a
    // query string at all — a nav item is a generic destination by
    // definition, never a personalized deep link. External links are
    // unaffected (validateExternalHref doesn't parse the destination's own
    // query string, and legitimate UTM-style params on an outbound link
    // carry no such risk here).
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
 * Single entry point the editor and server actions both call before saving.
 *
 * `external` means "open in a new tab", not "absolute URL". Same-tab https
 * and mailto links (the All Things AI footer, #2282) are valid with
 * `external: false`. New-tab links use `external: true` and must still be
 * https or mailto. `http://` is rejected either way.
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
