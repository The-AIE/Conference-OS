/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from "@playwright/test";
import { nanoid } from "nanoid";

import { runMarketingAttributionReportWithClient } from "@/lib/marketing-attribution-report";
import { createPrismaClient } from "@/lib/prisma-factory";

const prisma = createPrismaClient();

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
});

test.afterAll(async () => prisma.$disconnect());

test("UTM first/last touch survives registration and reports paid revenue", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome");
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : "";
  test.skip(
    !["localhost", "127.0.0.1"].includes(databaseHost),
    "Attribution E2E mutates only the ephemeral local CI database",
  );

  const unique = nanoid();
  const registrationEmail = `ada-${unique}@example.com`.toLowerCase();
  const event = await prisma.event.create({
    data: {
      name: `Attribution ${unique}`,
      slug: `attribution-${unique}`,
      startDate: new Date("2027-05-01T13:00:00.000Z"),
      endDate: new Date("2027-05-01T21:00:00.000Z"),
      status: "PUBLISHED",
      // This fixture must remain reachable by its exact slug while staying
      // out of homepage/event-directory discovery. Otherwise the parallel
      // internal-link crawler can observe it before this test removes it.
      visibility: "PRIVATE",
      ticketSaleOpen: true,
      totalCapacity: 20,
      ticketTypes: {
        create: [
          { name: "Community pass", price: 0, quantity: 10 },
          { name: "Paid pass", price: 12_000, quantity: 10 },
        ],
      },
    },
    include: { ticketTypes: true },
  });

  try {
    const firstTrack = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/track") &&
        response.request().method() === "POST",
    );
    await page.goto(
      `/events/${event.slug}?utm_source=newsletter&utm_medium=email&utm_campaign=launch`,
    );
    await page.getByTestId("marketing-consent-banner").getByRole("button", { name: "Accept", exact: true }).click();
    const firstTrackResponse = await firstTrack;
    expect(firstTrackResponse.status()).toBe(204);
    // The tracking API now owns UTM writes, including acceptance on the landing page.
    const firstTrackHeaders = await firstTrackResponse.allHeaders();
    expect(firstTrackHeaders["set-cookie"]).toContain("cos_utm_first=");
    expect(firstTrackHeaders["set-cookie"]).toContain("cos_utm_last=");
    const firstCookies = await page.context().cookies();
    expect(firstCookies).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "__Host-cos_consent", value: "granted" }),
      expect.objectContaining({ name: "cos_vid" }),
      expect.objectContaining({ name: "cos_utm_first" }),
      expect.objectContaining({ name: "cos_utm_last" }),
    ]));

    const lastTrack = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/track") &&
        response.request().method() === "POST",
    );
    await page.goto(
      `/events/${event.slug}/register?utm_source=linkedin&utm_medium=social&utm_campaign=retarget`,
    );
    expect((await lastTrack).status()).toBe(204);
    await page.getByPlaceholder("John", { exact: true }).fill("Ada");
    await page.getByPlaceholder("Doe", { exact: true }).fill("Lovelace");
    await page
      .getByPlaceholder("john@example.com", { exact: true })
      .fill(registrationEmail);
    // #20: Terms of Service clickwrap is required; checkout rejects until checked.
    await page.getByRole("checkbox", { name: /Terms of Service/i }).check();
    await page.getByRole("button", { name: "Proceed to Checkout" }).click();
    await expect(page).toHaveURL(/confirmation\?token=/);

    const confirmationToken = new URL(page.url()).searchParams.get("token");
    expect(confirmationToken).toBeTruthy();
    // Registration id rides inside the signed capability token now (#906):
    // payload is the base64url JSON segment before the signature dot.
    const registrationId = (
      JSON.parse(
        Buffer.from(confirmationToken!.split(".")[0], "base64url").toString("utf8"),
      ) as { rid: string }
    ).rid;
    expect(registrationId).toBeTruthy();
    const registration = await prisma.registration.findUniqueOrThrow({
      where: { id: registrationId! },
    });
    expect(registration).toMatchObject({
      eventId: event.id,
      email: registrationEmail,
      status: "CONFIRMED",
      firstTouchUtmSource: "newsletter",
      firstTouchUtmMedium: "email",
      firstTouchUtmCampaign: "launch",
      lastTouchUtmSource: "linkedin",
      lastTouchUtmMedium: "social",
      lastTouchUtmCampaign: "retarget",
    });

    const trackedViews = await prisma.pageView.findMany({
      where: { eventId: event.id },
      orderBy: { createdAt: "asc" },
    });
    expect(trackedViews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          visitorId: registration.attributionVisitorId,
          utmSource: "newsletter",
          utmMedium: "email",
          utmCampaign: "launch",
        }),
        expect.objectContaining({
          visitorId: registration.attributionVisitorId,
          utmSource: "linkedin",
          utmMedium: "social",
          utmCampaign: "retarget",
        }),
      ]),
    );

    await prisma.registration.update({
      where: { id: registration.id },
      data: { createdAt: new Date("2026-06-15T12:00:00.000Z") },
    });
    const discount = await prisma.discountCode.create({
      data: {
        eventId: event.id,
        code: `ATTR-${unique}`,
        discountPercent: 25,
      },
    });
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: event.ticketTypes[1].id,
        clerkUserId: `paid-${unique}`,
        firstName: "Grace",
        lastName: "Hopper",
        email: `grace-${unique}@example.com`,
        status: "CONFIRMED",
        stripePaymentId: `pi_${unique}`,
        paidAmountCents: 9_000,
        discountCodeId: discount.id,
        firstTouchUtmSource: "stripe-discount",
        firstTouchUtmMedium: "checkout",
        firstTouchUtmCampaign: "snapshot",
        lastTouchUtmSource: "google",
        lastTouchUtmMedium: "cpc",
        lastTouchUtmCampaign: "builders",
        createdAt: new Date("2026-07-15T12:00:00.000Z"),
      },
    });

    const invoiceOrder = await prisma.ticketOrder.create({
      data: {
        requestKey: `attribution-invoice-${unique}`,
        eventId: event.id,
        purchaserFirstName: "Katherine",
        purchaserLastName: "Johnson",
        purchaserEmail: `katherine-${unique}@example.com`,
        billingCompany: "Orbital Labs",
        billingContactName: "Katherine Johnson",
        billingEmail: `katherine-${unique}@example.com`,
        billingAddress: "1 Flight Way",
        amountCents: 15_000,
        paymentStatus: "PAID",
        paidAt: new Date("2026-07-12T12:00:00.000Z"),
        dueAt: new Date("2026-07-31T12:00:00.000Z"),
      },
    });
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: event.ticketTypes[1].id,
        ticketOrderId: invoiceOrder.id,
        clerkUserId: `invoice-${unique}`,
        firstName: "Katherine",
        lastName: "Johnson",
        email: `katherine-${unique}@example.com`,
        status: "CONFIRMED",
        firstTouchUtmSource: "invoice",
        firstTouchUtmMedium: "sales",
        firstTouchUtmCampaign: "teams",
        lastTouchUtmSource: "invoice",
        createdAt: new Date("2026-07-12T12:00:00.000Z"),
      },
    });

    const groupInvoiceTicketOrder = await prisma.ticketOrder.create({
      data: {
        requestKey: `attribution-group-invoice-${unique}`,
        eventId: event.id,
        purchaserFirstName: "Dorothy",
        purchaserLastName: "Vaughan",
        purchaserEmail: `dorothy-${unique}@example.com`,
        billingCompany: "West Computing",
        billingContactName: "Dorothy Vaughan",
        billingEmail: `dorothy-${unique}@example.com`,
        billingAddress: "2 Flight Way",
        amountCents: 24_000,
        paymentStatus: "PAID",
        paidAt: new Date("2026-07-13T12:00:00.000Z"),
        dueAt: new Date("2026-07-31T12:00:00.000Z"),
      },
    });
    const groupInvoice = await prisma.groupOrder.create({
      data: {
        requestKey: `attribution-group-invoice-order-${unique}`,
        eventId: event.id,
        ticketTypeId: event.ticketTypes[1].id,
        ticketOrderId: groupInvoiceTicketOrder.id,
        purchaserFirstName: "Dorothy",
        purchaserLastName: "Vaughan",
        purchaserEmail: `dorothy-${unique}@example.com`,
        quantity: 3,
        unitPriceCents: 8_000,
        amountCents: 24_000,
        paymentMethod: "INVOICE",
        paymentStatus: "PAID",
        status: "ACTIVE",
        claimExpiresAt: new Date("2027-01-01T12:00:00.000Z"),
        paidAt: new Date("2026-07-13T12:00:00.000Z"),
      },
    });
    for (let index = 0; index < 3; index += 1) {
      const seatRegistration = await prisma.registration.create({
        data: {
          eventId: event.id,
          ticketTypeId: event.ticketTypes[1].id,
          ticketOrderId: groupInvoiceTicketOrder.id,
          clerkUserId: `group-invoice-${unique}-${index}`,
          firstName: "Group",
          lastName: `Invoice ${index + 1}`,
          email: `group-invoice-${unique}@example.com`,
          status: "GROUP_RESERVED",
          firstTouchUtmSource: "group-invoice",
          firstTouchUtmMedium: "sales",
          firstTouchUtmCampaign: "teams",
          lastTouchUtmSource: "group-invoice",
          createdAt: new Date("2026-07-13T12:00:00.000Z"),
        },
      });
      await prisma.groupSeat.create({
        data: { groupOrderId: groupInvoice.id, registrationId: seatRegistration.id },
      });
    }

    const groupCard = await prisma.groupOrder.create({
      data: {
        requestKey: `attribution-group-card-${unique}`,
        eventId: event.id,
        ticketTypeId: event.ticketTypes[1].id,
        purchaserFirstName: "Mary",
        purchaserLastName: "Jackson",
        purchaserEmail: `mary-${unique}@example.com`,
        quantity: 2,
        unitPriceCents: 7_000,
        amountCents: 14_000,
        paymentMethod: "STRIPE",
        paymentStatus: "PAID",
        status: "ACTIVE",
        stripePaymentId: `pi_group_${unique}`,
        claimExpiresAt: new Date("2027-01-01T12:00:00.000Z"),
        paidAt: new Date("2026-07-14T12:00:00.000Z"),
      },
    });
    for (let index = 0; index < 2; index += 1) {
      const seatRegistration = await prisma.registration.create({
        data: {
          eventId: event.id,
          ticketTypeId: event.ticketTypes[1].id,
          clerkUserId: `group-card-${unique}-${index}`,
          firstName: "Group",
          lastName: `Card ${index + 1}`,
          email: `group-card-${unique}@example.com`,
          status: "GROUP_RESERVED",
          stripePaymentId: `pi_group_${unique}`,
          firstTouchUtmSource: "group-card",
          firstTouchUtmMedium: "checkout",
          firstTouchUtmCampaign: "teams",
          lastTouchUtmSource: "group-card",
          createdAt: new Date("2026-07-14T12:00:00.000Z"),
        },
      });
      await prisma.groupSeat.create({
        data: { groupOrderId: groupCard.id, registrationId: seatRegistration.id },
      });
    }

    // Revenue remains tied to immutable payment/order snapshots even if an
    // organizer later changes the ticket and discount configuration.
    await prisma.ticketType.update({
      where: { id: event.ticketTypes[1].id },
      data: { price: 20_000 },
    });
    await prisma.discountCode.update({
      where: { id: discount.id },
      data: { discountPercent: 50 },
    });

    const firstTouch = await runMarketingAttributionReportWithClient(prisma, {
      eventId: event.id,
      timezone: "America/New_York",
      filters: { touch: "First touch" },
    });
    expect(firstTouch).toMatchObject({ truncated: false });
    expect(firstTouch.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          touch: "First touch",
          source: "stripe-discount",
          registrations: 1,
          __revenueCents: 9_000,
          revenue: "$90.00",
        }),
        expect.objectContaining({
          source: "invoice",
          registrations: 1,
          __revenueCents: 15_000,
        }),
        expect.objectContaining({
          source: "group-invoice",
          registrations: 3,
          __revenueCents: 24_000,
        }),
        expect.objectContaining({
          source: "group-card",
          registrations: 2,
          __revenueCents: 14_000,
        }),
        expect.objectContaining({
          source: "newsletter",
          registrations: 1,
          __revenueCents: 0,
        }),
      ]),
    );

    const julyOnly = await runMarketingAttributionReportWithClient(prisma, {
      eventId: event.id,
      timezone: "America/New_York",
      filters: { touch: "First touch", from: "2026-07-01", to: "2026-07-31" },
    });
    expect(julyOnly.rows).toHaveLength(4);
    expect(
      julyOnly.rows.reduce(
        (total, row) => total + Number(row.__revenueCents),
        0,
      ),
    ).toBe(62_000);

    const lastTouch = await runMarketingAttributionReportWithClient(prisma, {
      eventId: event.id,
      timezone: "America/New_York",
      filters: { touch: "Last touch" },
    });
    expect(lastTouch.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          touch: "Last touch",
          source: "google",
          registrations: 1,
          __revenueCents: 9_000,
        }),
        expect.objectContaining({
          source: "linkedin",
          registrations: 1,
          __revenueCents: 0,
        }),
      ]),
    );
  } finally {
    await prisma.event.delete({ where: { id: event.id } });
  }
});

