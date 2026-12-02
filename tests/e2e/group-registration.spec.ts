/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from "./helpers/event-shell-fixture";
import { nanoid } from "nanoid";

import { createPrismaClient } from "@/lib/prisma-factory";

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

test("group seats reserve inventory and become attendees only when claimed", async ({
  page,
}, testInfo) => {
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
    const fullShell = async () => {
      await expect(page.locator('[data-event-theme]')).toBeVisible(); await expect(page.getByRole('contentinfo')).toBeVisible();
      await expect(page.getByTestId('cookie-preferences-button')).toBeVisible(); await expect(page.getByRole('region', { name: 'Notifications alt+T' })).toBeAttached();
      expect(await page.evaluate(() => { const element = document.querySelector('main')!; let fiber = Reflect.get(element, Object.keys(element).find(key => key.startsWith('__reactFiber'))!); while (fiber) { if (fiber.stateNode?.componentDidCatch && fiber.memoizedProps?.source === 'root') return true; fiber = fiber.return; } return false; })).toBe(true);
    };
    await fullShell();
    if (["desktop-chrome", "mobile"].includes(testInfo.project.name)) await page.screenshot({ path: `.audit/fix9/group-${testInfo.project.name}.png`, fullPage: true });
    await page.getByTestId('marketing-consent-banner').getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toBeAttached(); await expect(page.locator('script[src$="/shell-fixture.js"]')).toBeAttached();
    await page.evaluate(() => { Object.assign(window, { shellNavigationProbe: true }); for (const method of ['pushState', 'replaceState'] as const) { const original = history[method].bind(history); history[method] = (...args) => { if (args[2] && new URL(args[2], location.href).searchParams.has('order')) sessionStorage.setItem('softCapabilityNavigation', 'true'); original(...args); }; } });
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
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});
