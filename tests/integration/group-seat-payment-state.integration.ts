/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

const seam = vi.hoisted(() => ({
  client: undefined as PrismaClient | undefined,
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return seam.client;
  },
}));
vi.mock("@/lib/bot-protection", () => ({
  assertNotBot: async () => ({ ok: true }),
}));
vi.mock("@/lib/rate-limit", () => ({
  assertPublicActionRateLimit: async () => ({ ok: true }),
}));
vi.mock("@/lib/event-permission", () => ({
  requireSiteAdmin: async () => "organizer",
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sponsor-consent-server", () => ({
  captureSponsorConsentAfterRegistration: vi.fn(),
  loadEventSponsorTierScope: vi.fn(),
}));
vi.mock("@/lib/community-opt-in", () => ({
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock("@/lib/confirmation-token", () => ({
  issueConfirmationToken: () => "confirmation",
}));
import { claimGroupSeat, updateGroupSeat } from "@/app/(public)/events/[eventSlug]/register/group/actions";
import { cancelRegistration } from "@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations";
import {
  handlePaymentLifecycleEvent,
  type CanonicalRefund,
  type StripeCanonicalReader,
} from "@/lib/registration-payment-state";
import { createMemoryIdempotencyStore } from "@/lib/idempotency";

let db: PrismaClient;
const claimant = {
  firstName: "New",
  lastName: "Holder",
  email: "new@example.com",
};

describeWithPostgres("group seat payment lifecycle (#519)", (getDb) => {
  beforeAll(() => {
    db = getDb().client;
  });
  beforeEach(() => {
    seam.client = db;
  });

  async function fixture(quantity = 2) {
    const future = new Date(Date.now() + 86400_000);
    const event = await db.event.create({
      data: {
        name: "Group lifecycle",
        slug: `group-${randomUUID()}`,
        startDate: future,
        endDate: future,
        ticketTypes: { create: { name: "Pass", price: 1000, quantity } },
      },
      include: { ticketTypes: true },
    });
    const paymentId = `payment-${randomUUID()}`;
    const order = await db.groupOrder.create({
      data: {
        requestKey: randomUUID(),
        eventId: event.id,
        ticketTypeId: event.ticketTypes[0].id,
        purchaserFirstName: "Group",
        purchaserLastName: "Buyer",
        purchaserEmail: "buyer@example.com",
        quantity,
        unitPriceCents: 1000,
        amountCents: quantity * 1000,
        paymentMethod: "STRIPE",
        status: "ACTIVE",
        paymentStatus: "PAID",
        stripePaymentId: paymentId,
        claimExpiresAt: future,
      },
    });
    for (let index = 0; index < quantity; index++) {
      const registration = await db.registration.create({
        data: {
          eventId: event.id,
          ticketTypeId: order.ticketTypeId,
          firstName: "Group",
          lastName: "Seat",
          email: "buyer@example.com",
          status: "GROUP_RESERVED",
          paidAmountCents: 1000,
          stripePaymentId: paymentId,
        },
      });
      await db.groupSeat.create({
        data: { groupOrderId: order.id, registrationId: registration.id },
      });
    }
    const seats = await db.groupSeat.findMany({
      where: { groupOrderId: order.id },
      orderBy: { id: "asc" },
    });
    const refund: CanonicalRefund = {
      id: `refund-${randomUUID()}`,
      amount: quantity * 1000,
      status: "succeeded",
      payment_intent: paymentId,
      charge: "charge",
    };
    let disputeStatus = "needs_response";
    let refunded = true;
    const reader: StripeCanonicalReader = {
      retrieveRefund: async () => refund,
      retrieveCharge: async () => ({
        id: "charge",
        amount: quantity * 1000,
        amount_refunded: refunded ? refund.amount : 0,
        refunded,
        payment_intent: paymentId,
        refunds: { data: [refund] },
      }),
      retrieveDispute: async () => ({
        id: "dispute",
        amount: quantity * 1000,
        status: disputeStatus,
        charge: "charge",
        payment_intent: paymentId,
      }),
    };
    const deliver = (type: string) =>
      handlePaymentLifecycleEvent({
        event: { id: randomUUID(), type, data: { object: { id: "object" } } },
        stripe: reader,
        idempotencyStore: createMemoryIdempotencyStore(),
      });
    return {
      order,
      seats,
      refund,
      deliver,
      setRefunded(value: boolean) {
        refunded = value;
      },
      setDispute(value: string) {
        disputeStatus = value;
      },
    };
  }

  async function state(id: string) {
    return db.groupOrder.findUniqueOrThrow({
      where: { id },
      include: { seats: { include: { registration: true } } },
    });
  }


  it.each([
    ...["PENDING", "EXPIRED", "CANCELLED"].flatMap(status => ["PENDING", "PAID", "CANCELLED", "EXPIRED"].map(paymentStatus => [status, paymentStatus] as const)),
    ["ACTIVE", "PENDING"], ["ACTIVE", "EXPIRED"], ["ACTIVE", "CANCELLED"],
  ] as const)("restores the registration without reactivating a %s / %s group", async (status, paymentStatus) => {
    for (const type of ["charge.refunded", "charge.dispute.created"]) {
      const f = await fixture(1);
      await db.groupOrder.update({ where: { id: f.order.id }, data: { status: status as typeof f.order.status, paymentStatus: paymentStatus as typeof f.order.paymentStatus } });
      if (type.includes("dispute")) f.setRefunded(false);
      await f.deliver(type);
      f.refund.status = "failed"; f.setRefunded(false); f.setDispute("won");
      await f.deliver(type.includes("dispute") ? "charge.dispute.closed" : "refund.failed");
      const saved = await state(f.order.id);
      expect(saved.seats[0]).toMatchObject({ revokedAt: null, registration: { status: "GROUP_RESERVED" } });
      expect(saved.status).toBe(status === "ACTIVE" && type === "charge.refunded" ? "CANCELLED" : status);
      expect(saved.paymentStatus).toBe(paymentStatus);
      expect(await db.auditLog.count({ where: { entityId: f.seats[0].registrationId!, action: type.includes("dispute") ? "registration.dispute_closed" : "registration.refund_failed" } })).toBe(1);
      if (saved.status === "CANCELLED") expect(await db.auditLog.count({ where: {
        entityId: f.seats[0].registrationId!, action: "registration.restoration_review" } })).toBe(1);
    }
  });

  it("records ambiguous legacy group ownership durably while restoring the registration", async () => {
    const f = await fixture(1); await f.deliver("charge.refunded");
    const cancelled = await db.auditLog.findFirstOrThrow({ where: { entityId: f.seats[0].registrationId!, action: "registration.external_refund" } });
    const diff = { ...(cancelled.diff as Record<string, string>) };
    delete diff.groupOrderWasActive; delete diff.groupOrderCancellationVersion; delete diff.groupOrderCancelled;
    await db.auditLog.update({ where: { id: cancelled.id }, data: { diff } });
    f.refund.status = "failed"; f.setRefunded(false); await f.deliver("refund.failed");
    expect(await state(f.order.id)).toMatchObject({ status: "CANCELLED", seats: [{ registration: { status: "GROUP_RESERVED" } }] });
    const reviews = await db.auditLog.findMany({ where: { entityId: f.seats[0].registrationId!, action: "registration.restoration_review" } });
    expect(reviews).toHaveLength(1);
    expect(reviews[0].diff).toMatchObject({ disposition: "manual_review", reason: "group_ownership", stripeRefundId: f.refund.id,
      refundStatus: "failed", outcomeId: `group-restoration-review:registration.refund_failed:${cancelled.id}`, inventory: "unproven", restoresAuditId: cancelled.id, groupOrderId: f.order.id, registrationIds: [f.seats[0].registrationId!],
      groupStatus: "CANCELLED", groupPaymentStatus: "PAID", registrationStatus: "GROUP_RESERVED", cancellationEvidence: { stripeRefundId: f.refund.id, previousStatus: "GROUP_RESERVED", status: "CANCELLED" } });
    await f.deliver("refund.failed");
    expect(await db.auditLog.findMany({ where: { entityId: f.seats[0].registrationId!, action: "registration.restoration_review" } })).toEqual(reviews);
  });

  it.each(["benign write", "legacy cancellation"])("restores refund-owned group after %s without volatile row versions", async mode => {
    const f = await fixture(1); await f.deliver("charge.refunded");
    if (mode === "legacy cancellation") {
      await db.auditLog.deleteMany({ where: { action: "group.payment_cancellation", entityId: f.order.id } });
      const row = await db.auditLog.findFirstOrThrow({ where: { entityId: f.seats[0].registrationId!, action: "registration.external_refund" } });
      const diff = { ...(row.diff as Record<string, string>) };
      delete diff.groupOrderCancellationVersion; delete diff.groupOrderCancelled;
      await db.auditLog.update({ where: { id: row.id }, data: { diff } });
    }
    await db.groupOrder.update({ where: { id: f.order.id }, data: { purchaserFirstName: "Updated" } });
    f.refund.status = "failed"; f.setRefunded(false); await f.deliver("refund.failed");
    expect(await state(f.order.id)).toMatchObject({ status: "ACTIVE", seats: [{ revokedAt: null, registration: { status: "GROUP_RESERVED" } }] });
  });

  it("restores the sibling registration but retains audited organizer cancellation of the group", async () => {
    const f = await fixture(2); await f.deliver("charge.refunded");
    await cancelRegistration(f.seats[0].registrationId!);
    f.refund.status = "failed"; f.setRefunded(false); await f.deliver("refund.failed");
    const saved = await state(f.order.id);
    expect(saved.status).toBe("CANCELLED");
    expect(saved.seats.find(seat => seat.id === f.seats[0].id)?.registration?.status).toBe("CANCELLED");
    expect(saved.seats.find(seat => seat.id === f.seats[1].id)?.registration?.status).toBe("GROUP_RESERVED");
    expect(await db.auditLog.count({ where: { entityId: f.seats[1].registrationId!, action: "registration.restoration_review" } })).toBe(1);
  });

  it("last active disputed seat does not create cancellation provenance and won dispute restores it", async () => {
    const f = await fixture(1); f.setRefunded(false); await f.deliver("charge.dispute.created");
    expect((await state(f.order.id)).status).toBe("ACTIVE");
    expect(await db.auditLog.count({ where: { action: "group.payment_cancellation", entityId: f.order.id } })).toBe(0);
    const opened = await db.auditLog.findFirstOrThrow({ where: { action: "registration.dispute_opened", entityId: f.seats[0].registrationId! } });
    expect(opened.diff).not.toHaveProperty("groupOrderCancelled");
    await db.groupOrder.update({ where: { id: f.order.id }, data: { purchaserFirstName: "Updated" } });
    f.setDispute("won"); await f.deliver("charge.dispute.closed");
    expect(await state(f.order.id)).toMatchObject({ status: "ACTIVE", seats: [{ revokedAt: null, registration: { status: "GROUP_RESERVED" } }] });
  });

  it.each(["charge.refunded", "charge.dispute.created"])(
    "purchaser Restore preserves the revocation created by %s",
    async (type) => {
      const f = await fixture();
      if (type === "charge.dispute.created") f.setRefunded(false);
      await f.deliver(type);
      const before = await state(f.order.id);
      const result = await updateGroupSeat(f.order.accessToken, f.seats[0].id, "restore");
      expect(result).toEqual({
        error: "This seat cannot be restored by the group purchaser. Contact the event organizer for help.",
      });
      expect(await state(f.order.id)).toEqual(before);
      if (type === "charge.refunded") {
        f.refund.status = "failed";
        f.setRefunded(false);
        await f.deliver("refund.failed");
      } else {
        f.setDispute("won");
        await f.deliver("charge.dispute.closed");
      }
      const restored = await state(f.order.id);
      expect(restored.seats.find((seat) => seat.id === f.seats[0].id)?.revokedAt).toBeNull();
      expect(restored.seats.find((seat) => seat.id === f.seats[0].id)?.registration?.status).toBe("GROUP_RESERVED");
    },
  );

  it.each(["charge.refunded", "charge.dispute.created"])("purchaser Restore preserves %s ownership even if another writer resets registration and order status", async (type) => {
    const f = await fixture();
    if (type === "charge.dispute.created") f.setRefunded(false);
    await f.deliver(type);
    await db.registration.update({ where: { id: f.seats[0].registrationId! }, data: { status: "GROUP_RESERVED" } });
    await db.groupOrder.update({ where: { id: f.order.id }, data: { status: "ACTIVE", paymentStatus: "PAID" } });
    const before = await state(f.order.id);
    expect(await updateGroupSeat(f.order.accessToken, f.seats[0].id, "restore")).toEqual({
      error: "This seat cannot be restored by the group purchaser. Contact the event organizer for help.",
    });
    expect(await state(f.order.id)).toEqual(before);
  });

  it.each([false, true])("Restore never clears a payment revocation created after its initial read (previously revoked: %s)", async (previouslyRevoked) => {
    const f = await fixture(1);
    if (previouslyRevoked) {
      await db.groupSeat.update({ where: { id: f.seats[0].id }, data: { revokedAt: new Date("2026-01-01T00:00:00Z") } });
    }
    seam.client = db.$extends({ query: { groupOrder: {
      async findUnique({ args, query }) {
        const snapshot = await query(args);
        // Replace the link state after the purchaser action's read, then simulate
        // another writer restoring statuses without undoing the audited revocation.
        await db.groupSeat.update({ where: { id: f.seats[0].id }, data: { revokedAt: null } });
        await f.deliver("charge.refunded");
        await db.registration.update({ where: { id: f.seats[0].registrationId! }, data: { status: "GROUP_RESERVED" } });
        await db.groupOrder.update({ where: { id: f.order.id }, data: { status: "ACTIVE" } });
        return snapshot;
      },
    } } }) as unknown as PrismaClient;
    expect(await updateGroupSeat(f.order.accessToken, f.seats[0].id, "restore")).toEqual({
      error: "This seat cannot be restored by the group purchaser. Contact the event organizer for help.",
    });
    const saved = await state(f.order.id);
    expect(saved.seats[0].revokedAt).not.toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: f.seats[0].registrationId! } });
    expect(audit.diff).toMatchObject({ groupSeatRevokedAt: saved.seats[0].revokedAt!.toISOString() });
  });

  it("purchaser Restore clears an organizer revocation on an active paid reserved seat", async () => {
    const f = await fixture();
    await updateGroupSeat(f.order.accessToken, f.seats[0].id, "revoke");
    expect((await state(f.order.id)).seats.find((seat) => seat.id === f.seats[0].id)?.revokedAt).not.toBeNull();
    expect(await updateGroupSeat(f.order.accessToken, f.seats[0].id, "restore")).toEqual({ success: true });
    expect((await state(f.order.id)).seats.find((seat) => seat.id === f.seats[0].id)?.revokedAt).toBeNull();
  });

  it.each([
    ["CANCELLED", "PAID"],
    ["ACTIVE", "PENDING"],
    ["EXPIRED", "EXPIRED"],
  ] as const)("purchaser Restore refuses a %s / %s order even with a reserved registration", async (status, paymentStatus) => {
    const f = await fixture();
    await updateGroupSeat(f.order.accessToken, f.seats[0].id, "revoke");
    await db.groupOrder.update({ where: { id: f.order.id }, data: { status, paymentStatus } });
    const before = await state(f.order.id);
    expect(await updateGroupSeat(f.order.accessToken, f.seats[0].id, "restore")).toEqual({
      error: "This seat cannot be restored by the group purchaser. Contact the event organizer for help.",
    });
    expect(await state(f.order.id)).toEqual(before);
  });

  it("refuses claims after a full refund and cancels the order with revoked unclaimed seats", async () => {
    const f = await fixture();
    await f.deliver("charge.refunded");
    const result = await claimGroupSeat(f.seats[0].claimToken, claimant);
    expect(result).toEqual({ error: "This claim link was revoked" });
    const saved = await state(f.order.id);
    expect(saved.status).toBe("CANCELLED");
    for (const seat of saved.seats) {
      expect(seat.revokedAt).not.toBeNull();
      expect(seat.claimedAt).toBeNull();
      expect(seat.registration?.status).toBe("CANCELLED");
    }
  });

  it("refuses disputed claims and restores only dispute-owned revocations when won", async () => {
    const f = await fixture();
    f.setRefunded(false);
    const manualRevocation = new Date("2026-01-01T00:00:00Z");
    await db.groupSeat.update({
      where: { id: f.seats[1].id },
      data: { revokedAt: manualRevocation },
    });
    await f.deliver("charge.dispute.created");
    expect(await claimGroupSeat(f.seats[0].claimToken, claimant)).toEqual({
      error: "This claim link was revoked",
    });
    expect(
      (await state(f.order.id)).seats.every(
        (s) => s.registration?.status === "DISPUTED",
      ),
    ).toBe(true);
    f.setDispute("won");
    await f.deliver("charge.dispute.closed");
    expect(
      await db.groupSeat.findUnique({ where: { id: f.seats[0].id } }),
    ).toMatchObject({ revokedAt: null });
    expect(
      await db.groupSeat.findUnique({ where: { id: f.seats[1].id } }),
    ).toMatchObject({ revokedAt: manualRevocation });
    expect(
      await claimGroupSeat(f.seats[0].claimToken, claimant),
    ).toHaveProperty("data");
  });

  it("cancels the order when a dispute is lost", async () => {
    const f = await fixture();
    f.setRefunded(false);
    await f.deliver("charge.dispute.created");
    f.setDispute("lost");
    await f.deliver("charge.dispute.closed");
    expect((await state(f.order.id)).status).toBe("CANCELLED");
    expect(await claimGroupSeat(f.seats[0].claimToken, claimant)).toEqual({
      error: "This claim link was revoked",
    });
  });

  it("refuses organizer-cancelled seats and closes the order only after its last live seat is cancelled", async () => {
    const f = await fixture();
    expect(await cancelRegistration(f.seats[0].registrationId!)).toHaveProperty(
      "data",
    );
    expect(await claimGroupSeat(f.seats[0].claimToken, claimant)).toEqual({
      error: "This claim link was revoked",
    });
    expect((await state(f.order.id)).status).toBe("ACTIVE");
    expect(await cancelRegistration(f.seats[1].registrationId!)).toHaveProperty(
      "data",
    );
    expect((await state(f.order.id)).status).toBe("CANCELLED");
  });

  it("restores exactly refund-owned revocations after a failed refund and reopens the order", async () => {
    const f = await fixture(3);
    const manualRevocation = new Date("2026-01-01T00:00:00Z");
    await db.groupSeat.update({
      where: { id: f.seats[1].id },
      data: { revokedAt: manualRevocation },
    });
    await cancelRegistration(f.seats[2].registrationId!);
    await f.deliver("charge.refunded");
    expect((await state(f.order.id)).status).toBe("CANCELLED");
    f.refund.status = "failed";
    f.setRefunded(false);
    await f.deliver("refund.failed");
    expect((await state(f.order.id)).status).toBe("ACTIVE");
    expect(
      await db.groupSeat.findUnique({ where: { id: f.seats[0].id } }),
    ).toMatchObject({ revokedAt: null });
    expect(
      await db.groupSeat.findUnique({ where: { id: f.seats[1].id } }),
    ).toMatchObject({ revokedAt: manualRevocation });
    expect(
      await db.registration.findUnique({
        where: { id: f.seats[2].registrationId! },
      }),
    ).toMatchObject({ status: "CANCELLED" });
    expect(
      await claimGroupSeat(f.seats[0].claimToken, claimant),
    ).toHaveProperty("data");
  });

  it("claims a normal reserved seat without increasing occupied inventory", async () => {
    const f = await fixture();
    expect(
      await claimGroupSeat(f.seats[0].claimToken, claimant),
    ).toHaveProperty("data");
    const seat = await db.groupSeat.findUniqueOrThrow({
      where: { id: f.seats[0].id },
      include: { registration: true },
    });
    expect(seat.claimedAt).not.toBeNull();
    expect(seat.registration).toMatchObject({
      status: "CONFIRMED",
      email: claimant.email,
    });
    expect(
      await db.registration.count({ where: { eventId: f.order.eventId } }),
    ).toBe(2);
  });

  it("refuses a stale unrevoked claim link when its registration is no longer reserved", async () => {
    const f = await fixture();
    await db.registration.update({
      where: { id: f.seats[0].registrationId! },
      data: { status: "CANCELLED" },
    });
    expect(await claimGroupSeat(f.seats[0].claimToken, claimant)).toEqual({
      error: "This seat is no longer available to claim",
    });
    expect(
      await db.groupSeat.findUnique({ where: { id: f.seats[0].id } }),
    ).toMatchObject({ claimedAt: null });
    expect(
      await db.registration.findUnique({
        where: { id: f.seats[0].registrationId! },
      }),
    ).toMatchObject({ status: "CANCELLED", email: "buyer@example.com" });
  });

  it("rolls back registration, seat and order changes when the transition audit fails", async () => {
    const f = await fixture(1);
    seam.client = db.$extends({
      query: {
        auditLog: {
          async create() {
            throw new Error("Injected audit failure");
          },
        },
      },
    }) as unknown as PrismaClient;
    await expect(f.deliver("charge.refunded")).rejects.toThrow(
      "Injected audit failure",
    );
    const saved = await state(f.order.id);
    expect(saved.status).toBe("ACTIVE");
    expect(saved.seats[0]).toMatchObject({
      revokedAt: null,
      registration: { status: "GROUP_RESERVED" },
    });
  });

  it("keeps a concurrent claim and refund consistent when refund commits after the claim read", async () => {
    const f = await fixture(1);
    let arrived!: () => void;
    let resume!: () => void;
    const read = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let paused = false;
    seam.client = db.$extends({
      query: {
        groupSeat: {
          async findUnique({ args, query }) {
            const row = await query(args);
            if ("claimToken" in args.where && !paused) {
              paused = true;
              arrived();
              await release;
            }
            return row;
          },
        },
      },
    }) as unknown as PrismaClient;
    const claim = claimGroupSeat(f.seats[0].claimToken, claimant);
    try {
      await read;
      await f.deliver("charge.refunded");
    } finally {
      resume();
    }
    expect(await claim).toEqual({ error: "This claim link was revoked" });
    const saved = await state(f.order.id);
    expect(saved.status).toBe("CANCELLED");
    expect(saved.seats[0]).toMatchObject({
      claimedAt: null,
      registration: { status: "CANCELLED" },
    });
    expect(saved.seats[0].revokedAt).not.toBeNull();
  });

  it("keeps a winning claim confirmed after refund failure even when the webhook read the old reserved status", async () => {
    const f = await fixture(1);
    let arrived!: () => void;
    let resume!: () => void;
    const read = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let paused = false;
    seam.client = db.$extends({
      query: {
        registration: {
          async findMany({ args, query }) {
            const rows = await query(args);
            if (args.where?.stripePaymentId && !paused) {
              paused = true;
              arrived();
              await release;
            }
            return rows;
          },
        },
      },
    }) as unknown as PrismaClient;
    const refund = f.deliver("charge.refunded");
    try {
      await read;
      expect(
        await claimGroupSeat(f.seats[0].claimToken, claimant),
      ).toHaveProperty("data");
    } finally {
      resume();
    }
    await refund;
    expect((await state(f.order.id)).seats[0]).toMatchObject({
      revokedAt: null,
      claimedAt: expect.any(Date),
      registration: { status: "CANCELLED" },
    });
    f.refund.status = "failed";
    f.setRefunded(false);
    await f.deliver("refund.failed");
    const saved = await state(f.order.id);
    expect(saved.status).toBe("ACTIVE");
    expect(saved.seats[0]).toMatchObject({
      claimedAt: expect.any(Date),
      registration: { status: "CONFIRMED", email: claimant.email },
    });
  });

  it("does not undo an organizer cancellation recorded after the refund", async () => {
    const f = await fixture(1);
    await f.deliver("charge.refunded");
    await cancelRegistration(f.seats[0].registrationId!);
    f.refund.status = "failed";
    f.setRefunded(false);
    await f.deliver("refund.failed");
    const saved = await state(f.order.id);
    expect(saved.status).toBe("CANCELLED");
    expect(saved.seats[0].registration?.status).toBe("CANCELLED");
    expect(saved.seats[0].revokedAt).not.toBeNull();
  });

  it("does not clear a new manual revocation when the original refund fails", async () => {
    const f = await fixture(1);
    await f.deliver("charge.refunded");
    const manualRevocation = new Date("2026-01-02T00:00:00Z");
    await db.groupSeat.update({
      where: { id: f.seats[0].id },
      data: { revokedAt: manualRevocation },
    });
    f.refund.status = "failed";
    f.setRefunded(false);
    await f.deliver("refund.failed");
    expect((await state(f.order.id)).seats[0]).toMatchObject({
      revokedAt: manualRevocation,
      registration: { status: "GROUP_RESERVED" },
    });
  });

  it("keeps other seats claimable after a mapped partial group refund", async () => {
    const f = await fixture();
    f.setRefunded(false);
    f.refund.amount = 1000;
    f.refund.metadata = { registrationId: f.seats[0].registrationId! };
    await f.deliver("refund.created");
    expect((await state(f.order.id)).status).toBe("ACTIVE");
    expect(await claimGroupSeat(f.seats[0].claimToken, claimant)).toEqual({
      error: "This claim link was revoked",
    });
    expect(
      await claimGroupSeat(f.seats[1].claimToken, claimant),
    ).toHaveProperty("data");
  });

  it("closes an order when its last two seats are cancelled concurrently", async () => {
    const f = await fixture();
    const results = await Promise.all(
      f.seats.map((seat) => cancelRegistration(seat.registrationId!)),
    );
    expect(results.every((result) => "data" in result)).toBe(true);
    const saved = await state(f.order.id);
    expect(saved.status).toBe("CANCELLED");
    expect(
      saved.seats.every(
        (seat) => seat.revokedAt && seat.registration?.status === "CANCELLED",
      ),
    ).toBe(true);
  });

  it("restores a won dispute after an intervening refund audit recorded the frozen status", async () => {
    const f = await fixture(1);
    f.setRefunded(false);
    await f.deliver("charge.dispute.created");
    f.setRefunded(true);
    await f.deliver("charge.refunded");
    f.refund.status = "failed";
    f.setRefunded(false);
    await f.deliver("refund.failed");
    f.setDispute("won");
    await f.deliver("charge.dispute.closed");
    expect((await state(f.order.id)).seats[0]).toMatchObject({
      revokedAt: null,
      registration: { status: "GROUP_RESERVED" },
    });
    expect(
      await claimGroupSeat(f.seats[0].claimToken, claimant),
    ).toHaveProperty("data");
  });
}, { runChild: createSetsidPostgresRunner() });
