/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToString } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { expect } from 'vitest';
import { chromium } from '@playwright/test';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { RENDERERS, type HomeRenderContext } from '../../src/components/homepage-renderers';
import { renderFeaturedEventHero } from '../../src/components/homepage/featured-event-hero';
import { AttendeeOrganizationsMarquee } from '../../src/app/(public)/events/[eventSlug]/components/landing-sections/_shared';
export function showcaseCallers() {
  const items = Array.from({ length: 16 }, (_, i) => ({ name: `Company ${i}`, imageUrl: `/org-marks/company-${i}.svg`, kind: 'company' as const }));
  const ctx = { marqueeItems: items, attendeeOrganizations: items, onFeaturedEventPage: true, featuredCaps: { showScheduleCta: false },
    featured: { name: 'Workshop', slug: 'workshop', startDate: new Date('2027-04-18'), endDate: new Date('2027-04-19') },
  } as HomeRenderContext;
  return [RENDERERS.SPONSOR_MARQUEE(ctx, {}), renderFeaturedEventHero(ctx, {}), AttendeeOrganizationsMarquee({ items, eventName: 'Workshop' })]
    .map((caller, i) => <div key={i} data-caller={['homepage-renderers', 'featured-event-hero', 'landing-sections/_shared'][i]}>{caller}</div>);
}

export async function verifyCallerGeometry() {
  const css = (await postcss([tailwind()]).process(await readFile('src/app/globals.css', 'utf8'), { from: 'src/app/globals.css' })).css;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1920]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      await page.setContent(`<style>${css}</style>${renderToString(<main>{showcaseCallers()}</main>)}`);
      for (const caller of await page.locator('[data-caller]').all()) {
        const geometry = await caller.evaluate((el) => {
          const before = el.getBoundingClientRect().height, controls = el.querySelector<HTMLElement>('[data-marquee-controls]')!;
          controls.style.display = 'none'; const without = el.getBoundingClientRect().height;
          return { caller: el.getAttribute('data-caller'), before, without };
        });
        expect(geometry).toEqual({ ...geometry, before: geometry.without });
      }
      await page.close();
    }
  } finally { await browser.close(); }
}
