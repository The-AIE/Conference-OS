/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from "@playwright/test";
import { nanoid } from "nanoid";
import { PrismaClient } from "@prisma/client";
import { runMarketingAttributionReportWithClient } from "@/lib/marketing-attribution-report";

const prisma = new PrismaClient();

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
    expect((await firstTrack).status()).toBe(204);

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
    await page.getByRole("button", { name: "Proceed to Checkout" }).click();
    await expect(page).toHaveURL(/confirmation\?registrationId=/);

    const registrationId = new URL(page.url()).searchParams.get("registrationId");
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
        firstTouchUtmSource: "newsletter",
        firstTouchUtmMedium: "email",
        firstTouchUtmCampaign: "launch",
        lastTouchUtmSource: "google",
        lastTouchUtmMedium: "cpc",
        lastTouchUtmCampaign: "builders",
        createdAt: new Date("2026-07-15T12:00:00.000Z"),
      },
    });

    const firstTouch = await runMarketingAttributionReportWithClient(prisma, {
      eventId: event.id,
      timezone: "America/New_York",
      filters: { touch: "First touch" },
    });
    expect(firstTouch).toMatchObject({ truncated: false });
    expect(firstTouch.rows).toEqual([
      expect.objectContaining({
        touch: "First touch",
        source: "newsletter",
        medium: "email",
        campaign: "launch",
        registrations: 2,
        __revenueCents: 12_000,
        revenue: "$120.00",
      }),
    ]);

    const julyOnly = await runMarketingAttributionReportWithClient(prisma, {
      eventId: event.id,
      timezone: "America/New_York",
      filters: { touch: "First touch", from: "2026-07-01", to: "2026-07-31" },
    });
    expect(julyOnly.rows).toEqual([
      expect.objectContaining({ registrations: 1, __revenueCents: 12_000 }),
    ]);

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
          __revenueCents: 12_000,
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
