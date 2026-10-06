/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const aboutPage = readFileSync(
  join(process.cwd(), 'src/app/(public)/about/page.tsx'),
  'utf8',
);

describe('public About page (#751)', () => {
  it('uses the public layout landmark and provides an accessible primary heading', () => {
    // #1127: main landmark lives in the client shell (server layout seeds brand).
    const publicLayout = readFileSync(
      join(process.cwd(), 'src/app/(public)/public-layout-client.tsx'),
      'utf8',
    );
    expect(publicLayout).toContain('<main id="main-content"');
    expect(aboutPage).not.toContain('<main');
    expect(aboutPage).not.toContain('id="main-content"');
    expect(aboutPage).toContain('aria-labelledby="about-heading"');
    expect(aboutPage).toContain('<h1');
    expect(aboutPage).toContain('id="about-heading"');
    expect(aboutPage).toContain('Events organized with clarity');
  });

  it('keeps navigation on same-origin public routes', () => {
    // "Browse events" points at `/`, not `/events` — the directory moved to
    // the root in #657 and /events is a 308 back to it, so linking the old
    // path would send visitors through a redirect on every click.
    expect(aboutPage).toContain('href="/"');
    expect(aboutPage).not.toContain('href="/events"');
    expect(aboutPage).toContain('href="/news"');
    expect(aboutPage).not.toContain('target="_blank"');
  });

  it('describes the organization rather than the product', () => {
    // The page used to ship hardcoded ConferenceOS marketing copy on what is
    // the organizer's own site. Identity now comes from the Organization
    // singleton, so it is editable at /organizer/organization.
    expect(aboutPage).toContain('prisma.organization.findFirst');
    expect(aboutPage).toContain('select: {');
    expect(aboutPage).toContain('contactEmail: true');
    expect(aboutPage).toContain('org?.tagline');
    expect(aboutPage).toContain('org.blurb');
    // ...and a fresh install with no Organization row still renders.
    expect(aboutPage).toContain('Events organized with clarity');
  });
});
