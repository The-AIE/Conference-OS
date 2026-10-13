/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  validateExternalHref,
  validateInternalHref,
  validateMailtoHref,
  validateNavHref,
} from '@/lib/nav-href-validate';

describe('validateInternalHref — SITE scope', () => {
  it('accepts known static site routes', () => {
    expect(validateInternalHref('SITE', '/about').ok).toBe(true);
    expect(validateInternalHref('SITE', '/news').ok).toBe(true);
    expect(validateInternalHref('SITE', '/').ok).toBe(true);
  });

  it('accepts the homepage in-page anchors', () => {
    expect(validateInternalHref('SITE', '/#events').ok).toBe(true);
    expect(validateInternalHref('SITE', '/#past').ok).toBe(true);
  });

  it('accepts a dynamic-segment route by prefix', () => {
    expect(validateInternalHref('SITE', '/news/some-slug').ok).toBe(true);
  });

  it('rejects a route that does not exist', () => {
    const result = validateInternalHref('SITE', '/nws');
    expect(result.ok).toBe(false);
  });

  it('rejects a dynamic prefix with nothing after it', () => {
    expect(validateInternalHref('SITE', '/news/').ok).toBe(false);
  });

  it('rejects a href that does not start with "/"', () => {
    expect(validateInternalHref('SITE', 'about').ok).toBe(false);
  });

  it('rejects a href containing whitespace', () => {
    expect(validateInternalHref('SITE', '/ab out').ok).toBe(false);
  });

  it('rejects an empty href', () => {
    expect(validateInternalHref('SITE', '   ').ok).toBe(false);
  });

  it('rejects any internal href carrying a query string', () => {
    // #832 PR #990 round 2 finding: several real routes accept an OPTIONAL
    // ?token=/?order= query param carrying the same bearer capability as
    // their path-token siblings (sponsor-claim, register/group,
    // confirmation, preferences, …) — stripping the query before matching
    // (the prior behavior) let one of those capability links through.
    expect(validateInternalHref('SITE', '/about?ref=footer').ok).toBe(false);
    expect(validateInternalHref('SITE', '/preferences?token=abc').ok).toBe(false);
  });

  it('accepts an in-page anchor on an ordinary static page, not just the homepage', () => {
    // #832 PR #990 round 1 finding: only "/#events"/"/#past" were special-
    // cased; any other page's own anchor (e.g. a "Meet the team" jump link)
    // was rejected even though the page itself is a known route.
    expect(validateInternalHref('SITE', '/about#team').ok).toBe(true);
  });

  it('accepts the Clerk profile catch-all at any depth', () => {
    // #832 PR #990 round 1 finding: /profile ([[...user-profile]]) was
    // missing from the allow-list entirely.
    expect(validateInternalHref('SITE', '/profile').ok).toBe(true);
    expect(validateInternalHref('SITE', '/profile/security').ok).toBe(true);
  });

  it('rejects a dynamic route with more segments than the real route has', () => {
    // #832 PR #990 round 1 finding: startsWith('/news/') let arbitrarily
    // deep paths through; the real route is exactly one segment.
    expect(validateInternalHref('SITE', '/news/a/extra').ok).toBe(false);
  });

  it('accepts a site-level link into a specific event, any slug', () => {
    expect(validateInternalHref('SITE', '/events/demo').ok).toBe(true);
    expect(validateInternalHref('SITE', '/events/demo/register').ok).toBe(true);
  });

  it('rejects the site-level report bearer-token route entirely', () => {
    // #832 PR #990 round 1 finding: /reports/[token] has no generic form —
    // it IS the bearer capability, so no shape of it belongs in a public nav.
    expect(validateInternalHref('SITE', '/reports/abc123').ok).toBe(false);
  });
});

