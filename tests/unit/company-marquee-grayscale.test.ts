/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CompanyMarquee, type MarqueeEntry } from '../../src/components/company-marquee';

/**
 * #2280: curated attendee-organization strips render logos in grayscale;
 * every other CompanyMarquee caller (the sponsor wall) stays full color.
 */
const items: MarqueeEntry[] = [
  { name: 'Acme', imageUrl: 'https://example.com/acme.png', kind: 'company' },
];

function logoClasses(markup: string): string[] {
  return [...markup.matchAll(/<img[^>]*class="([^"]*)"/g)].map((m) => m[1]);
}

describe('company marquee tone (#2280)', () => {
  it('defaults to full color', () => {
    const markup = renderToStaticMarkup(createElement(CompanyMarquee, { items }));
    const classes = logoClasses(markup);
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c).not.toMatch(/\bgrayscale\b/);
  });

  it('desaturates company logo tiles when tone is grayscale', () => {
    const markup = renderToStaticMarkup(
      createElement(CompanyMarquee, { items, tone: 'grayscale' })
    );
    const classes = logoClasses(markup);
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) {
      expect(c).toMatch(/\bgrayscale\b/);
      expect(c).toMatch(/\bbg-white\b/);
    }
  });

  it('attendee-organization strips opt in; the sponsor wall does not', () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    expect(read('src/components/homepage/featured-event-hero.tsx')).toMatch(
      /<CompanyMarquee items=\{ctx\.attendeeOrganizations\} tone="grayscale" \/>/
    );
    expect(
      read('src/app/(public)/events/[eventSlug]/components/landing-sections/_shared.tsx')
    ).toMatch(/<CompanyMarquee items=\{items\} variant=\{variant\} tone="grayscale" \/>/);
    expect(read('src/components/homepage-renderers.tsx')).not.toMatch(/tone="grayscale"/);
  });
});