for (const choice of ["undecided", "declined"] as const) {
  test(`registration has no attribution when marketing consent is ${choice}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome");
    const databaseHost = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).hostname : "";
    test.skip(!["localhost", "127.0.0.1"].includes(databaseHost), "Attribution E2E mutates only ephemeral local CI database");
    const unique = nanoid();
    const registrationEmail = `unattributed-${unique}@example.com`.toLowerCase();
    const event = await prisma.event.create({
      data: {
        name: `No attribution ${unique}`,
        slug: `no-attribution-${unique}`,
        startDate: new Date("2027-05-01T13:00:00.000Z"),
        endDate: new Date("2027-05-01T21:00:00.000Z"),
        status: "PUBLISHED",
        visibility: "PRIVATE",
        ticketSaleOpen: true,
        totalCapacity: 10,
        ticketTypes: { create: { name: "Community pass", price: 0, quantity: 10 } },
      },
    });
    const trackingRequests: string[] = [];
    const browserErrors: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/track") trackingRequests.push(request.method());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));
    const campaign = "utm_source=newsletter&utm_medium=email&utm_campaign=launch&gclid=consent-test-google&fbclid=consent-test-meta&msclkid=consent-test-microsoft&gbraid=consent-test-gbraid&wbraid=consent-test-wbraid&keyword=conference";
    const expectNoTrackingCookies = async () => {
      const cookies = await page.context().cookies();
      expect(cookies.filter(({ name }) => ["cos_vid", "cos_utm_first", "cos_utm_last"].includes(name))).toEqual([]);
    };
    try {
      await page.goto(`/events/${event.slug}?${campaign}`);
      const banner = page.getByTestId("marketing-consent-banner");
      await expect(banner).toBeVisible();
      if (choice === "declined") {
        await banner.getByRole("button", { name: "Decline", exact: true }).click();
        await expect(banner).toBeHidden();
      }
      await expectNoTrackingCookies();
      await page.goto(`/events/${event.slug}/register?${campaign}`);
      await page.getByPlaceholder("John", { exact: true }).fill("Una");
      await page.getByPlaceholder("Doe", { exact: true }).fill("Attributed");
      await page.getByPlaceholder("john@example.com", { exact: true }).fill(registrationEmail);
      await page.getByRole("checkbox", { name: /Terms of Service/i }).check();
      await page.getByRole("button", { name: "Proceed to Checkout" }).click();
      await expect(page).toHaveURL(/confirmation\?token=/);
      const registration = await prisma.registration.findFirstOrThrow({
        where: { eventId: event.id, email: registrationEmail },
      });
      expect(registration).toMatchObject({
        status: "CONFIRMED",
        attributionVisitorId: null,
        firstTouchUtmSource: null, firstTouchUtmMedium: null, firstTouchUtmCampaign: null,
        firstTouchUtmContent: null, firstTouchUtmTerm: null,
        lastTouchUtmSource: null, lastTouchUtmMedium: null, lastTouchUtmCampaign: null,
        lastTouchUtmContent: null, lastTouchUtmTerm: null,
        firstTouchClickIds: null, lastTouchClickIds: null,
      });
      // No PageViews means none of the submitted click IDs reached storage.
      expect(await prisma.pageView.count({ where: { eventId: event.id } })).toBe(0);
      await expectNoTrackingCookies();
      expect(trackingRequests).toEqual([]);
      expect(browserErrors).toEqual([]);
    } finally {
      await prisma.event.delete({ where: { id: event.id } });
    }
  });
}
