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
import { test, type Page, type TestInfo } from '@playwright/test';
import {
  expectColorContrastClean,
  scanScopedColorContrast,
} from './helpers/volunteer-contrast';

async function expectRegionContrastClean(
  page: Page,
  testInfo: TestInfo,
  path: string,
  selector: string,
  label: string,
) {
  await page.goto(path);
  const scope = page.locator(selector).first();
  await scope.scrollIntoViewIfNeeded();
  const evidence = await scanScopedColorContrast({
    page,
    testInfo,
    scope,
    label: `${label}-${testInfo.project.name}`,
    targets: [],
  });
  expectColorContrastClean(evidence);
}

test('org home header passes axe color-contrast', async ({ page }, testInfo) => {
  await expectRegionContrastClean(page, testInfo, '/', '[data-testid="public-header"]', 'org-home-header');
});

test('org home footer passes axe color-contrast', async ({ page }, testInfo) => {
  await expectRegionContrastClean(page, testInfo, '/', 'footer', 'org-home-footer');
});

test('event home header passes axe color-contrast', async ({ page }, testInfo) => {
  await expectRegionContrastClean(
    page,
    testInfo,
    '/events/example-conf-2026',
    '[data-testid="public-header"]',
    'event-home-header',
  );
});

test('event home footer passes axe color-contrast', async ({ page }, testInfo) => {
  await expectRegionContrastClean(
    page,
    testInfo,
    '/events/example-conf-2026',
    '[data-testid="event-public-footer"]',
    'event-home-footer',
  );
});
