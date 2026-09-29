/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Above-the-fold gate for the inline save-the-date hero (#2104).
 *
 * The featured event page's hero is rendered to static markup and served from
 * the app origin. A 4rem bar stands in for the public header (h-16), because
 * the hero's min-height is calc(100vh - 4rem) and the fold is the viewport
 * under that bar. Listeners stay on the measured page; the stylesheet donor
 * is a different tab.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

function renderHero(): string {
  const root = process.cwd().replace(/\\/g, '/');
  const cacheDir = join(root, 'node_modules/.cache');
  mkdirSync(cacheDir, { recursive: true });
  const scriptPath = join(cacheDir, `hero-2104-render-${process.pid}.mts`);
  writeFileSync(
    scriptPath,
    `import { renderToStaticMarkup } from 'react-dom/server';
import { renderFeaturedEventHero } from '${root}/src/components/homepage/featured-event-hero.tsx';

const slug = 'all-things-ai-2027';
const ctx = {
  org: {
    heroHeadline: null,
    heroSubhead: 'All Things AI brings operators, builders, and researchers together for three days of talks, workshops, and hallway conversations about shipping AI at work.',
    sizzlePosterUrl: null,
    contactEmail: null,
    markSvgUrl: null,
    logoUrl: null,
    blurb: null,
    location: null,
    linkedinUrl: null,
    youtubeUrl: null,
    xUrl: null,
    newsletterUrl: null,
  },
  featured: {
    eventType: 'CONFERENCE',
    name: 'All Things AI 2027',
    description: 'All Things AI brings operators, builders, and researchers together for three days of talks, workshops, and hallway conversations about shipping AI at work.',
    startDate: new Date('2027-04-18T16:00:00.000Z'),
    endDate: new Date('2027-04-21T16:00:00.000Z'),
    timezone: 'America/New_York',
    slug,
    scheduleStatus: 'PUBLISHED',
    status: 'PUBLISHED',
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    venue: {
      name: 'Raleigh Convention Center',
      city: 'Raleigh',
      address: '500 S Salisbury St',
      state: 'NC',
      zip: '27601',
    },
  },
  featuredCaps: { registerCtaLabel: 'Get tickets', showScheduleCta: false, scheduleCtaLabel: 'View schedule' },
  campaignPhase: null,
  featuredEventCta: { href: '/events/' + slug + '/save-the-date', external: false, label: 'Get the announcements' },
  onFeaturedEventPage: true,
  siteName: 'All Things AI',
  tagline: null,
  posts: [],
  pastSpeakers: [],
  marqueeItems: [],
  reelUrl: null,
  heroBgImageUrl: null,
  heroBgVideoUrl: null,
  heroBgPosterUrl: null,
  hasHeroBackgroundMedia: false,
  sectionData: {},
  plannedSectionTypes: new Set(),
  eventsColumnLinks: [],
  legalLinks: [],
};

const html = renderToStaticMarkup(renderFeaturedEventHero(ctx, {}));
if (!html.includes('data-hero-save-the-date') || !html.includes('Apple / iCal')) {
  throw new Error('hero fixture did not render the inline save-the-date block');
}
process.stdout.write(html);
`,
  );
  return execFileSync(
    process.execPath,
    [join(root, 'node_modules/tsx/dist/cli.mjs'), '--tsconfig', join(root, 'tsconfig.json'), scriptPath],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
      maxBuffer: 8 * 1024 * 1024,
    },
  );
}

async function paintHero(page: Page, origin: string, sectionHtml: string): Promise<void> {
  let htmlClass = '';
  let links: string[] = [];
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
  const fixtureUrl = `${origin}/__hero-save-the-date-fixture`;
  const fixtureHtml = `<!doctype html><html class="${safeClass}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body class="ata-theme" style="margin:0"><div style="height:4rem;background:#0B1426" data-fixture-header></div>${sectionHtml}</body></html>`;
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml }),
  );
  await page.goto(fixtureUrl, { waitUntil: 'load' });
}

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };

