/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #410: two concurrent registrations against one maxUses discount.
 * The cap is enforced inside the same serializable inventory transaction
 * that inserts the registration. Occupancy uses the ticket-capacity
 * predicate (sold statuses plus unexpired PENDING), scoped to the code.
 */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  createRegistrationInInventoryTransaction,
  createRegistrationWithInventoryClient,
  runInventoryTransactionWithClient,
} from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import {
  assertDiscountUsable,
  DiscountNotUsableError,
} from "@/lib/discount-usage";
import { describeWithPostgres, type ThrowawayPostgres } from "../helpers/postgres-harness";

function isUsageLimit(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown; name?: unknown };
  return (
    candidate.name === "DiscountNotUsableError" &&
    candidate.code === "USAGE_LIMIT" &&
    typeof candidate.message === "string" &&
    candidate.message === "This discount code has reached its usage limit"
  );
}

async function seedCappedCode(
  db: ThrowawayPostgres,
  maxUses: number | null,
): Promise<{
  eventId: string;
  ticketTypeId: string;
  discountCodeId: string;
  code: string;
}> {
  const unique = randomUUID();
  const event = await db.client.event.create({
    data: {
      name: `Discount cap ${unique}`,
      slug: `discount-cap-${unique}`,
      startDate: new Date("2027-06-01T14:00:00.000Z"),
      endDate: new Date("2027-06-01T22:00:00.000Z"),
      ticketSaleOpen: true,
      totalCapacity: 50,
      ticketTypes: {
        create: {
          name: "General",
          price: 10_000,
          quantity: 50,
        },
      },
    },
    include: { ticketTypes: true },
  });
  const code = `CAP${unique.replaceAll("-", "").slice(0, 16).toUpperCase()}`;
  const discount = await db.client.discountCode.create({
    data: {
      eventId: event.id,
      code,
      discountPercent: 25,
      maxUses,
    },
  });
  return {
    eventId: event.id,
    ticketTypeId: event.ticketTypes[0]!.id,
    discountCodeId: discount.id,
    code,
  };
}

function registrationInput(
  seeded: { eventId: string; ticketTypeId: string; discountCodeId: string },
  buyer: string,
) {
  return {
    requireTicketSalesOpen: true as const,
    data: {
      eventId: seeded.eventId,
      ticketTypeId: seeded.ticketTypeId,
      discountCodeId: seeded.discountCodeId,
      clerkUserId: `${buyer}-${seeded.eventId}`,
      firstName: buyer,
      lastName: "Buyer",
      email: `${buyer}-${seeded.eventId}@example.com`,
      status: "CONFIRMED" as const,
    },
  };
}