describe('validateInternalHref — EVENT scope', () => {
  const slug = 'my-event';

  it('accepts the event home itself', () => {
    expect(validateInternalHref('EVENT', '/events/my-event', slug).ok).toBe(true);
  });

  it('accepts known static event routes', () => {
    expect(validateInternalHref('EVENT', '/events/my-event/register', slug).ok).toBe(true);
    expect(validateInternalHref('EVENT', '/events/my-event/sponsors/prospectus', slug).ok).toBe(true);
  });

  it('accepts a dynamic-segment event route by prefix', () => {
    expect(validateInternalHref('EVENT', '/events/my-event/speakers/abc123', slug).ok).toBe(true);
  });

  it('rejects a route that does not exist under this event', () => {
    expect(validateInternalHref('EVENT', '/events/my-event/regsiter', slug).ok).toBe(false);
  });

  it('rejects a href pointing at a different event slug', () => {
    expect(validateInternalHref('EVENT', '/events/other-event/register', slug).ok).toBe(false);
  });

  it('rejects a href with no event prefix at all', () => {
    expect(validateInternalHref('EVENT', '/register', slug).ok).toBe(false);
  });

  it('fails closed with no event slug supplied', () => {
    expect(validateInternalHref('EVENT', '/events/my-event/register').ok).toBe(false);
  });

  it('accepts a route this test suite previously missed entirely', () => {
    // #832 PR #990 round 1 finding: "me/messages" (the inbox list) had no
    // static entry — only its dynamic child "me/messages/[id]" did.
    expect(validateInternalHref('EVENT', '/events/my-event/me/messages', slug).ok).toBe(true);
  });

  it('rejects a dynamic route with more segments than the real route has', () => {
    expect(
      validateInternalHref('EVENT', '/events/my-event/schedule/id/extra', slug).ok
    ).toBe(false);
  });

  it('accepts the generic (non-tokened) sibling of a bearer-capability route', () => {
    expect(validateInternalHref('EVENT', '/events/my-event/sponsor-claim', slug).ok).toBe(true);
    expect(validateInternalHref('EVENT', '/events/my-event/register/transfer', slug).ok).toBe(true);
    expect(
      validateInternalHref('EVENT', '/events/my-event/register/group/claim', slug).ok
    ).toBe(true);
  });

  it('rejects every bearer-capability route shape, tokened or not', () => {
    // #832 PR #990 round 1 finding: these all authorize whoever holds the
    // URL, not whoever is signed in — a public nav must never offer them,
    // generic-looking value or not.
    expect(validateInternalHref('EVENT', '/events/my-event/invite/tok', slug).ok).toBe(false);
    expect(validateInternalHref('EVENT', '/events/my-event/connect/tok', slug).ok).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/reviewer-invite/tok', slug).ok
    ).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/sponsor-claim/tok', slug).ok
    ).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/register/group/claim/tok', slug).ok
    ).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/register/transfer/tok', slug).ok
    ).toBe(false);
  });

  it('rejects a bearer capability carried in the query string on an otherwise-generic route', () => {
    expect(
      validateInternalHref('EVENT', '/events/my-event/sponsor-claim?token=tok', slug).ok
    ).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/register/group?order=abc', slug).ok
    ).toBe(false);
    expect(
      validateInternalHref('EVENT', '/events/my-event/confirmation?token=tok', slug).ok
    ).toBe(false);
  });
});

describe('validateExternalHref', () => {
  it('accepts a full https URL', () => {
    expect(validateExternalHref('https://example.com/page').ok).toBe(true);
  });

  it('rejects http (non-https)', () => {
    expect(validateExternalHref('http://example.com').ok).toBe(false);
  });

  it('rejects a bare domain with no protocol', () => {
    expect(validateExternalHref('example.com').ok).toBe(false);
  });

  it('rejects an empty value', () => {
    expect(validateExternalHref('  ').ok).toBe(false);
  });

  it('rejects mailto (https only)', () => {
    expect(validateExternalHref('mailto:info@allthingsai.org').ok).toBe(false);
  });
});

describe('validateMailtoHref', () => {
  it('accepts an address and an optional query', () => {
    expect(validateMailtoHref('mailto:info@allthingsai.org').ok).toBe(true);
    expect(validateMailtoHref('mailto:info@allthingsai.org?subject=Hello').ok).toBe(true);
  });

  it('rejects a missing address', () => {
    expect(validateMailtoHref('mailto:').ok).toBe(false);
    expect(validateMailtoHref('mailto:@').ok).toBe(false);
    expect(validateMailtoHref('mailto:info@').ok).toBe(false);
  });
});

describe('validateNavHref', () => {
  it('always accepts the "#" group placeholder regardless of scope', () => {
    expect(validateNavHref('SITE', '#', false).ok).toBe(true);
    expect(validateNavHref('EVENT', '#', false, 'my-event').ok).toBe(true);
  });

  it('routes to the internal validator when external is false', () => {
    expect(validateNavHref('SITE', '/about', false).ok).toBe(true);
    expect(validateNavHref('SITE', '/not-a-route', false).ok).toBe(false);
  });

  it('routes to the external validator when external is true', () => {
    expect(validateNavHref('SITE', 'https://example.com', true).ok).toBe(true);
    expect(validateNavHref('SITE', '/about', true).ok).toBe(false);
  });

  it('accepts same-tab https and mailto, and still rejects http (#2282)', () => {
    expect(validateNavHref('SITE', 'https://allthingsai.org/meetups', false).ok).toBe(true);
    expect(validateNavHref('SITE', 'mailto:info@allthingsai.org', false).ok).toBe(true);
    expect(validateNavHref('SITE', 'mailto:info@allthingsai.org', true).ok).toBe(true);
    expect(validateNavHref('SITE', 'http://allthingsai.org/meetups', false).ok).toBe(false);
    expect(validateNavHref('SITE', 'http://allthingsai.org/meetups', true).ok).toBe(false);
    expect(validateNavHref('SITE', 'javascript:alert(1)', false).ok).toBe(false);
  });

  // #2285 Codex review: these must be refused by the scheme check itself.
  // `//evil.com` starts with "/" so an allow-list miss is not the guard.
  it('rejects data: URLs (#2285)', () => {
    for (const external of [false, true]) {
      const result = validateNavHref('SITE', 'data:text/html,hello', external);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/data:/i);
    }
  });

  it('rejects protocol-relative URLs (#2285)', () => {
    for (const external of [false, true]) {
      const result = validateNavHref('SITE', '//evil.com', external);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/protocol-relative/i);
    }
  });
});
