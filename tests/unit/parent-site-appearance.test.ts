/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parent appearance is the tenant's parent-site fields, or no parent bar.
 * A missing file or a match of the residue pattern fails this test. Skipping
 * a file would report the tree clean when it could not be read.
 *
 * The sensor reads the implementation files in this lane. Tests that pass a
 * former hostname as a fixture are the input that proves it is not special;
 * they are not part of the product.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parentSiteChrome } from '../../src/lib/parent-site-chrome';
import type { PublicFamilyNav } from '../../src/lib/public-header-nav';

const IMPLEMENTATION = [
  'src/components/parent-site-header.tsx',
  'src/components/parent-site-header.module.css',
  'src/components/parent-site-footer.tsx',
  'src/components/parent-site-chrome-anchor.tsx',
  'src/components/parent-site-brand-bar.tsx',
  'src/components/parent-site-brand-bar.module.css',
  'src/components/parent-site-event-bar.module.css',
  'src/components/parent-site-wordmark-filter.tsx',
  'src/components/company-marquee.tsx',
  'src/lib/parent-site-chrome.ts',
  'src/lib/site-chrome-config.ts',
  'src/lib/site-chrome-load.ts',
  'src/lib/site-chrome-marks.ts',
  'src/lib/site-favicon.ts',
  'src/lib/event-card-presentation.ts',
  'src/app/(public)/layout.tsx',
  'src/app/(public)/public-layout-client.tsx',
  'src/app/(public)/public-standalone-header.tsx',
  'src/app/(public)/public-layout-navigation.tsx',
  'src/app/(public)/public-family-site-bar.tsx',
  'src/app/(public)/public-navigation-styles.ts',
  'src/app/(public)/use-public-mobile-menu.ts',
  'src/app/(public)/events/[eventSlug]/layout.tsx',
  'src/app/(public)/events/[eventSlug]/page.tsx',
  'src/app/(public)/page.tsx',
  'src/components/homepage/place.tsx',
  'src/components/homepage/place-triangle-map.tsx',
  'src/components/homepage-renderers.tsx',
  'src/lib/homepage-render-context.ts',
  'src/app/api/events/[eventSlug]/banner/route.ts',
  'src/app/layout.tsx',
  'src/app/favicon.ico/route.ts',
  'src/app/globals.css',
  'src/app/(admin)/organizer/events/[slug]/settings/page.tsx',
  'src/app/(admin)/organizer/events/[slug]/settings/sections/branding.tsx',
];

const RESIDUE = /allthingsai|allthingsopen|theaie\.net|ATAI_|isAllThingsAi/i;

function family(overrides: Partial<PublicFamilyNav> = {}): PublicFamilyNav {
  return {
    parentSiteUrl: 'https://example.org',
    parentSiteName: 'Example Conf',
    parentLogoUrl: '/brand/example.svg',
    parentNav: [{ href: 'https://example.org/organizer-row', label: 'Organizer row', external: true }],
    routeEvent: null,
    featured: null,
    pastEvents: [],
    ...overrides,
  };
}

describe('parent-site chrome resolves only tenant fields', () => {
  it.each([null, undefined])('returns null when the family payload is %s', (value) => {
    expect(parentSiteChrome(value)).toBeNull();
  });

  it.each(['', '   ', 'not a URL', 'http://example.org', '/about'])(
    'returns null when the parent URL cannot be resolved (%j)',
    (parentSiteUrl) => {
      expect(parentSiteChrome(family({ parentSiteUrl }))).toBeNull();
    },
  );

  it('returns null when the nav rows are not a list', () => {
    expect(parentSiteChrome(family({ parentNav: undefined as unknown as PublicFamilyNav['parentNav'] }))).toBeNull();
  });

  it('keeps an empty nav list: that is a configured bar with no extra rows', () => {
    expect(parentSiteChrome(family({ parentNav: [] }))).toMatchObject({
      parentSiteUrl: 'https://example.org',
      parentNav: [],
    });
  });

  it('returns the four tenant fields for any https parent, including one that used to be special', () => {
    const row = { href: 'https://example.org/organizer-row', label: 'Organizer row', external: true as const };
    for (const parentSiteUrl of ['https://example.org', 'https://allthingsai.org', 'https://acme.example/path']) {
      expect(parentSiteChrome(family({ parentSiteUrl, parentNav: [row] }))).toEqual({
        parentSiteUrl,
        parentSiteName: 'Example Conf',
        parentLogoUrl: '/brand/example.svg',
        parentNav: [row],
      });
    }
  });
});

describe('parent chrome implementation has no tenant-brand residue', () => {
  it('reads every implementation file and fails on a match or a missing file', () => {
    const hits: string[] = [];
    for (const rel of IMPLEMENTATION) {
      const abs = join(process.cwd(), rel);
      if (!existsSync(abs)) {
        hits.push(`${rel}: missing`);
        continue;
      }
      let text: string;
      try {
        text = readFileSync(abs, 'utf8');
      } catch (error) {
        hits.push(`${rel}: unreadable (${error instanceof Error ? error.message : 'unknown'})`);
        continue;
      }
      if (text.trim().length === 0) {
        hits.push(`${rel}: empty`);
        continue;
      }
      for (const [index, line] of text.split('\n').entries()) {
        if (RESIDUE.test(line)) hits.push(`${rel}:${index + 1}: ${line.trim()}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
