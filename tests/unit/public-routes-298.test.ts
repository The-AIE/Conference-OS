/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  isProtectedRouteFallback,
  isPublicRouteFallback,
} from "../../src/middleware";

// Middleware uses a protected-route denylist (#385). isPublicRouteFallback
// is the inverse: anything not protected falls through (including unknowns).
// See #298 for the original public content surfaces.
describe("public route surfaces (#298 + #385 invert)", () => {
  const slug = "acme-2027";

  it.each([
    `/events/${slug}/tracks`,
    `/events/${slug}/tracks/track_abc123`,
    `/events/${slug}/recap`,
    // Policies index was previously uncovered (only the detail matched),
    // making the footer "Event Policies" link a dead/gated link.
    `/events/${slug}/policies`,
    `/events/${slug}/policies/code-of-conduct`,
    // Volunteer sign-up is public (issue #29).
    `/events/${slug}/volunteers`,
    // Venue details + floor maps (event landing restructure).
    `/events/${slug}/venue`,
    // Site-wide speaker directory + retired event-scoped redirect target.
    `/speakers`,
    `/events/${slug}/speakers/directory`,
    // Sitewide public search (#12).
    `/search`,
    // Guest checkout must not be bounced to sign-in mid-purchase.
    `/api/checkout`,
    `/api/checkout/group`,
    // Event favicon / health (#389 #385 #746).
    `/events/${slug}/icon-9d2qa4`,
    `/events/${slug}/apple-icon`,
    `/events/${slug}/apple-icon-abc123`,
    `/api/health`,
    // Rate limiter readiness probe — an uptime monitor must reach it without
    // credentials, or a limiter outage goes unnoticed again (#1257).
    `/api/health/rate-limit`,
    // Public status page + readiness probes (#10).
    `/status`,
    `/api/status`,
  ])("treats %s as public", (path) => {
    expect(isPublicRouteFallback(path)).toBe(true);
    expect(isProtectedRouteFallback(path)).toBe(false);
  });

  it.each([
    // Sitewide organizer surfaces stay auth-gated.
    `/organizer/events`,
    `/organizer/venues`,
    `/organizer/docs`,
    `/organizer/admin`,
    // Event-scoped organizer is protected by default; demo session cookie
    // is the only middleware bypass (#387) — still not "public".
    `/organizer/events/${slug}`,
    `/organizer/events/${slug}/analytics`,
    `/organizer/events/${slug}/settings`,
    `/organizer/events/${slug}/reports`,
    `/api/admin/reviews/rev_1`,
    `/dashboard`,
  ])("keeps %s protected", (path) => {
    expect(isPublicRouteFallback(path)).toBe(false);
    expect(isProtectedRouteFallback(path)).toBe(true);
  });
});
