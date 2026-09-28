/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Height and keyboard gate for the PLACE section (#2098).
 *
 * Renders the real section from the live All Things AI fact copy and the live
 * town distribution, then lays it out in a browser with the app stylesheet.
 * CI's seeded database does not carry those town rows, so this is a fixture
 * page rather than a hit on `/events/all-things-ai-2027`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

function renderPlaceSection(): string {
  const root = process.cwd().replace(/\\/g, '/');
  const cacheDir = join(root, 'node_modules/.cache');
  mkdirSync(cacheDir, { recursive: true });
  const scriptPath = join(cacheDir, `place-2098-render-${process.pid}.mts`);
  writeFileSync(
    scriptPath,
    `import { renderToStaticMarkup } from 'react-dom/server';
import { renderPlace } from '${root}/src/components/homepage/place.tsx';

const facts = [
  ['1st', 'Research Triangle Park is the largest research park in the United States — hundreds of companies and tens of thousands of technologists, twenty minutes from the venue.', 'Research Triangle Park', 'https://www.rtp.org/'],
  ['3', 'Major research universities in one metro — Duke, UNC Chapel Hill and NC State, graduating AI-ready talent by the thousands every year.', 'Duke University', 'https://www.duke.edu/'],
  ['#1', "CNBC's America's Top State for Business — 2022, 2023 and 2025, and never out of the top two since 2021.", "CNBC America's Top States for Business", 'https://www.cnbc.com/americas-top-states-for-business/'],
  ['1,897', 'Distinct employers have sent someone to All Things AI. Not a mailing list — a register of companies that decided this was worth a day.', 'All Things AI', 'https://allthingsai.org/'],
];

const sectors = [
  ['Finance', ['raleigh', 'raleigh', 'rtp', 'cary', 'cary']],
  ['Health & life sciences', ['durham', 'durham', 'durham', 'durham', 'chapel-hill', 'clayton', 'holly-springs', 'holly-springs', 'raleigh', 'rtp']],
  ['Agriculture & industry', ['rtp', 'rtp', 'durham']],
  ['Established regional employers', ['raleigh', 'raleigh', 'raleigh', 'raleigh', 'raleigh', 'morrisville', 'cary', 'cary', 'rtp']],
];

const config = {
  eyebrow: 'Why here',
  title: 'The AI future is being built in North Carolina.',
  intro: 'We did not put this in the Triangle because we live here. We put it here because this is where the work is.',
  facts: facts.map(([value, label, sourceLabel, sourceHref]) => ({ value, label, sourceLabel, sourceHref })),
  sectors: sectors.map(([label, towns]) => ({
    label,
    organizations: towns.map((town, index) => {
      const name = label + ' ' + (index + 1);
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return {
        name,
        town,
        sourceLabel: name,
        sourceHref: 'https://' + slug + '.example.com/',
        description: name + ' works in ' + town + '.',
      };
    }),
  })),
};

const html = renderToStaticMarkup(renderPlace({}, config));
if (!html.includes('data-place-map')) {
  throw new Error('PLACE fixture did not render the map');
}
process.stdout.write(html);
`,
  );
  return execFileSync(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), '--tsconfig', join(root, 'tsconfig.json'), scriptPath], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
    maxBuffer: 8 * 1024 * 1024,
  });
}

