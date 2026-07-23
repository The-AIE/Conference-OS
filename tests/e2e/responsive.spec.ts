/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

interface ResponsiveJourney {
  name: string;
  path: string;
  heading: RegExp;
  navigation: 'home' | 'event';
}

const journeys: ResponsiveJourney[] = [
  { name: 'org-home', path: '/', heading: /All Things AI/i, navigation: 'home' },
  {
    name: 'event-home',
    path: '/events/all-things-ai-2026',
    heading: /All Things AI 2026/i,
    navigation: 'event',
  },
  {
    name: 'event-schedule',
    path: '/events/all-things-ai-2026/schedule',
    heading: /Schedule/i,
    navigation: 'event',
  },
];

async function expectNoHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));

  expect(
    metrics.documentWidth,
    `page width ${metrics.documentWidth}px exceeds viewport ${metrics.viewportWidth}px`,
  ).toBeLessThanOrEqual(metrics.viewportWidth + 1);
}

async function expectMinimumTouchTargets(locator: Locator, minimum = 44) {
  const targets = locator.locator('a:visible, button:visible');
  const undersized: Array<{ label: string; width: number; height: number }> = [];

  for (let index = 0; index < (await targets.count()); index += 1) {
    const target = targets.nth(index);
    const box = await target.boundingBox();
    if (!box || (box.width >= minimum && box.height >= minimum)) continue;

    undersized.push({
      label: (await target.getAttribute('aria-label')) || (await target.innerText()).trim(),
      width: Math.round(box.width),
      height: Math.round(box.height),
    });
  }

  expect(undersized, `touch targets smaller than ${minimum}px`).toEqual([]);
}

async function verifyNavigation(page: Page, testInfo: TestInfo, navigation: ResponsiveJourney['navigation']) {
  const isMobile = testInfo.project.name === 'mobile';
  // Both org home and event chrome use Open/Close (not "Toggle") — #414 a11y labels.
  const buttonName = /Open navigation menu/i;
  const desktopNavName = navigation === 'home' ? 'Primary' : 'Event navigation';
  const mobileNavName = navigation === 'home' ? 'Primary mobile' : 'Event navigation mobile';
  const menuButton = page.getByRole('button', { name: buttonName });

  if (!isMobile) {
    await expect(menuButton).toBeHidden();
    await expect(page.getByRole('navigation', { name: desktopNavName })).toBeVisible();
    return;
  }

  const buttonBox = await menuButton.boundingBox();
  expect(buttonBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  await menuButton.click();
  const mobileNav = page.getByRole('navigation', { name: mobileNavName });
  await expect(mobileNav).toBeVisible();
  // Home wraps search + nav in #home-mobile-navigation; event uses the nav itself.
  // Touch-target gate applies to navigable links/buttons only (skip form chrome).
  const mobileMenu =
    navigation === 'home'
      ? page.locator('#home-mobile-navigation').getByRole('navigation', { name: mobileNavName })
      : mobileNav;
  await expectMinimumTouchTargets(mobileMenu);
}

for (const journey of journeys) {
  test(`${journey.name} passes the responsive rendering gate`, async ({ page }, testInfo) => {
    if (testInfo.project.name === 'mobile') {
      await page.setViewportSize({ width: 360, height: 800 });
    }

    await page.goto(journey.path);
    await expect(page.getByRole('heading', { name: journey.heading }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await verifyNavigation(page, testInfo, journey.navigation);

    const screenshot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`${journey.name}-${testInfo.project.name}`, {
      body: screenshot,
      contentType: 'image/png',
    });
  });
}
