/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test, type Page } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { nanoid } from 'nanoid';
import { createPrismaClient } from '@/lib/prisma-factory';
import { Textarea } from '@/components/ui/textarea';
import { isLocalDatabaseUrl } from './helpers/authz-fixtures';
import { expectColorContrastClean, scanScopedColorContrast } from './helpers/volunteer-contrast';

const prisma = createPrismaClient();
test.afterAll(async () => prisma.$disconnect());

async function expectRegistrationReachable(page: Page, consent: 'granted' | 'undecided') {
  expect(isLocalDatabaseUrl(process.env.DATABASE_URL), 'Requires a disposable localhost database').toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  const event = await prisma.event.create({
    data: {
      name: `Registration ${'W'.repeat(40)}`,
      slug: `registration-width-${nanoid()}`,
      status: 'PUBLISHED', visibility: 'PUBLIC',
      startDate: new Date('2027-05-01T13:00:00Z'),
      endDate: new Date('2027-05-01T21:00:00Z'),
      ticketSaleOpen: true, totalCapacity: 10,
      ticketTypes: { create: { name: 'Community pass', price: 0, quantity: 10 } },
    },
  });
  try {
    await page.goto(`/events/${event.slug}/register`);
    const banner = page.getByTestId('marketing-consent-banner');
    await expect(banner).toBeVisible();
    if (consent === 'granted') await banner.getByRole('button', { name: 'Accept', exact: true }).click();
    await page.getByPlaceholder('John', { exact: true }).fill('Ada');
    await page.getByPlaceholder('Doe', { exact: true }).fill('Example');
    await page.getByPlaceholder('john@example.com', { exact: true }).fill('registration-width@example.invalid');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('checkbox', { name: /Terms of Service/i }).check();
    await page.getByRole('button', { name: 'Proceed to Checkout' }).click();
    await expect(page).toHaveURL(/confirmation\?token=/);
    await expect(prisma.registration.count({ where: { eventId: event.id, status: 'CONFIRMED' } })).resolves.toBe(1);
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
}

test('long event names keep anonymous registration controls reachable with granted consent', async ({ page }) => {
  await expectRegistrationReachable(page, 'granted');
});

test('long event names keep anonymous registration controls reachable with undecided consent', async ({ page }) => {
  await expectRegistrationReachable(page, 'undecided');
});

test('volunteer textarea text has measurable contrast and remains vertically scrollable', async ({ page }, testInfo) => {
  // Exercise the shared control with the built stylesheet, without a Clerk session.
  // Load the real stylesheet without letting React hydrate over the static probe.
  await page.route(url => url.pathname.startsWith('/_next/') && url.pathname.endsWith('.js'), route => route.abort());
  await page.goto('/terms');
  const markup = renderToStaticMarkup(createElement('main', { id: 'textarea-probe', style: { padding: 40 } },
    createElement(Textarea, { 'aria-label': 'Introduction', rows: 4, className: 'mt-1 min-h-11', defaultValue: 'Tell us how you would like to help at this event.' })));
  await page.evaluate(html => {
    document.documentElement.classList.add('dark');
    document.body.innerHTML = html;
  }, markup);
  const control = page.getByRole('textbox', { name: 'Introduction' });
  const evidence = await scanScopedColorContrast({ page, testInfo, scope: page.locator('#textarea-probe'), label: 'volunteer-textarea', targets: [{ name: 'introduction', locator: control }] });
  expectColorContrastClean(evidence);
  await control.fill('A line of volunteer interest.\n'.repeat(30));
  expect(await control.evaluate(element => {
    element.style.height = '80px';
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0 && element.scrollHeight > element.clientHeight;
  })).toBe(true);
});