describeWithPostgres("discount code maxUses inside the inventory transaction (#410)", (getDb) => {
  it("lets one of two concurrent registrations take a maxUses: 1 code", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 1);
    const attempts = await Promise.allSettled(
      ["ada", "grace"].map((buyer) =>
        createRegistrationWithInventoryClient(db.client, {
          requireTicketSalesOpen: true,
          data: {
            eventId: seeded.eventId,
            ticketTypeId: seeded.ticketTypeId,
            discountCodeId: seeded.discountCodeId,
            clerkUserId: `${buyer}-${seeded.eventId}`,
            firstName: buyer === "ada" ? "Ada" : "Grace",
            lastName: buyer === "ada" ? "Lovelace" : "Hopper",
            email: `${buyer}-${seeded.eventId}@example.com`,
            status: "CONFIRMED",
          },
        }),
      ),
    );

    const fulfilled = attempts.filter((attempt) => attempt.status === "fulfilled");
    const rejected = attempts.filter((attempt) => attempt.status === "rejected");
    const rejection =
      rejected[0]?.status === "rejected" ? rejected[0].reason : undefined;
    const rejectionDetail =
      rejection instanceof Error
        ? `${rejection.name} code=${String((rejection as { code?: unknown }).code)} ${rejection.message}`
        : String(rejection);
    expect(fulfilled, rejectionDetail).toHaveLength(1);
    expect(rejected, rejectionDetail).toHaveLength(1);
    expect(isUsageLimit(rejection), rejectionDetail).toBe(true);
    await expect(
      db.client.registration.count({
        where: { eventId: seeded.eventId, discountCodeId: seeded.discountCodeId },
      }),
    ).resolves.toBe(1);
  });

  it("rejects a second registration after the first use has committed", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 1);
    await createRegistrationWithInventoryClient(db.client, registrationInput(seeded, "ada"));
    await expect(
      createRegistrationWithInventoryClient(db.client, registrationInput(seeded, "grace")),
    ).rejects.toBeInstanceOf(DiscountNotUsableError);
    await expect(
      db.client.registration.count({ where: { discountCodeId: seeded.discountCodeId } }),
    ).resolves.toBe(1);
  });

  it("does not count a cancelled registration or an expired pending hold", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 1);
    const now = new Date();
    await db.client.registration.create({
      data: {
        eventId: seeded.eventId,
        ticketTypeId: seeded.ticketTypeId,
        discountCodeId: seeded.discountCodeId,
        firstName: "Cancelled",
        lastName: "Seat",
        email: `cancelled-${seeded.eventId}@example.com`,
        status: "CANCELLED",
      },
    });
    await db.client.registration.create({
      data: {
        eventId: seeded.eventId,
        ticketTypeId: seeded.ticketTypeId,
        discountCodeId: seeded.discountCodeId,
        firstName: "Expired",
        lastName: "Hold",
        email: `expired-${seeded.eventId}@example.com`,
        status: "PENDING",
        inventoryExpiresAt: new Date(now.getTime() - 60_000),
      },
    });
    await expect(
      createRegistrationWithInventoryClient(db.client, registrationInput(seeded, "ada")),
    ).resolves.toEqual(expect.objectContaining({ status: "CONFIRMED" }));
  });

  it("counts an unexpired pending hold against maxUses", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 1);
    await db.client.registration.create({
      data: {
        eventId: seeded.eventId,
        ticketTypeId: seeded.ticketTypeId,
        discountCodeId: seeded.discountCodeId,
        firstName: "Held",
        lastName: "Seat",
        email: `held-${seeded.eventId}@example.com`,
        status: "PENDING",
        inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await expect(
      createRegistrationWithInventoryClient(db.client, registrationInput(seeded, "ada")),
    ).rejects.toMatchObject({ code: "USAGE_LIMIT" });
    await expect(
      db.client.registration.count({
        where: { discountCodeId: seeded.discountCodeId, status: "CONFIRMED" },
      }),
    ).resolves.toBe(0);
  });

  it("rejects a two-seat group claim against maxUses 1 and persists nothing", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 1);
    const now = new Date();
    await expect(
      runInventoryTransactionWithClient(db.client, async (tx) => {
        await assertDiscountUsable(tx, {
          eventId: seeded.eventId,
          code: seeded.code,
          seats: 2,
          now,
        });
        for (let index = 0; index < 2; index += 1) {
          await createRegistrationInInventoryTransaction(tx, {
            now,
            requireTicketSalesOpen: true,
            data: {
              ...registrationInput(seeded, `seat${index}`).data,
              status: "GROUP_RESERVED",
            },
          });
        }
      }),
    ).rejects.toMatchObject({
      code: "USAGE_LIMIT",
      message: "Discount code does not have enough uses remaining",
    });
    await expect(
      db.client.registration.count({ where: { eventId: seeded.eventId } }),
    ).resolves.toBe(0);
  });

  it("persists one occupying registration per group seat when the cap allows the order", async () => {
    const db = getDb();
    const seeded = await seedCappedCode(db, 2);
    const now = new Date();
    await runInventoryTransactionWithClient(db.client, async (tx) => {
      await assertDiscountUsable(tx, {
        eventId: seeded.eventId,
        code: seeded.code,
        seats: 2,
        now,
      });
      for (let index = 0; index < 2; index += 1) {
        await createRegistrationInInventoryTransaction(tx, {
          now,
          requireTicketSalesOpen: true,
          data: {
            ...registrationInput(seeded, `seat${index}`).data,
            status: "GROUP_RESERVED",
          },
        });
      }
    });
    await expect(
      db.client.registration.count({
        where: {
          discountCodeId: seeded.discountCodeId,
          status: "GROUP_RESERVED",
        },
      }),
    ).resolves.toBe(2);
    await expect(
      createRegistrationWithInventoryClient(db.client, registrationInput(seeded, "extra")),
    ).rejects.toMatchObject({ code: "USAGE_LIMIT" });
  });
});
