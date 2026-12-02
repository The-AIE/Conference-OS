/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test, expectFullShell } from "./helpers/event-shell-fixture";
import { nanoid } from "nanoid";

import { createPrismaClient } from "@/lib/prisma-factory";

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

test("group seats reserve inventory and become attendees only when claimed", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : "";
  test.skip(
    !["localhost", "127.0.0.1"].includes(databaseHost),
    "Group registration test mutates only the ephemeral local CI database",
  );

  const unique = nanoid();
  const event = await prisma.event.create({
    data: {
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      name: `Group registration ${unique}`,
      slug: `group-registration-${unique}`,
      startDate: new Date("2027-04-01T14:00:00.000Z"),
      endDate: new Date("2027-04-01T22:00:00.000Z"),
      ticketSaleOpen: true,
      totalCapacity: 3,
      gaMeasurementId: 'G-SHELLFIXTURE', customHeadScripts: '<script src="https://www.googletagmanager.com/shell-fixture.js"></script>', scheduleStatus: 'PUBLISHED',
      ticketTypes: { create: { name: "Team pass", price: 0, quantity: 3 } },
      registrationQuestions: {
        create: { label: "Team role", type: "TEXT", required: true },
      },
    },
    include: { ticketTypes: true, registrationQuestions: true },
  });

  try {
    await page.route('https://www.googletagmanager.com/**', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
    const purchaserEmail = `ada-${unique}@example.com`;
    await page.goto(`/events/${event.slug}/register/group`);
    const expectTrackers = async () => { await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toBeAttached(); await expect(page.locator('script[src$="/shell-fixture.js"]')).toBeAttached(); };
    const fullShell = async () => {
      await expectFullShell(page);
      expect(await page.evaluate(() => { const element = document.querySelector('main')!; let fiber = Reflect.get(element, Object.keys(element).find(key => key.startsWith('__reactFiber'))!); while (fiber) { if (fiber.stateNode?.componentDidCatch && fiber.memoizedProps?.source === 'root') return true; fiber = fiber.return; } return false; })).toBe(true);
    };
    await fullShell();
    if (["desktop-chrome", "mobile"].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/fix9/group-${testInfo.project.name}.png`, fullPage: true });
    await page.getByTestId('marketing-consent-banner').getByRole('button', { name: 'Accept', exact: true }).click();
    await expectTrackers();
    const observe = () => page.evaluate(() => { Object.assign(window, { shellNavigationProbe: true }); sessionStorage.removeItem('softCapabilityNavigation');
      const check = () => { if (/[?&](token|order)=/.test(location.href)) sessionStorage.setItem('softCapabilityNavigation', 'true'); };
      for (const method of ['pushState', 'replaceState'] as const) { const original = history[method].bind(history); history[method] = (...args) => { if (args[2] && new URL(args[2], location.href).searchParams.has('order')) sessionStorage.setItem('softCapabilityNavigation', 'true'); original(...args); check(); }; }
      new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true }); window.addEventListener('pagehide', check);
    }); await observe();
    await page.getByPlaceholder("Purchaser first name").fill("Ada");
    await page.getByPlaceholder("Purchaser last name").fill("Lovelace");
    await page.getByPlaceholder("Purchaser email").fill(purchaserEmail);
    await page.getByLabel("Seats").fill("3");
    // #20: Terms of Service clickwrap is required; submit stays disabled until checked.
    await page.getByRole("checkbox", { name: /Terms of Service/i }).check();
    await page.getByRole("button", { name: "Create group order" }).click();
    await expect(page).toHaveURL(/register\/group\?order=/);
    const accessToken = new URL(page.url()).searchParams.get("order");
    expect(accessToken).toBeTruthy();
    await expect(page.getByRole('heading', { name: 'Manage group seats' })).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, 'shellNavigationProbe'))).toBeUndefined(); expect(await page.evaluate(() => sessionStorage.getItem('softCapabilityNavigation'))).toBeNull();
    await expect(page.locator('[data-event-theme], script[src*="googletagmanager.com"], script[id^="ga4-"]')).toHaveCount(0);
    await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await page.evaluate(() => { Object.assign(window, { shellNavigationProbe: true }); });
    await page.getByRole('link', { name: 'View Schedule', exact: true }).click(); await page.waitForURL(url => url.pathname.endsWith('/schedule'));
    await fullShell(); expect(await page.evaluate(() => Reflect.get(window, 'shellNavigationProbe'))).toBeUndefined();

    const order = await prisma.groupOrder.findUnique({
      where: { accessToken: accessToken! },
      include: { seats: true },
    });
    expect(order).toMatchObject({ status: "ACTIVE", paymentStatus: "PAID" });
    expect(order!.seats).toHaveLength(3);
    await expect(
      prisma.registration.count({
        where: { eventId: event.id, status: "GROUP_RESERVED" },
      }),
    ).resolves.toBe(3);

    await page.goto(
      `/events/${event.slug}/register/group/claim/${order!.seats[0].claimToken}`,
    );
    await page.getByPlaceholder("First name").fill("Grace");
    await page.getByPlaceholder("Last name").fill("Hopper");
    await page.getByPlaceholder("Email").fill(`grace-${unique}@example.com`);
    await page.getByLabel(/Team role/).fill("Engineering leader");
    await page.getByRole("button", { name: "Claim seat" }).click();
    await expect(page).toHaveURL(/confirmation\?token=/);
    const claimedSeat = await prisma.groupSeat.findUnique({
      where: { id: order!.seats[0].id },
    });
    await expect(
      prisma.registration.findUnique({
        where: { id: claimedSeat!.registrationId! },
        include: { answers: true },
      }),
    ).resolves.toMatchObject({
      status: "CONFIRMED",
      firstName: "Grace",
      answers: [{ questionId: event.registrationQuestions[0].id }],
    });
    for (const target of [page.url(), `/events/${event.slug}/register/group?order=${accessToken}`]) for (const searchless of [false, true]) {
      const prefetched = page.waitForResponse(response => response.request().headers()['next-router-segment-prefetch'] === '/_tree' && new URL(response.url()).pathname === new URL(target, page.url()).pathname); await page.goto(`/events/${event.slug}/register`); await fullShell(); await expectTrackers(); await observe();
      await page.evaluate(path => Reflect.get(window, 'next').router.prefetch(path), searchless ? target.split('?')[0] : target); const response = await prefetched;
      expect(response.request().headers()).toMatchObject({ rsc: '1', 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/_tree' }); expect(response.request().headers()).not.toHaveProperty('next-router-state-tree');
      await page.evaluate(path => { const link = document.createElement('a'); link.textContent = 'Capability destination'; link.href = path; link.style.cssText = 'position:fixed;top:50%;left:40%;z-index:9999;background:white'; link.onclick = event => { event.preventDefault(); Reflect.get(window, 'next').router.push(path); }; document.body.append(link); }, target);
      await page.getByRole('link', { name: 'Capability destination' }).click(); await page.waitForURL(url => url.pathname === new URL(target, page.url()).pathname && url.searchParams.has(target.includes('?token=') ? 'token' : 'order'));
      await expect.soft(page.locator('[data-event-theme], script[src*="googletagmanager.com"]')).toHaveCount(0); expect.soft(await page.evaluate(() => sessionStorage.getItem('softCapabilityNavigation'))).toBeNull(); expect.soft(await page.evaluate(() => Reflect.get(window, 'shellNavigationProbe'))).toBeUndefined(); }
    await prisma.event.update({ where: { id: event.id }, data: { totalCapacity: 4, ticketTypes: { update: { where: { id: event.ticketTypes[0].id }, data: { quantity: 4 } } } } });
    await page.goto(`/events/${event.slug}/register`); await fullShell(); await expectTrackers(); await observe(); const karmaPrefetch = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/register/karma') && response.request().headers()['next-router-segment-prefetch'] === '/_tree');
    await page.evaluate(path => Reflect.get(window, 'next').router.prefetch(path), `/events/${event.slug}/register/karma`); await karmaPrefetch;
    // Local identity seam: keep the real registration write/cookie, exercise the signed-in action verdict without hosted Clerk.
    await page.route(`**/events/${event.slug}/register`, async route => { if (route.request().method() !== 'POST') return route.continue(); const response = await route.fetch(); const body = await response.text(); expect(body).toContain('"offerKarmaStep":false'); await route.fulfill({ response, body: body.replace('"offerKarmaStep":false', '"offerKarmaStep":true') }); });
    await page.getByPlaceholder('John', { exact: true }).fill('Ada'); await page.getByPlaceholder('Doe', { exact: true }).fill('Fixture'); await page.getByPlaceholder('john@example.com', { exact: true }).fill('new-fixture@example.invalid');
    await page.getByLabel(/Team role/).fill('Fixture'); await page.getByRole('checkbox', { name: /Terms of Service/i }).evaluate(el => el.scrollIntoView({ block: 'center' })); await page.getByRole('checkbox', { name: /Terms of Service/i }).check(); await page.getByRole('button', { name: 'Proceed to Checkout' }).click();
    await page.waitForURL(url => url.pathname.endsWith('/confirmation') && url.searchParams.has('registrationId')); await fullShell(); expect(await page.evaluate(() => sessionStorage.getItem('softCapabilityNavigation'))).toBeNull();
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
