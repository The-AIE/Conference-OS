/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test, expectFullShell } from './helpers/event-shell-fixture'; import { randomUUID } from 'node:crypto'; import { createPrismaClient } from '@/lib/prisma-factory'; import bcrypt from 'bcryptjs'; const prisma = createPrismaClient(); test.afterAll(async () => { await prisma.$disconnect(); });
test('private content never enters HTML or direct child RSC responses (#528)', async ({ request: req, page }, testInfo) => {
  const [password, slug, sentinel] = [randomUUID(), `private-probe-${randomUUID()}`, `Unlisted session ${randomUUID()}`]; const event = await prisma.event.create({ data: {
    name: 'Private probe', description: 'Hidden description', logoUrl: '/hidden-logo.svg', xHandle: 'hidden-social', customHeadScripts: '<meta name="hidden-head" content="private">', gaMeasurementId: 'G-PRIVATEPROBE', slug, visibility: 'PRIVATE', accessPasswordHash: await bcrypt.hash(password, 10),
    status: 'PUBLISHED', scheduleStatus: 'PUBLISHED', startDate: new Date('2026-01-01'), endDate: new Date('2026-01-03'),
    sessions: { create: { title: sentinel, speakerName: 'Probe speaker', isPublished: true,
      startTime: new Date('2026-01-02T10:00:00Z'), endTime: new Date('2026-01-02T11:00:00Z') } },
  }, include: { sessions: { select: { id: true } } } }); const sponsor = await prisma.sponsor.create({ data: { companyName: 'Hidden sponsor', contactName: 'Fixture', contactEmail: 'fixture@example.invalid' } });
  const tier = await prisma.sponsorTier.create({ data: { eventId: event.id, name: 'Hidden tier', price: 0, benefits: [], logoSize: 'small' } }); await prisma.eventSponsor.create({ data: { eventId: event.id, sponsorId: sponsor.id, tierId: tier.id } }); try {
    for (const path of [      `/api/public/quote-card-data?eventSlug=${slug}&quoteId=probe`,
      `/api/public/session-card-data?eventSlug=${slug}&sessionId=probe`,
      `/api/public/brand?slug=${slug}`,
      `/api/og/quote-card?eventSlug=${slug}&quoteId=probe`,
      `/api/og/speaker-card?eventSlug=${slug}&sessionId=probe`,
      `/api/events/${slug}/tickets/validate-discount?code=probe`,
    ]) { const res = await req.get(path, { maxRedirects: 0 }); expect(res.status(), path).toBe(401); expect(await res.text()).not.toContain(sentinel); expect(res.headers()['cache-control']).toBe('private, no-store'); }
    for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) {
      const res = await req.get(`/events/${slug}/access`, { headers }); expect(res.status()).toBe(200); expect(res.headers()['content-type']).toContain(headers.RSC ? 'text/x-component' : 'text/html');
      const body = await res.text(); for (const copy of ['Private event', 'Enter the access password shared with you to continue.']) expect(body).toContain(copy);
      for (const privateItem of ['Private probe', 'Hidden description', 'hidden-logo', 'hidden-social', 'hidden-head', 'G-PRIVATEPROBE', sentinel, 'Probe speaker', 'Hidden sponsor']) expect(body).not.toContain(privateItem); }
    await page.goto(`/events/${slug}/access?next=/events/${slug}/register/group`); await expect(page.getByPlaceholder('Enter password')).toBeVisible(); expect(await page.locator('body').innerText()).toBe('Private event\n\nEnter the access password shared with you to continue.\n\nAccess password\nContinue');
    if (['desktop-chrome', 'mobile'].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/fix9/locked-${testInfo.project.name === 'mobile' ? 'mobile' : 'desktop'}.png`, fullPage: true }); await page.getByLabel('Access password').fill(password);
    await page.getByRole('button', { name: 'Continue', exact: true }).click(); await page.waitForURL((url) => url.pathname === `/events/${slug}/register/group`); await expect(page.locator('[data-event-theme]')).toBeVisible();
    await page.evaluate(() => { Object.assign(window, { shellNavigationProbe: true }); }); await page.getByRole('link', { name: 'Schedule', exact: true }).first().click(); await page.waitForURL((url) => url.pathname === `/events/${slug}/schedule`);
    await expectFullShell(page);
    expect(await page.evaluate(() => Reflect.get(window, 'shellNavigationProbe'))).toBe(true); if (['desktop-chrome', 'mobile'].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/fix9/shell-${testInfo.project.name}.png`, fullPage: true });
    const unlocked = await page.evaluate(async (url) => {
      const res = await fetch(url); return { status: res.status, body: await res.text() }; }, `/api/public/session-card-data?eventSlug=${slug}&sessionId=${event.sessions[0].id}`); expect(unlocked.status).toBe(200); expect(JSON.parse(unlocked.body).title).toBe(sentinel);
    const scenarios: Record<string, string>[] = [{}, { RSC: '1', 'next-url': `/events/${slug}/access`, 'x-pathname': `/events/${slug}/access`, 'x-invoke-path': `/events/${slug}/access` }]; for (const headers of scenarios) {
      let url = `/events/${slug}/schedule`; let res = await req.get(url, { headers, maxRedirects: 0 });
      // Follow only Next's RSC cache-key normalization, never the access redirect under test.
      for (let i = 0; i < 3 && res.headers().location?.includes('_rsc='); i++) {
        url = res.headers().location; res = await req.get(url, { headers, maxRedirects: 0 }); }
      expect.soft(await res.text()).not.toContain(sentinel); expect.soft(res.status()).toBe(307); expect.soft(res.headers().location).toContain(`/events/${slug}/access`); }
    for (const data of [{ status: 'DRAFT' as const }, { status: 'PUBLISHED' as const, accessPasswordHash: null }]) {
      await prisma.event.update({ where: { id: event.id }, data }); for (const headers of [{}, { RSC: '1' }] as Record<string, string>[]) for (const client of [req, page.request]) {
        for (const path of [`/events/${slug}/access`, `/events/missing-${slug}/access`]) {
          const res = await client.get(path, { headers }); expect([res.status(), await res.text()]).toEqual([404, '']); }
      }
    }
    await prisma.event.update({ where: { id: event.id }, data: { status: 'DRAFT' } });
    const report = await prisma.promoterReport.create({ data: { eventId: event.id, promoterName: 'Fixture', promoterEmail: 'report@example.invalid', reportType: 'REGISTRATION_SUMMARY', reportData: { metric: 'Capability-only report payload' } } });
    expect((await req.get(`/reports/${report.token}`)).status()).toBe(200); await page.goto(`/reports/${report.token}`); await expect(page.getByText('Capability-only report payload')).toBeVisible(); await expect(page.getByRole('button', { name: 'Print report' })).toBeVisible();
    await expect(page.locator('[data-event-theme]')).toHaveCount(0); await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await prisma.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED', visibility: 'PUBLIC', ticketSaleOpen: true, ticketTypes: { create: { name: 'Group pass', price: 0, quantity: 2 } } } });
    await page.goto(`/events/${slug}/register/group`); await expect(page.getByPlaceholder('Purchaser first name')).toBeVisible(); await expectFullShell(page); } finally { await prisma.event.delete({ where: { id: event.id } }); await prisma.sponsor.delete({ where: { id: sponsor.id } }); }
}); test('public event assets load without an event lookup or unlock (#528)', async ({ request: req }) => {
  for (const asset of ['logo.svg', 'feature.webp', 'sizzle-poster.jpg']) {
    const res = await req.get(`/events/ai-space-jam/${asset}`, { maxRedirects: 0 }); expect(res.status()).toBe(200); expect(res.headers()['content-type']).toMatch(/^image\//); expect((await res.body()).length).toBeGreaterThan(0); }
});