async function paintSection(page: Page, origin: string, sectionHtml: string): Promise<void> {
  let htmlClass = '';
  let links: string[] = [];
  // Read the app's stylesheets from a throwaway tab: the app page keeps running
  // its own scripts (and logging its own console errors), which must not reach
  // the tab the section is painted and measured in.
  const donor = await page.context().newPage();
  try {
    const response = await donor.goto(origin, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (response?.ok()) {
      htmlClass = await donor.evaluate(() => document.documentElement.className);
      links = await donor.evaluate(() =>
        [...document.querySelectorAll('link[rel="stylesheet"]')]
          .map((element) => element.getAttribute('href'))
          .filter((href): href is string => Boolean(href)),
      );
    }
  } catch {
    links = [];
  } finally {
    await donor.close();
  }

  let head = links.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
  if (!head) {
    // Webpack builds emit .next/static/css; Turbopack emits CSS under .next/static/chunks.
    const directory = join(process.cwd(), '.next/static');
    let css = '';
    try {
      css = (readdirSync(directory, { recursive: true }) as string[])
        .filter((name) => name.endsWith('.css'))
        .sort()
        .map((name) => readFileSync(join(directory, name), 'utf8'))
        .join('\n');
    } catch {
      css = '';
    }
    if (!css) {
      throw new Error(
        `No stylesheet: ${origin} did not load and ${directory} is missing. Start the app or run npm run build before this spec.`,
      );
    }
    head = `<style>${css}</style>`;
  }

  const safeClass = htmlClass.replace(/"/g, '&quot;');
  // Serve the fixture from the app's own origin (a route nothing else uses), so
  // same-origin assets such as the app's fonts load without CORS errors, and no
  // app script runs in the measured page.
  const fixtureUrl = `${origin}/__place-town-lights-fixture`;
  const fixtureHtml = `<!doctype html><html class="${safeClass}"><head><meta charset="utf-8">${head}</head><body><div class="ata-theme">${sectionHtml}</div></body></html>`;
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml }),
  );
  await page.goto(fixtureUrl, { waitUntil: 'load' });
}

function columnCount(template: string): number {
  return template.split(' ').filter((track) => track.length > 0 && track !== 'none').length;
}

// The app registers /sw.js (scope /) from the donor page. A service worker in
// this context would intercept the fixture navigation before page.route() can
// fulfil it, so the measured page could load the real app instead.
test.use({ serviceWorkers: 'block' });

test('PLACE section stays within 1100px and the town list is the control', async ({ page, baseURL }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'The spec sets 1024 and 375 itself; running it on every project only repeats the same gate.',
  );

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (text.includes('favicon')) return;
    errors.push(text);
  });

  const sectionHtml = renderPlaceSection();
  const origin = baseURL ?? 'http://localhost:3000';

  await page.setViewportSize({ width: 1024, height: 800 });
  await paintSection(page, origin, sectionHtml);

  const section = page.locator('section[aria-labelledby]');
  await expect(section).toBeVisible();
  const height = await section.evaluate((element) => element.getBoundingClientRect().height);
  expect(height, `PLACE section height at 1024px was ${height}px`).toBeLessThanOrEqual(1100);

  const openGrid = section.locator('[data-place-town][open] [data-place-org-grid]');
  await expect(openGrid).toBeVisible();
  const wideColumns = columnCount(await openGrid.evaluate((element) => getComputedStyle(element).gridTemplateColumns));
  expect(wideColumns).toBe(2);

  const summaries = section.locator('details[data-place-town] > summary');
  const summaryCount = await summaries.count();
  expect(summaryCount).toBeGreaterThan(1);
  for (let index = 0; index < summaryCount; index += 1) {
    await summaries.nth(index).scrollIntoViewIfNeeded();
    const box = await summaries.nth(index).boundingBox();
    expect(box?.height ?? 0, `summary ${index}`).toBeGreaterThanOrEqual(44);
  }

  await section.locator('[data-place-map] button').last().focus();
  await page.keyboard.press('Tab');
  await expect(summaries.first()).toBeFocused();

  const seen = new Set<number>();
  for (let step = 0; step < 60 && seen.size < summaryCount; step += 1) {
    const index = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('details[data-place-town] > summary')];
      return nodes.findIndex((node) => node === document.activeElement);
    });
    if (index >= 0) seen.add(index);
    if (index === summaryCount - 1) {
      const details = page.locator('details[data-place-town]').nth(index);
      const open = await details.evaluate((element: HTMLDetailsElement) => element.open);
      if (!open) {
        await page.keyboard.press('Enter');
        await expect.poll(async () => details.evaluate((element: HTMLDetailsElement) => element.open)).toBe(true);
      }
    }
    await page.keyboard.press('Tab');
  }
  expect(seen.size).toBe(summaryCount);

  await section.screenshot({ path: testInfo.outputPath('place-1024.png') });

  await page.setViewportSize({ width: 375, height: 800 });
  const narrowColumns = columnCount(
    await openGrid.evaluate((element) => getComputedStyle(element).gridTemplateColumns),
  );
  expect(narrowColumns).toBe(1);
  await section.screenshot({ path: testInfo.outputPath('place-375.png') });

  expect(errors).toEqual([]);
});
