/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { expect, test } from "@playwright/test";
import { nanoid } from "nanoid";

import { createPrismaClient } from "@/lib/prisma-factory";

const prisma = createPrismaClient();

test.afterAll(async () => prisma.$disconnect());

test("group seats reserve inventory and become attendees only when claimed", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome");
  const databaseUrl = process.env.DATABASE_URL;
  const databaseHost = databaseUrl ? new URL(databaseUrl).hostname : "";
  test.skip(
    !["localhost", "127.0.0.1"].includes(databaseHost),
    "Group registration test mutates only the ephemeral local CI database",
  );

  const unique = nanoid();
  const event = await prisma.event.create({
    data: {
      name: `Group registration ${unique}`,
      slug: `group-registration-${unique}`,
      startDate: new Date("2027-04-01T14:00:00.000Z"),
      endDate: new Date("2027-04-01T22:00:00.000Z"),
      ticketSaleOpen: true,
      totalCapacity: 3,
      ticketTypes: { create: { name: "Team pass", price: 0, quantity: 3 } },
      registrationQuestions: {
        create: { label: "Team role", type: "TEXT", required: true },
      },
    },
    include: { ticketTypes: true, registrationQuestions: true },
  });

  try {
    const purchaserEmail = `ada-${unique}@example.com`;
    await page.goto(`/events/${event.slug}/register/group`);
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
