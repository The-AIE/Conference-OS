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
  it('names partner logo links and event cards on the home page', () => {
    const home = source('src/app/page.tsx');

    expect(home).toContain('aria-label="All Things Open"');
    expect(home).toContain('aria-label="The AIE Network"');
    expect(home).toContain('aria-label={`View ${event.name}`}');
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
