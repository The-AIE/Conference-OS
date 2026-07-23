/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { isPublicRouteFallback } from "../../src/middleware";

// The fallback matcher compiles the SAME PUBLIC_ROUTE_PATTERNS that Clerk's
// route matcher uses, so asserting on it verifies "what is public" for both
// code paths. See #298.
describe("public route allowlist (#298)", () => {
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
    // Demo Mode: event-scoped organizer pages are middleware-public;
    // requireAdminOrDemoEvent enforces admin or demoMode===true per page.
    `/organizer/events/${slug}`,
    `/organizer/events/${slug}/analytics`,
    `/organizer/events/${slug}/settings`,
    `/organizer/events/${slug}/reports`,
  ])("treats %s as public", (path) => {
    expect(isPublicRouteFallback(path)).toBe(true);
  });

  it.each([
    // Sitewide organizer surfaces stay auth-gated (not event-scoped).
    `/organizer/events`,
    `/organizer/venues`,
    `/organizer/docs`,
    `/organizer/admin`,
    `/api/admin/reviews/rev_1`,
    `/dashboard`,
  ])("keeps %s protected", (path) => {
    expect(isPublicRouteFallback(path)).toBe(false);
  });
});
