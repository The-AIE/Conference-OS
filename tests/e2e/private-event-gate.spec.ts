/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test as base } from '@playwright/test'; import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto'; import { createPrismaClient } from '@/lib/prisma-factory';
import bcrypt from 'bcryptjs';
// CI's shared server lacks a signing secret; use the same build with a fresh secret confined to this child.
const test = base.extend({ baseURL: [async ({}, provide) => {
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--port', '0'], { env: { ...process.env, EVENT_ACCESS_SECRET: randomUUID() }, stdio: ['ignore', 'pipe', 'ignore'] });
  try { const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Private-event test server startup timed out')), 10_000); server.once('exit', () => clearTimeout(timeout));
      let output = ''; server.stdout.on('data', (chunk) => {
        output += chunk.toString(); const match = /Local:\s+(http:\/\/localhost:\d+)/.exec(output);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      server.once('error', reject); server.once('exit', () => reject(new Error('Private-event test server exited before startup')));
    });
    // Readiness must not wait for the unrelated homepage's cold database/render work.
    // Retry connection failures and aborted requests within the readiness budget.
    await expect.poll(async () => {
      try { return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5_000) })).status; } catch { return 0; }
    }, { timeout: 30_000 }).toBe(200);
    await provide(url);
  } finally {
    if (server.exitCode === null) {
      const stopped = new Promise<void>((resolve) => server.once('exit', () => resolve()));
      server.kill(); await stopped;
    }
  }
}, { scope: 'test', timeout: 45_000 }] });
const prisma = createPrismaClient(); test.afterAll(async () => { await prisma.$disconnect(); });
test('private content never enters HTML or direct child RSC responses (#528)', async ({ request, page }, testInfo) => {
  const [password, slug, sentinel] = [randomUUID(), `private-probe-${randomUUID()}`, `Unlisted session ${randomUUID()}`];
  const event = await prisma.event.create({ data: {
    name: 'Private probe', description: 'Hidden description', logoUrl: '/hidden-logo.svg', xHandle: 'hidden-social', customHeadScripts: '<meta name="hidden-head" content="private">', gaMeasurementId: 'G-PRIVATEPROBE', slug, visibility: 'PRIVATE', accessPasswordHash: await bcrypt.hash(password, 10),
    status: 'PUBLISHED', scheduleStatus: 'PUBLISHED', startDate: new Date('2026-01-01'), endDate: new Date('2026-01-03'),
    sessions: { create: { title: sentinel, speakerName: 'Probe speaker', isPublished: true,
      startTime: new Date('2026-01-02T10:00:00Z'), endTime: new Date('2026-01-02T11:00:00Z') } },
  }, include: { sessions: { select: { id: true } } } });
  const sponsor = await prisma.sponsor.create({ data: { companyName: 'Hidden sponsor', contactName: 'Fixture', contactEmail: 'fixture@example.invalid' } });
  const tier = await prisma.sponsorTier.create({ data: { eventId: event.id, name: 'Hidden tier', price: 0, benefits: [], logoSize: 'small' } });
  await prisma.eventSponsor.create({ data: { eventId: event.id, sponsorId: sponsor.id, tierId: tier.id } });
  try {
    for (const path of [      `/api/public/quote-card-data?eventSlug=${slug}&quoteId=probe`,
      `/api/public/session-card-data?eventSlug=${slug}&sessionId=probe`,
      `/api/public/brand?slug=${slug}`,
      `/api/og/quote-card?eventSlug=${slug}&quoteId=probe`,
      `/api/og/speaker-card?eventSlug=${slug}&sessionId=probe`,
      `/api/events/${slug}/tickets/validate-discount?code=probe`,
    ]) { const response = await request.get(path, { maxRedirects: 0 }); expect(response.status(), path).toBe(401); expect(await response.text()).not.toContain(sentinel); expect(response.headers()['cache-control']).toBe('private, no-store');
    }
    for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) {
      const response = await request.get(`/events/${slug}/access`, { headers }); expect(response.status()).toBe(200); expect(response.headers()['content-type']).toContain(headers.RSC ? 'text/x-component' : 'text/html');
      const body = await response.text(); for (const copy of ['Private event', 'Enter the access password shared with you to continue.']) expect(body).toContain(copy);
      for (const privateItem of ['Private probe', 'Hidden description', 'hidden-logo', 'hidden-social', 'hidden-head', 'G-PRIVATEPROBE', sentinel, 'Probe speaker', 'Hidden sponsor']) expect(body).not.toContain(privateItem);
    }
    await page.goto(`/events/${slug}/access?next=/events/${slug}/register/group`); expect(await page.locator('body').innerText()).toBe('Private event\n\nEnter the access password shared with you to continue.\n\nAccess password\nContinue');
    if (['desktop-chrome', 'mobile'].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/round8/locked-${testInfo.project.name === 'mobile' ? 'mobile' : 'desktop'}.png`, fullPage: true });
    await expect(page.getByPlaceholder('Enter password')).toBeVisible(); await page.getByLabel('Access password').fill(password);
    await page.getByRole('button', { name: 'Continue', exact: true }).click(); await page.waitForURL((url) => url.pathname === `/events/${slug}/register/group`);
    await expect(page.locator('[data-event-theme]')).toBeVisible();
    await page.evaluate(() => { Object.assign(window, { shellNavigationProbe: true }); });
    await page.getByRole('link', { name: 'Schedule', exact: true }).first().click(); await page.waitForURL((url) => url.pathname === `/events/${slug}/schedule`);
    await expect(page.locator('[data-event-theme]')).toBeVisible(); await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByTestId('cookie-preferences-button')).toBeVisible(); await expect(page.getByRole('region', { name: 'Notifications alt+T' })).toBeAttached();
    expect(await page.evaluate(() => Reflect.get(window, 'shellNavigationProbe'))).toBe(true);
    if (['desktop-chrome', 'mobile'].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/round8/shell-${testInfo.project.name}.png`, fullPage: true });
    const unlocked = await page.evaluate(async (url) => {
      const response = await fetch(url); return { status: response.status, body: await response.text() };
    }, `/api/public/session-card-data?eventSlug=${slug}&sessionId=${event.sessions[0].id}`);
    expect(unlocked.status).toBe(200); expect(JSON.parse(unlocked.body).title).toBe(sentinel);
    const scenarios: Record<string, string>[] = [{}, { RSC: '1', 'next-url': `/events/${slug}/access`, 'x-pathname': `/events/${slug}/access`, 'x-invoke-path': `/events/${slug}/access` }];
    for (const headers of scenarios) {
      let url = `/events/${slug}/schedule`; let response = await request.get(url, { headers, maxRedirects: 0 });
      // Follow only Next's RSC cache-key normalization, never the access redirect under test.
      for (let i = 0; i < 3 && response.headers().location?.includes('_rsc='); i++) {
        url = response.headers().location; response = await request.get(url, { headers, maxRedirects: 0 });
      }
      expect.soft(await response.text()).not.toContain(sentinel);
      expect.soft(response.status()).toBe(307); expect.soft(response.headers().location).toContain(`/events/${slug}/access`);
    }
    for (const data of [{ status: 'DRAFT' as const }, { status: 'PUBLISHED' as const, accessPasswordHash: null }]) {
      await prisma.event.update({ where: { id: event.id }, data });
      for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) for (const client of [request, page.request]) {
        for (const path of [`/events/${slug}/access`, `/events/missing-${slug}/access`]) {
          const response = await client.get(path, { headers }); expect([response.status(), await response.text()]).toEqual([404, '']);
        }
      }
    }
    await prisma.event.update({ where: { id: event.id }, data: { status: 'DRAFT' } });
    const report = await prisma.promoterReport.create({ data: { eventId: event.id, promoterName: 'Fixture', promoterEmail: 'report@example.invalid', reportType: 'REGISTRATION_SUMMARY', reportData: { metric: 'Capability-only report payload' } } });
    expect((await request.get(`/reports/${report.token}`)).status()).toBe(200); await page.goto(`/reports/${report.token}`); await expect(page.getByText('Capability-only report payload')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print report' })).toBeVisible();
    await expect(page.locator('[data-event-theme]')).toHaveCount(0); await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await prisma.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED', visibility: 'PUBLIC', ticketSaleOpen: true, ticketTypes: { create: { name: 'Group pass', price: 0, quantity: 2 } } } });
    await page.goto(`/events/${slug}/register/group`); await expect(page.getByPlaceholder('Purchaser first name')).toBeVisible();
    await expect(page.locator('[data-event-theme]')).toBeVisible(); await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByTestId('cookie-preferences-button')).toBeVisible(); await expect(page.getByRole('region', { name: 'Notifications alt+T' })).toBeAttached();
  } finally { await prisma.event.delete({ where: { id: event.id } }); await prisma.sponsor.delete({ where: { id: sponsor.id } }); }
});
test('public event assets load without an event lookup or unlock (#528)', async ({ request }) => {
  for (const asset of ['logo.svg', 'feature.webp', 'sizzle-poster.jpg']) {
    const response = await request.get(`/events/ai-space-jam/${asset}`, { maxRedirects: 0 });
    expect(response.status()).toBe(200); expect(response.headers()['content-type']).toMatch(/^image\//); expect((await response.body()).length).toBeGreaterThan(0);
  }
});
