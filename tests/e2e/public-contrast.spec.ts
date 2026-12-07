/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public chrome color contrast, measured in the browser. The header and
 * footers get their colors from Tailwind classes, theme presets and CSS
 * modules; axe reads the computed result, so a palette or token change is
 * caught here instead of in unit tests that re-derive ratios from
 * node_modules/tailwindcss/theme.css.
 */
import { test } from '@playwright/test';
import {
  expectColorContrastClean,
  scanScopedColorContrast,
} from './helpers/volunteer-contrast';

interface ChromeSurface {
  name: string;
  path: string;
  regions: Array<{ name: string; selector: string }>;
}

const surfaces: ChromeSurface[] = [
  {
    name: 'org-home',
    path: '/',
    regions: [
      { name: 'header', selector: '[data-testid="public-header"]' },
      { name: 'footer', selector: 'footer' },
    ],
  },
  {
    name: 'event-home',
    path: '/events/example-conf-2026',
    regions: [
      { name: 'header', selector: '[data-testid="public-header"]' },
      { name: 'footer', selector: '[data-testid="event-public-footer"]' },
    ],
  },
];

for (const surface of surfaces) {
  for (const region of surface.regions) {
    test(`${surface.name} ${region.name} passes axe color-contrast`, async ({ page }, testInfo) => {
      await page.goto(surface.path);
      const scope = page.locator(region.selector).first();
      await scope.scrollIntoViewIfNeeded();
      const evidence = await scanScopedColorContrast({
        page,
        testInfo,
        scope,
        label: `${surface.name}-${region.name}-${testInfo.project.name}`,
        targets: [],
      });
      expectColorContrastClean(evidence);
    });
  }
}