async function measure(page: Page) {
  return page.evaluate(() => {
    const boxOf = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      };
    };
    const email = document.querySelector('#hero-save-the-date-email');
    const submit = document.querySelector('[data-hero-save-the-date] button[type="submit"]');
    const chip = document.querySelector('[data-hero-save-the-date] [role="group"] a');
    const heading = document.querySelector('[data-page-hero] h1');
    const row = document.querySelector('[data-hero-save-the-date] form');
    const headingBox = boxOf(heading);
    const rowBox = boxOf(row);
    const emailBox = boxOf(email);
    const submitBox = boxOf(submit);
    const mid = (box: { x: number; width: number } | null) =>
      box ? box.x + box.width / 2 : null;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      heading: headingBox,
      row: rowBox,
      email: emailBox,
      submit: submitBox,
      chip: boxOf(chip),
      headingMidX: mid(headingBox),
      rowMidX: mid(rowBox),
      midDelta: headingBox && rowBox ? mid(rowBox)! - mid(headingBox)! : null,
      overlap: emailBox && submitBox ? emailBox.right - submitBox.x : null,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
}

function inside(box: Box | null, viewport: { width: number; height: number }): boolean {
  if (!box || box.width <= 0 || box.height <= 0) return false;
  return box.x >= -0.5 && box.y >= -0.5 && box.right <= viewport.width + 0.5 && box.bottom <= viewport.height + 0.5;
}

test.use({ serviceWorkers: 'block' });

test('inline save-the-date sits inside the first viewport at 1280 and 375', async ({ page, baseURL }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'The spec sets 1280x800 and 375x812 itself; other projects only repeat it.',
  );

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (text.includes('favicon')) return;
    errors.push(text);
  });

  const sectionHtml = renderHero();
  const origin = baseURL ?? 'http://localhost:3000';
  const measurements: Record<string, unknown> = {};

  for (const viewport of [
    { width: 1280, height: 800, shot: 'hero-std-1280-r2.png' },
    { width: 375, height: 812, shot: 'hero-std-375-r2.png' },
  ] as const) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await paintHero(page, origin, sectionHtml);
    const measured = await measure(page);
    measurements[`${viewport.width}x${viewport.height}`] = measured;
    console.log(`HERO-2104 ${viewport.width}x${viewport.height} ${JSON.stringify(measured)}`);

    expect(measured.email, 'email input').not.toBeNull();
    expect(measured.submit, 'submit').not.toBeNull();
    expect(measured.chip, 'first calendar chip').not.toBeNull();
    expect(measured.heading, 'hero heading').not.toBeNull();
    expect(measured.row, 'save-the-date row').not.toBeNull();
    expect(inside(measured.email, measured.viewport), JSON.stringify(measured.email)).toBe(true);
    expect(inside(measured.submit, measured.viewport), JSON.stringify(measured.submit)).toBe(true);
    expect(inside(measured.chip, measured.viewport), JSON.stringify(measured.chip)).toBe(true);
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth + 1);

    if (viewport.width === 1280) {
      expect(Math.abs(measured.rowMidX! - measured.headingMidX!)).toBeLessThanOrEqual(4);
      expect(measured.email!.right).toBeLessThanOrEqual(measured.submit!.x);
    }
    if (viewport.width === 375) {
      expect(Math.abs(measured.email!.width - measured.row!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(measured.submit!.width - measured.row!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(measured.email!.x - measured.row!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(measured.submit!.x - measured.row!.x)).toBeLessThanOrEqual(1);
      expect(measured.submit!.y).toBeGreaterThanOrEqual(measured.email!.bottom - 0.5);
    }

    await page.screenshot({ path: testInfo.outputPath(viewport.shot) });
  }

  writeFileSync(testInfo.outputPath('hero-std-measurements.json'), JSON.stringify(measurements, null, 2));

  // Before hydration (this fixture never hydrates): the form is POST and the
  // submit is disabled, so pressing Enter cannot put the email in the URL.
  const form = page.locator('form:has(input[type="email"])').first();
  expect(await form.getAttribute('method')).toBe('post');
  await expect(page.locator('form:has(input[type="email"]) button[type="submit"]').first()).toBeDisabled();
  const before = page.url();
  await page.locator('input[type="email"]').first().fill('someone@example.com');
  await page.locator('input[type="email"]').first().press('Enter');
  await page.waitForTimeout(300);
  expect(page.url()).toBe(before);
  expect(page.url()).not.toContain('someone');
  expect(errors, errors.join('\n')).toEqual([]);
});
