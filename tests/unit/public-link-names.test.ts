/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function source(relativePath: string): string {
  return readFileSync(join(root, relativePath), 'utf8');
}

describe('public page accessible link names (#270)', () => {
  it('names event cards and icon-only links on the home page', () => {
    const home = source('src/app/page.tsx');
    const nav = source('src/components/home-nav.tsx');

    // Event cards carry the event name, so "View" is never the whole name.
    expect(home).toContain('aria-label={`View ${event.name}`}');

    // Social links are icon-only, so each needs its own label. The old
    // partner-logo assertions were dropped with the All Things AI branding:
    // those links no longer exist, and the site name now comes from the
    // Organization record rather than being compiled in.
    expect(home).toContain('aria-label="LinkedIn"');
    expect(home).toContain('aria-label="YouTube"');
    expect(home).toContain('aria-label="X"');

    // The home link in the nav is named from the organization.
    expect(nav).toContain('aria-label={`${siteName} — Home`}');

    // WCAG 2.4.1: the homepage sits outside the (public) layout, so it owns
    // its own skip link. Regression guard — this was nearly lost in a merge.
    expect(home).toContain('Skip to main content');
    expect(home).toContain('id="main-content"');
  });

  it('names event cards on the events index', () => {
    const eventsIndex = source('src/app/(public)/events/page.tsx');

    expect(eventsIndex).toContain('aria-label={actionLabel}');
    expect(eventsIndex).toContain('View ${event.name}');
  });
});

describe('public event CTA labels (#271)', () => {
  it('uses Register as the primary conversion CTA on hero and nav', () => {
    // #318 moved the configurable public-page sections (incl. the hero/primary
    // CTA) into event-landing-sections.tsx; page.tsx now delegates to it.
    // #117 made the CTA label type-aware (e.g. a DINNER event may say
    // "RSVP") with 'Register' as the default fallback, so the label is no
    // longer literal JSX text — assert the fallback default instead.
    const eventSections = source(
      'src/app/(public)/events/[eventSlug]/components/event-landing-sections.tsx'
    );
    const eventPage = source('src/app/(public)/events/[eventSlug]/page.tsx');
    const layout = source('src/app/(public)/layout.tsx');
    // The nav item list moved out of the layout into its own module when the
    // secondary links were grouped under the About menu; the layout still
    // owns the primary Register CTA.
    const nav = source('src/lib/public-event-nav.ts');

    expect(eventSections).toContain("|| 'Register'");
    expect(eventSections).not.toContain('Get Tickets');
    expect(eventPage).not.toContain('Get Tickets');
    expect(layout).toContain('aria-label="Register for this event"');
    expect(nav).toContain("label: 'Tickets'");
  });
});
