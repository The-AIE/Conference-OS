/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import {
  createSetsidPostgresRunner,
  describeWithPostgres,
  type ChildProcessRequest,
} from "../helpers/postgres-harness";

const seam = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  invoice: vi.fn(),
  invoicePayments: vi.fn(),
  intent: vi.fn(),
  refund: vi.fn(),
  readRefund: vi.fn(),
  charge: vi.fn(),
  dispute: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return seam.db;
  },
}));
vi.mock("@/lib/stripe", () => ({
  stripe: {
    invoices: { retrieve: seam.invoice },
    invoicePayments: { list: seam.invoicePayments },
    paymentIntents: { retrieve: seam.intent },
    refunds: { create: seam.refund, retrieve: seam.readRefund },
    charges: { retrieve: seam.charge },
    disputes: { retrieve: seam.dispute },
    webhooks: { constructEvent: (body: string) => JSON.parse(body) },
  },
}));
vi.mock("@/lib/integrations/slack-notifications", () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock("@/lib/integrations/discord-notifications", () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
}));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({
  invalidatePublicTicketRemainingCounts: seam.invalidate,
}));
import { POST } from "@/app/api/webhooks/stripe/route";
import {
  type CanonicalRefund,
  type CanonicalCharge,
} from "@/lib/registration-payment-state";

const runPostgres = createSetsidPostgresRunner();
let postgresPid: number | undefined;
async function recordedPostgres(input: ChildProcessRequest) {
  const isControl = input.command.endsWith("/pg_ctl");
  const stopping = isControl && input.args.includes("stop");
  const pidFile = `${input.args[input.args.indexOf("-D") + 1]}/postmaster.pid`;
  if (stopping) {
    expect(Number((await readFile(pidFile, "utf8")).split("\n")[0])).toBe(
      postgresPid,
    );
  }
  const result = await runPostgres(input);
  if (isControl && input.args.includes("start") && result.code === 0) {
    postgresPid = Number((await readFile(pidFile, "utf8")).split("\n")[0]);
    process.stdout.write(
      `PostgreSQL started with setsid; recorded PID ${postgresPid}\n`,
    );
  }
  if (stopping && result.code === 0) {
    expect(() => process.kill(postgresPid!, 0)).toThrow();
    process.stdout.write(
      `PostgreSQL stopped through its recorded PID ${postgresPid}; process absent\n`,
    );
  }
  return result;
}

describeWithPostgres(
  "invoice capture recut regressions (#665)",
  (getDb) => {
    const now = new Date("2026-12-14T12:00:00Z");
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      vi.clearAllMocks();
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
      vi.stubEnv("STRIPE_WEBHOOK_SECRET", "synthetic");
      seam.db = getDb().client;
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    async function fixture() {
      const db = getDb().client;
      const event = await db.event.create({
        data: {
          name: "Capture regression",
          slug: randomUUID(),
          startDate: now,
          endDate: now,
          ticketTypes: {
            create: { name: "General", price: 1000, quantity: 20 },
          },
        },
        include: { ticketTypes: true },
      });
      const order = await db.ticketOrder.create({
        data: {
          requestKey: randomUUID(),
          eventId: event.id,
          purchaserFirstName: "Test",
          purchaserLastName: "Buyer",
          purchaserEmail: "buyer@example.com",
          billingCompany: "Fixture",
          billingContactName: "Test Buyer",
          billingEmail: "buyer@example.com",
          billingAddress: "Fixture",
          amountCents: 2000,
          dueAt: now,
          invoice: {
            create: { number: randomUUID(), amountCents: 2000, dueAt: now },
          },
          registrations: {
            create: [0, 1].map(() => ({
              eventId: event.id,
              ticketTypeId: event.ticketTypes[0].id,
              firstName: "Test",
              lastName: "Buyer",
              email: "buyer@example.com",
              status: "PENDING" as const,
              inventoryExpiresAt: new Date("9999-12-31T23:59:59.999Z"),
            })),
          },
        },
        include: { invoice: true, registrations: true },
      });
      const suffix = randomUUID().replaceAll("-", "");
      const paymentId = `pi_${suffix}`;
      const invoice = {
        id: `in_${suffix}`,
        status: "paid",
        collection_method: "send_invoice",
        livemode: false,
        amount_paid: 2000,
        amount_due: 2000,
        currency: "usd",
        metadata: {
          ticketInvoiceId: order.invoice!.id,
          ticketOrderId: order.id,
          eventId: event.id,
        },
        payments: {
          has_more: false,
          data: [
            {
              status: "paid",
              amount_paid: 2000,
              currency: "usd",
              payment: { type: "payment_intent", payment_intent: paymentId },
            },
          ],
        },
      };
      await db.ticketOrder.update({
        where: { id: order.id },
        data: { stripeInvoiceId: invoice.id },
      });
      seam.invoice.mockImplementation(async () => structuredClone(invoice));
      seam.invoicePayments.mockResolvedValue({ has_more: false, data: [{ invoice: invoice.id, payment: { type: "payment_intent", payment_intent: paymentId } }] });
      seam.intent.mockResolvedValue({
        id: paymentId,
        status: "succeeded",
        amount: 2000,
        amount_received: 2000,
        latest_charge: "ch_exact",
        currency: "usd",
      });
      seam.charge.mockResolvedValue({ id: "ch_exact", payment_intent: paymentId, amount: 2000, currency: "usd", amount_refunded: 0, refunded: false });
      const deliver = () =>
        POST(
          new NextRequest("http://localhost/api/webhooks/stripe", {
            method: "POST",
            headers: { "stripe-signature": "synthetic" },
            body: JSON.stringify({
              id: `evt_${randomUUID()}`,
              type: "invoice.paid",
              data: { object: invoice },
            }),
          }),
        );
      const snapshot = async () => ({
        invoice: await db.ticketInvoice.findUniqueOrThrow({
          where: { id: order.invoice!.id },
        }),
        order: await db.ticketOrder.findUniqueOrThrow({
          where: { id: order.id },
        }),
        seats: await db.registration.findMany({
          where: { ticketOrderId: order.id },
          orderBy: { id: "asc" },
        }),
      });
      return { db, invoice, order, paymentId, deliver, snapshot };
    }

    it("unset flag preserves production settlement without a provider paid timestamp", async () => {
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", undefined);
      const f = await fixture();
      expect((await f.deliver()).status).toBe(200);
      const paid = await f.snapshot();
      expect(paid.invoice.status).toBe("PAID");
      expect(paid.seats.map((row) => row.status)).toEqual([
        "CONFIRMED",
        "CONFIRMED",
      ]);
      expect((await f.deliver()).status).toBe(200);
      expect(await f.snapshot()).toEqual(paid);
      expect(seam.refund).not.toHaveBeenCalled();
    });

    it("missing authoritative paid time preserves funds and seats for durable manual review", async () => {
      const f = await fixture(),
        before = await f.snapshot();
      expect((await f.deliver()).status).toBe(200);
      expect(await f.snapshot()).toEqual(before);
      const review = await f.db.auditLog.findMany({
        where: { entityId: f.invoice.id },
      });
      expect(review).toHaveLength(1);
      expect(review[0].diff).toEqual({
        reason: "invoice_capture_time_missing",
        disposition: "manual_review",
      });
      expect((await f.deliver()).status).toBe(200);
      expect(await f.snapshot()).toEqual(before);
      expect(
        await f.db.auditLog.findMany({ where: { entityId: f.invoice.id } }),
      ).toEqual(review);
      expect(seam.refund).not.toHaveBeenCalled();
    });

    async function paidFixture() {
      const f = await fixture();
      Object.assign(f.invoice.payments.data[0], {
        status_transitions: { paid_at: now.getTime() / 1000 },
      });
      expect((await f.deliver()).status).toBe(200);
      return f;
    }
    async function refundEvent(
      f: Awaited<ReturnType<typeof fixture>>,
      status = "succeeded",
      amount = 2000,
      id = "re_exact",
      charge: CanonicalCharge | null = null,
      type = "refund.updated",
      overrides: Partial<CanonicalRefund> = {},
    ) {
      const refund: CanonicalRefund = {
        id,
        status,
        amount,
        payment_intent: f.paymentId,
        charge: charge?.id ?? null,
        ...overrides,
      };
      seam.readRefund.mockResolvedValue(refund);
      if (charge) seam.charge.mockResolvedValueOnce(charge);
      return POST(
        new NextRequest("http://localhost/api/webhooks/stripe", {
          method: "POST",
          headers: { "stripe-signature": "synthetic" },
          body: JSON.stringify({
            id: `evt_${randomUUID()}`,
            type,
            data: { object: { id } },
          }),
        }),
      );
    }
    async function rolloutFixture(group: boolean, historical: boolean) {
      const f = await fixture();
      if (!group) await f.db.registration.delete({ where: { id: f.order.registrations[1].id } });
      if (group) {
        const order = await f.db.groupOrder.create({ data: {
          requestKey: randomUUID(), eventId: f.order.eventId,
          ticketTypeId: f.order.registrations[0].ticketTypeId, ticketOrderId: f.order.id,
          purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "buyer@example.com",
          quantity: 2, unitPriceCents: 1000, amountCents: 2000,
          paymentMethod: "INVOICE", paymentStatus: "PENDING", claimExpiresAt: now,
        } });
        for (const seat of f.order.registrations) await f.db.groupSeat.create({
          data: { groupOrderId: order.id, registrationId: seat.id },
        });
      }
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", historical ? undefined : "true");
      Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: now.getTime() / 1000 } });
      expect((await f.deliver()).status).toBe(200);
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
      return f;
    }
    it.each(["failed", "canceled", "succeeded"].flatMap(status =>
      ["full", "partial", "absent"].flatMap(aggregate => [false, true].map(group => ({ status, aggregate, group })))))(
      "exact pending refund remains authoritative: $status / $aggregate / group=$group", async ({ status, aggregate, group }) => {
        const f = await rolloutFixture(group, false);
        const charge = aggregate === "absent" ? null : {
          id: "ch_exact", payment_intent: f.paymentId, amount: 2000, currency: "usd",
          amount_refunded: aggregate === "full" ? 2000 : 1000, refunded: aggregate === "full",
        };
        const before = await f.snapshot();
        const transaction = vi.spyOn(f.db, "$transaction");
        const id = `re_${randomUUID()}`;
        expect((await refundEvent(f, "pending", 2000, id, charge, "refund.created")).status).toBe(200);
        expect(await f.snapshot()).toEqual(before);
        expect(transaction.mock.calls.some(([, options]) => (options as { isolationLevel?: string })?.isolationLevel === "Serializable")).toBe(true);
        if (charge) {
          seam.charge.mockResolvedValueOnce(charge);
          await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "synthetic" },
            body: JSON.stringify({ id: `evt_${randomUUID()}`, type: "charge.refunded", data: { object: { id: charge.id } } }) }));
          expect(await f.snapshot()).toEqual(before);
        }
        const where = { id: `invoice-capture-refund:${f.paymentId}` };
        expect(await f.db.auditLog.findUnique({ where })).toMatchObject({ diff: { stripeRefundId: id, refundStatus: "pending" } });
        await refundEvent(f, status, 2000, id, charge);
        const terminal = await f.snapshot();
        expect(terminal.seats.map(row => row.status)).toEqual(status === "succeeded" ? before.seats.map(() => "CANCELLED") : before.seats.map(row => row.status));
        const record = await f.db.auditLog.findUnique({ where });
        expect(record).toMatchObject({ diff: { stripeRefundId: id, refundStatus: status } });
        await refundEvent(f, status, 2000, id, charge);
        expect(await f.db.auditLog.findUnique({ where })).toEqual(record);
        await refundEvent(f, "pending", 2000, id, charge, "refund.created");
        expect(await f.snapshot()).toEqual(terminal);
        if (status === "succeeded") expect(await f.db.auditLog.findUnique({ where })).toEqual(record);
        expect(await f.db.auditLog.count({ where })).toBe(1);
        expect(JSON.stringify(record?.diff)).not.toContain("buyer@example.com");
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each(["unknown", "pending", "succeeded"].flatMap(status => [false, true].flatMap(group => [false, true].map(full => ({ status, group, full })))))(
      "ordinary card bypasses capture state: $status / group=$group / full=$full", async ({ status, group, full }) => {
        const f = await rolloutFixture(group, true);
        await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: null, paymentMethod: "STRIPE" } });
        const transaction = vi.spyOn(f.db, "$transaction");
        const id = `re_${randomUUID()}`;
        await refundEvent(f, status, 2000, id, full ? {
          id: "ch_exact", payment_intent: f.paymentId, amount: 2000, amount_refunded: 2000, refunded: true,
        } : null);
        const cancelled = full || (status === "succeeded" && !group);
        seam.dispute.mockResolvedValue({ id: "dp_fixture", status: "won", amount: 2000, payment_intent: f.paymentId, charge: null });
        await POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "synthetic" },
          body: JSON.stringify({ id: `evt_${randomUUID()}`, type: "charge.dispute.closed", data: { object: { id: "dp_fixture" } } }) }));
        expect(transaction.mock.calls.filter(([, options]) => (options as { isolationLevel?: string })?.isolationLevel === "Serializable")).toHaveLength(cancelled ? group ? 2 : 1 : 0);
        expect((await f.snapshot()).seats.map(row => row.status)).toEqual(Array(group ? 2 : 1).fill(cancelled ? "CANCELLED" : group ? "GROUP_RESERVED" : "CONFIRMED"));
        expect(await f.db.auditLog.count({ where: { id: { in: [
          `invoice-capture-refund:${f.paymentId}`, `invoice-capture-refund-review:${f.paymentId}`, `stripe-invoice-capture:${f.paymentId}`,
        ] } } })).toBe(0);
      },
    );
    it.each(["valid", "no-metadata", "checked-in", "cancelled", "order", "event", "payment", "charge", "ambiguous", "corrupt", "amount", "currency"].flatMap(mode =>
      [false, true].map(group => ({ mode, group }))))(
      "historical invoice rollout: $mode / group=$group", async ({ mode, group }) => {
        const f = await rolloutFixture(group, true);
        const charge = { id: "ch_exact", payment_intent: f.paymentId, amount: 2000, currency: "usd", amount_refunded: 2000, refunded: true };
        if (mode === "no-metadata") f.invoice.metadata = {} as typeof f.invoice.metadata;
        if (mode === "order") f.invoice.metadata.ticketOrderId = "foreign";
        if (mode === "event") f.invoice.metadata.eventId = "foreign";
        if (mode === "payment") f.invoice.payments.data[0].payment.payment_intent = "pi_foreign";
        if (mode === "charge") charge.id = "ch_foreign";
        if (mode === "amount") charge.amount = 1999;
        if (mode === "currency") charge.currency = "eur";
        if (mode === "ambiguous") {
          const other = await fixture();
          await f.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: f.invoice.id } });
          seam.invoice.mockResolvedValue(f.invoice);
        }
        if (mode === "corrupt") await f.db.auditLog.create({ data: {
          id: `stripe-invoice-capture:${f.paymentId}`, actorType: "SYSTEM", actorId: "stripe",
          action: "invoice.capture_identity", entityType: "StripeCapture", entityId: f.paymentId, diff: {},
        } });
        if (["checked-in", "cancelled"].includes(mode)) await f.db.registration.updateMany({
          where: { ticketOrderId: f.order.id }, data: { status: mode === "checked-in" ? "CHECKED_IN" : "CANCELLED" },
        });
        const before = await f.snapshot();
        const id = `re_${randomUUID()}`;
        await refundEvent(f, "pending", 2000, id, charge, "refund.created");
        expect(await f.snapshot()).toEqual(before);
        await refundEvent(f, "succeeded", 2000, id, charge);
        const after = await f.snapshot();
        if (["valid", "no-metadata"].includes(mode)) expect(after.seats.map(row => row.status)).toEqual(before.seats.map(() => "CANCELLED"));
        else expect(after).toEqual(before);
        await refundEvent(f, "succeeded", 2000, id, charge);
        await refundEvent(f, "pending", 2000, id, charge, "refund.created");
        expect(await f.snapshot()).toEqual(after);
        const reviews = await f.db.auditLog.findMany({ where: { id: `invoice-capture-refund-review:${f.paymentId}` } });
        expect(reviews).toHaveLength(["valid", "no-metadata", "checked-in", "cancelled"].includes(mode) ? 0 : 1);
        expect(JSON.stringify(reviews.map(row => row.diff))).not.toContain("buyer@example.com");
        expect(await f.db.auditLog.count({ where: { id: `stripe-invoice-capture:${f.paymentId}` } })).toBe(mode === "corrupt" ? 1 : 0);
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each(["refund", "charge"].flatMap(mode => [false, true].map(card => ({ mode, card }))))("foreign $mode payment identity cannot bypass invoice ownership; card=$card", async ({ mode, card }) => {
      const f = await rolloutFixture(false, true), other = await rolloutFixture(false, true);
      if (card) await other.db.ticketOrder.update({ where: { id: other.order.id }, data: { stripeInvoiceId: null, paymentMethod: "STRIPE" } });
      seam.invoice.mockImplementation(async (id: string) => [f, other].find(row => row.invoice.id === id)!.invoice);
      seam.intent.mockImplementation(async (id: string) => ({ id, status: "succeeded", amount: 2000, amount_received: 2000, currency: "usd", latest_charge: "ch_exact" }));
      const before = await f.snapshot(), unrelated = await other.snapshot();
      const charge = { id: "ch_exact", payment_intent: mode === "charge" ? other.paymentId : f.paymentId,
        amount: 2000, amount_refunded: 2000, refunded: true };
      await refundEvent(f, "succeeded", 2000, `re_${randomUUID()}`, charge, "refund.updated",
        { payment_intent: mode === "refund" ? other.paymentId : f.paymentId });
      expect(await f.snapshot()).toEqual(before);
      expect(await other.snapshot()).toEqual(unrelated);
      expect(await f.db.auditLog.count({ where: { id: { in: [
        `invoice-capture-refund-review:${f.paymentId}`, `invoice-capture-refund-review:${other.paymentId}`,
      ] } } })).toBe(1);
    });
    it.each(["invoice", "intent", "invoicePayments", "readRefund", "charge"] as const)("rollout %s provider errors stay private", async (provider) => {
      const f = provider === "invoicePayments" ? await fixture() : await rolloutFixture(false, true);
      const before = await f.snapshot();
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      seam[provider].mockRejectedValueOnce(new Error("provider-private-fixture"));
      expect((await refundEvent(f, "succeeded", 2000, "re_exact", null, "refund.updated", { charge: "ch_exact" })).status).toBe(500);
      expect(await f.snapshot()).toEqual(before);
      expect(JSON.stringify(errors.mock.calls)).not.toContain("provider-private-fixture");
      expect(JSON.stringify(errors.mock.calls)).not.toContain("evt_");
      expect(JSON.stringify(errors.mock.calls)).not.toContain(f.paymentId);
    });
    it("later authoritative evidence reconciles the exact capture once", async () => {
      const f = await fixture();
      await f.deliver();
      Object.assign(f.invoice.payments.data[0], {
        status_transitions: { paid_at: now.getTime() / 1000 },
      });
      await f.deliver();
      const paid = await f.snapshot();
      expect(paid.seats.map((row) => row.status)).toEqual([
        "CONFIRMED",
        "CONFIRMED",
      ]);
      const receipt = await f.db.auditLog.findUnique({
        where: {
          id: `stripe-invoice-reconciliation:${f.invoice.id}:${f.paymentId}`,
        },
      });
      expect(receipt).toMatchObject({
        action: "invoice.payment_applied",
        diff: { amountCents: 2000, currency: "usd" },
      });
      await f.deliver();
      expect(await f.snapshot()).toEqual(paid);
      expect(seam.refund).not.toHaveBeenCalled();
    });
    it.each(["amount", "currency"])(
      "provider %s drift records one exact manual review and changes no seats",
      async (field) => {
        const f = await fixture(),
          before = await f.snapshot();
        if (field === "amount") f.invoice.amount_paid = 1999;
        else f.invoice.currency = "eur";
        await f.deliver();
        await f.deliver();
        expect(await f.snapshot()).toEqual(before);
        const rows = await f.db.auditLog.findMany({
          where: { entityId: f.invoice.id },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: `stripe-invoice-reconciliation:${f.invoice.id}:${f.paymentId}`,
          diff: { disposition: "manual_review" },
        });
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each([
      "missing",
      "corrupt",
      "amount",
      "foreign",
      "unbound",
      "ambiguous",
      "empty",
      "pending",
      "tracked",
    ])(
      "refund consumer preserves seats and signals unsafe %s application once",
      async (mode) => {
        const f = await paidFixture();
        const receiptId = `stripe-invoice-reconciliation:${f.invoice.id}:${f.paymentId}`;
        if (mode === "missing")
          await f.db.auditLog.deleteMany({ where: { id: receiptId } });
        if (mode === "corrupt")
          await f.db.auditLog.updateMany({
            where: { id: receiptId },
            data: { diff: { amountCents: -1 } },
          });
        if (mode === "amount") {
          const receipt = await f.db.auditLog.findUniqueOrThrow({
            where: { id: receiptId },
          });
          await f.db.auditLog.update({
            where: { id: receiptId },
            data: {
              diff: {
                ...(receipt.diff as Record<string, string | number>),
                amountCents: 1999,
              },
            },
          });
        }
        if (mode === "foreign")
          await f.db.auditLog.updateMany({
            where: { id: receiptId },
            data: { entityId: "foreign" },
          });
        if (mode === "unbound")
          await f.db.ticketOrder.update({
            where: { id: f.order.id },
            data: { stripeInvoiceId: null },
          });
        if (mode === "ambiguous") {
          const other = await paidFixture();
          await f.db.ticketOrder.update({
            where: { id: other.order.id },
            data: { stripeInvoiceId: f.invoice.id },
          });
          seam.invoice.mockResolvedValue(f.invoice);
          seam.intent.mockResolvedValue({
            id: f.paymentId,
            status: "succeeded",
            amount: 2000,
            amount_received: 2000,
            latest_charge: "ch_exact",
            currency: "usd",
          });
          await f.deliver();
          expect(
            await f.db.auditLog.findUnique({ where: { id: receiptId } }),
          ).toMatchObject({ diff: { disposition: "manual_review" } });
        }
        if (mode === "empty")
          await f.db.registration.updateMany({
            where: { ticketOrderId: f.order.id },
            data: { ticketOrderId: null },
          });
        if (mode === "tracked")
          await f.db.pendingRefund.create({
            data: {
              stripeRefundId: "re_tracked",
              paymentIntentId: f.paymentId,
              eventId: f.order.eventId,
              subjectKind: "REGISTRATION",
              subjectId: f.order.registrations[0].id,
            },
          });
        const before = await f.snapshot();
        expect(
          (
            await refundEvent(
              f,
              mode === "pending" ? "pending" : "succeeded",
              2000,
              mode === "tracked" ? "re_tracked" : "re_exact",
            )
          ).status,
        ).toBe(200);
        await refundEvent(
          f,
          mode === "pending" ? "pending" : "succeeded",
          2000,
          mode === "tracked" ? "re_tracked" : "re_exact",
        );
        expect(await f.snapshot()).toEqual(before);
        expect(
          (
            await f.db.registration.findMany({
              where: { id: { in: f.order.registrations.map((row) => row.id) } },
            })
          ).map((row) => row.status),
        ).toEqual(["CONFIRMED", "CONFIRMED"]);
        expect(
          await f.db.auditLog.count({
            where: {
              action: "invoice.capture_refund_reconciliation",
              entityId: f.invoice.id,
            },
          }),
        ).toBe(["tracked", "pending"].includes(mode) ? 0 : 1);
        if (mode === "pending") expect(await f.db.auditLog.findUnique({ where: { id: `invoice-capture-refund:${f.paymentId}` } })).toMatchObject({ diff: { refundStatus: "pending" } });
        if (mode === "tracked") {
          expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: "re_tracked" } })).toMatchObject({ status: "SUCCEEDED" });
          expect(await f.db.domainEvent.count({ where: { eventId: f.order.eventId } })).toBe(1);
        }
      },
    );
    it.each(
      [false, true].flatMap((charge) =>
        [false, true].flatMap((reverse) =>
          [false, true].flatMap((full) =>
            ["failed", "canceled"].map((status) => ({
              charge,
              reverse,
              status,
              full,
            })),
          ),
        ),
      ),
    )(
      "successful exact refund survives unrelated $status; charge=$charge reverse=$reverse",
      async ({ charge, reverse, status, full }) => {
        const f = await paidFixture();
        seam.invalidate.mockClear();
        const canonical = charge
          ? {
              id: "ch_exact",
              payment_intent: f.paymentId,
              amount: 2000,
              amount_refunded: full ? 2000 : 1000,
              refunded: full,
            }
          : null;
        if (reverse)
          await refundEvent(
            f,
            status,
            full ? 2000 : 1000,
            "re_foreign",
            canonical,
          );
        await refundEvent(f, "succeeded", 2000, "re_exact", canonical);
        const cancelled = await f.snapshot();
        expect(cancelled.seats.map((row) => row.status)).toEqual([
          "CANCELLED",
          "CANCELLED",
        ]);
        const id = `invoice-capture-refund:${f.paymentId}`;
        const saved = await f.db.auditLog.findUnique({ where: { id } });
        expect(saved).toMatchObject({
          diff: { stripeRefundId: "re_exact", refundStatus: "succeeded" },
        });
        await refundEvent(
          f,
          status,
          full ? 2000 : 1000,
          "re_foreign",
          canonical,
        );
        await refundEvent(
          f,
          status,
          full ? 2000 : 1000,
          "re_foreign",
          canonical,
        );
        expect(await f.snapshot()).toEqual(cancelled);
        expect(await f.db.auditLog.findUnique({ where: { id } })).toEqual(
          saved,
        );
        expect(seam.invalidate).toHaveBeenCalledTimes(1);
      },
    );

    it.each([null, 0, -1, 0.5, Number.MAX_SAFE_INTEGER, 1797249661])(
      "unsafe capture time %s cannot discard sold-out seats or create a refund",
      async (paidAt) => {
        const f = await fixture();
        Object.assign(f.invoice.payments.data[0], {
          status_transitions: { paid_at: paidAt },
        });
        await f.db.ticketType.update({
          where: { id: f.order.registrations[0].ticketTypeId },
          data: { quantity: 0 },
        });
        const before = await f.snapshot();
        await f.deliver();
        await f.deliver();
        expect(await f.snapshot()).toEqual(before);
        expect(seam.refund).not.toHaveBeenCalled();
        expect(
          await f.db.auditLog.count({ where: { entityId: f.invoice.id } }),
        ).toBe(1);
      },
    );
    it("durable capture time supports replay after provider time disappears", async () => {
      const f = await paidFixture(),
        before = await f.snapshot();
      Object.assign(f.invoice.payments.data[0], {
        status_transitions: { paid_at: null },
      });
      await f.deliver();
      await f.deliver();
      expect(await f.snapshot()).toEqual(before);
      expect(
        await f.db.auditLog.count({
          where: { entityId: f.invoice.id, action: "invoice.payment_applied" },
        }),
      ).toBe(1);
      expect(seam.refund).not.toHaveBeenCalled();
    });
    it.each([false, true])(
      "partial refund preserves seats until full canonical evidence; charge=%s",
      async (withCharge) => {
        const f = await paidFixture(),
          before = await f.snapshot();
        const charge = withCharge
          ? {
              id: "ch_exact",
              payment_intent: f.paymentId,
              amount: 2000,
              amount_refunded: 1000,
              refunded: false,
            }
          : null;
        await refundEvent(f, "succeeded", 1000, "re_partial", charge);
        await refundEvent(f, "succeeded", 1000, "re_partial", charge);
        expect(await f.snapshot()).toEqual(before);
        expect(
          await f.db.auditLog.count({
            where: {
              action: "invoice.capture_refund_reconciliation",
              entityId: f.invoice.id,
            },
          }),
        ).toBe(1);
        if (charge) {
          charge.amount_refunded = 2000;
          charge.refunded = true;
        }
        await refundEvent(f, "succeeded", 2000, "re_full", charge);
        expect((await f.snapshot()).seats.map((row) => row.status)).toEqual([
          "CANCELLED",
          "CANCELLED",
        ]);
      },
    );
    it("full charge without a refund ID converges only on its canonical capture and charge", async () => {
      const f = await paidFixture();
      const charge = {
        id: "ch_exact",
        payment_intent: f.paymentId,
        amount: 2000,
        amount_refunded: 2000,
        refunded: true,
      };
      seam.charge.mockResolvedValue(charge);
      const send = () =>
        POST(
          new NextRequest("http://localhost/api/webhooks/stripe", {
            method: "POST",
            headers: { "stripe-signature": "synthetic" },
            body: JSON.stringify({
              id: `evt_${randomUUID()}`,
              type: "charge.refunded",
              data: { object: { id: charge.id } },
            }),
          }),
        );
      const before = await f.snapshot();
      charge.refunded = false;
      await send();
      expect(await f.snapshot()).toEqual(before);
      charge.refunded = true;
      await send();
      await send();
      const id = `invoice-capture-refund:${f.paymentId}`;
      expect(await f.db.auditLog.findUnique({ where: { id } })).toMatchObject({
        diff: { stripeRefundId: null, refundStatus: "succeeded" },
      });
      const cancelled = await f.snapshot();
      await refundEvent(f, "failed", 2000, "re_unrelated", charge);
      await refundEvent(f, "succeeded", 2000, "re_missing_charge");
      await refundEvent(f, "succeeded", 2000, "re_foreign_charge", {
        ...charge,
        id: "ch_foreign",
      });
      expect(await f.db.auditLog.findUnique({ where: { id } })).toMatchObject({
        diff: { stripeRefundId: null },
      });
      await refundEvent(f, "succeeded", 2000, "re_canonical", charge);
      const receipt = await f.db.auditLog.findUnique({ where: { id } });
      expect(receipt).toMatchObject({
        diff: { stripeRefundId: "re_canonical" },
      });
      await refundEvent(f, "succeeded", 2000, "re_canonical", charge);
      expect(await f.db.auditLog.findUnique({ where: { id } })).toEqual(
        receipt,
      );
      expect(await f.snapshot()).toEqual(cancelled);
    });
    it.each([false, true])(
      "group refunds preserve later cancellation and checked-in protection=%s",
      async (checkedIn) => {
        const f = await paidFixture();
        const group = await f.db.groupOrder.create({
          data: {
            requestKey: randomUUID(),
            eventId: f.order.eventId,
            ticketTypeId: f.order.registrations[0].ticketTypeId,
            ticketOrderId: f.order.id,
            purchaserFirstName: "Test",
            purchaserLastName: "Buyer",
            purchaserEmail: "buyer@example.com",
            quantity: 2,
            unitPriceCents: 1000,
            amountCents: 2000,
            paymentMethod: "INVOICE",
            paymentStatus: "PAID",
            status: "ACTIVE",
            claimExpiresAt: now,
          },
        });
        for (const [index, seat] of f.order.registrations.entries()) {
          await f.db.registration.update({
            where: { id: seat.id },
            data: {
              status:
                checkedIn && index === 0 ? "CHECKED_IN" : "GROUP_RESERVED",
            },
          });
          await f.db.groupSeat.create({
            data: { groupOrderId: group.id, registrationId: seat.id },
          });
        }
        await refundEvent(f);
        const seats = await f.db.registration.findMany({
          where: { ticketOrderId: f.order.id },
        });
        expect(seats.filter((row) => row.status === "CANCELLED")).toHaveLength(
          checkedIn ? 1 : 2,
        );
        if (checkedIn)
          expect(
            seats.find((row) => row.id === f.order.registrations[0].id)?.status,
          ).toBe("CHECKED_IN");
        expect(
          await f.db.groupSeat.count({
            where: { groupOrderId: group.id, revokedAt: { not: null } },
          }),
        ).toBe(checkedIn ? 1 : 2);
        expect(
          await f.db.groupOrder.findUnique({ where: { id: group.id } }),
        ).toMatchObject({ status: checkedIn ? "ACTIVE" : "CANCELLED" });
        await f.db.auditLog.create({
          data: {
            actorType: "SYSTEM",
            actorId: "test",
            entityType: "Registration",
            entityId: seats[0].id,
            action: "registration.cancel",
            diff: { previousStatus: "CANCELLED", status: "CANCELLED" },
          },
        });
        const before = await f.snapshot();
        await refundEvent(f, "canceled", 2000, "re_unrelated");
        await refundEvent(f, "failed");
        expect(await f.snapshot()).toEqual(before);
      },
    );
    it.each(["valid", "corrupt", "foreign"])(
      "exact lookup among unrelated audits preserves capture/order isolation: %s",
      async (mode) => {
        const f = await paidFixture(),
          other = await paidFixture();
        const unrelated = await other.snapshot();
        await f.db.auditLog.createMany({
          data: Array.from({ length: 2000 }, (_, index) => ({
            id: `noise:${randomUUID()}:${index}:${f.paymentId}`,
            actorType: "SYSTEM",
            actorId: "test",
            action: "invoice.capture_identity",
            entityType: "StripeCapture",
            entityId: f.paymentId,
            diff: {
              invoiceId: other.invoice.id,
              orderId: other.order.id,
              eventId: other.order.eventId,
              ticketInvoiceId: other.order.invoice!.id,
            },
          })),
        });
        const id = `stripe-invoice-capture:${f.paymentId}`;
        if (mode === "corrupt")
          await f.db.auditLog.update({
            where: { id },
            data: { diff: { invoiceId: "corrupt" } },
          });
        if (mode === "foreign")
          await f.db.auditLog.update({
            where: { id },
            data: {
              diff: {
                invoiceId: f.invoice.id,
                ticketInvoiceId: f.order.invoice!.id,
                orderId: other.order.id,
                eventId: other.order.eventId,
              },
            },
          });
        const shapes: { model: string; operation: string; args: unknown }[] =
          [];
        seam.db = f.db.$extends({
          query: {
            $allModels: {
              $allOperations({ model, operation, args, query }) {
                shapes.push({ model, operation, args });
                return query(args);
              },
            },
          },
        }) as unknown as PrismaClient;
        const before = await f.snapshot();
        const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
        await refundEvent(f);
        const logged = JSON.stringify(warnings.mock.calls);
        expect(logged).not.toContain(f.paymentId);
        expect(logged).not.toContain(f.order.id);
        expect(logged).not.toContain("buyer@example.com");
        expect(shapes).toContainEqual({
          model: "AuditLog",
          operation: "findUnique",
          args: { where: { id } },
        });
        expect(shapes.length).toBeLessThanOrEqual(20);
        expect(JSON.stringify(shapes)).not.toMatch(
          /endsWith|contains|LIKE|findRaw/,
        );
        const auditScans = shapes.filter(
          (row) => row.model === "AuditLog" && row.operation === "findMany",
        );
        expect(auditScans).toHaveLength(1);
        expect(auditScans[0].args).toMatchObject({
          where: {
            entityType: "Registration",
            AND: [
              { diff: { path: ["stripeEventId"], equals: expect.any(String) } },
            ],
          },
        });
        if (mode === "valid")
          expect((await f.snapshot()).seats.map((row) => row.status)).toEqual([
            "CANCELLED",
            "CANCELLED",
          ]);
        else expect(await f.snapshot()).toEqual(before);
        expect(await other.snapshot()).toEqual(unrelated);
      },
    );
    it.each([false, true])(
      "ordinary checkout retains indexed PaymentIntent lookup; flag=%s",
      async (enabled) => {
        const f = await paidFixture();
        await f.db.registration.updateMany({
          where: { ticketOrderId: f.order.id },
          data: { ticketOrderId: null },
        });
        const paymentId = `pi_checkout_${randomUUID().replaceAll("-", "")}`;
        await f.db.registration.updateMany({
          where: { id: { in: f.order.registrations.map((row) => row.id) } },
          data: { stripePaymentId: paymentId },
        });
        vi.stubEnv(
          "STRIPE_INVOICE_DUE_DATE_HOLDS",
          enabled ? "true" : undefined,
        );
        const find = vi.spyOn(f.db.registration, "findMany");
        await refundEvent(
          { ...f, paymentId },
          "succeeded",
          2000,
          "re_checkout",
          {
            id: "ch_checkout",
            payment_intent: paymentId,
            amount: 2000,
            amount_refunded: 2000,
            refunded: true,
          },
        );
        expect(find).toHaveBeenCalledWith(
          expect.objectContaining({ where: { stripePaymentId: paymentId } }),
        );
        expect(
          (
            await f.db.registration.findMany({
              where: { stripePaymentId: paymentId },
            })
          ).map((row) => row.status),
        ).toEqual(["CANCELLED", "CANCELLED"]);
      },
    );
    it.each([false, true])("provider and transaction queries stay outside each other's boundary; historical=%s", async (historical) => {
      const f = await fixture();
      Object.assign(f.invoice.payments.data[0], {
        status_transitions: { paid_at: now.getTime() / 1000 },
      });
      let inTransaction = false;
      const client = f.db;
      seam.db = new Proxy(client, {
        get(target, property) {
          if (property === "$transaction")
            return async (
              callback: (tx: unknown) => unknown,
              options: unknown,
            ) =>
              target.$transaction(async (tx) => {
                inTransaction = true;
                const providerCalls = () => [seam.invoice, seam.invoicePayments, seam.intent, seam.charge, seam.readRefund, seam.refund, seam.dispute].map(mock => mock.mock.calls.length), beforeCalls = providerCalls();
                try {
                  return await callback(tx);
                } finally {
                  inTransaction = false;
                  expect(providerCalls()).toEqual(beforeCalls);
                }
              }, options as never);
          if (inTransaction) throw new Error("Root query inside transaction");
          return Reflect.get(target, property);
        },
      });
      seam.invoice.mockImplementation(async () => {
        expect(inTransaction).toBe(false);
        return structuredClone(f.invoice);
      });
      seam.intent.mockImplementation(async () => {
        expect(inTransaction).toBe(false);
        return {
          id: f.paymentId,
          status: "succeeded",
          amount: 2000,
          amount_received: 2000,
          latest_charge: "ch_exact",
          currency: "usd",
        };
      });
      seam.charge.mockImplementation(async () => {
        expect(inTransaction).toBe(false);
        return { id: "ch_exact", payment_intent: f.paymentId, amount: 2000, currency: "usd", amount_refunded: 0, refunded: false };
      });
      if (historical) vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", undefined);
      await f.deliver();
      await f.deliver();
      expect(seam.charge).toHaveBeenCalledTimes(historical ? 0 : 2);
      expect(seam.invoice).toHaveBeenCalledTimes(2);
      expect(seam.intent).toHaveBeenCalledTimes(2);
      expect((await f.snapshot()).seats.map((row) => row.status)).toEqual([
        "CONFIRMED",
        "CONFIRMED",
      ]);
      vi.stubEnv("STRIPE_INVOICE_DUE_DATE_HOLDS", "true");
      if (!historical) { f.invoice.amount_paid = 1999; await f.deliver(); }
      await refundEvent(f);
      if (!historical) {
        expect((await f.snapshot()).seats.every(row => row.status === "CONFIRMED")).toBe(true);
        f.invoice.amount_paid = 2000;
        expect((await f.deliver()).status).toBe(200);
        expect((await f.snapshot()).seats.every(row => row.status === "CANCELLED")).toBe(true);
      }
      await refundEvent(f);
      expect(seam.readRefund).toHaveBeenCalledTimes(2);
      expect(seam.refund).not.toHaveBeenCalled();
      expect((await f.snapshot()).seats.map((row) => row.status)).toEqual([
        "CANCELLED",
        "CANCELLED",
      ]);
    });
    it.each(["amountCents", "currency", "eventId"])(
      "local %s drift during provider retrieval fails closed",
      async (field) => {
        const f = await fixture();
        Object.assign(f.invoice.payments.data[0], {
          status_transitions: { paid_at: now.getTime() / 1000 },
        });
        const foreign = await fixture();
        seam.invoice.mockResolvedValue(f.invoice);
        seam.intent.mockImplementation(async () => {
          await f.db.ticketOrder.update({
            where: { id: f.order.id },
            data: {
              [field]:
                field === "amountCents"
                  ? 1999
                  : field === "currency"
                    ? "eur"
                    : foreign.order.eventId,
            },
          });
          return {
            id: f.paymentId,
            status: "succeeded",
            amount: 2000,
            amount_received: 2000,
            latest_charge: "ch_exact",
            currency: "usd",
          };
        });
        const before = await f.db.registration.findMany({
          where: { ticketOrderId: f.order.id },
        });
        const unrelated = await foreign.snapshot();
        await f.deliver();
        await f.deliver();
        expect(
          await f.db.registration.findMany({
            where: { ticketOrderId: f.order.id },
          }),
        ).toEqual(before);
        expect(await foreign.snapshot()).toEqual(unrelated);
        expect(
          await f.db.auditLog.count({
            where: {
              entityId: f.invoice.id,
              action: "invoice.payment_reconciliation",
            },
          }),
        ).toBe(1);
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each([
      ["full-first", false, 2000], ["full-after-missing-time", true, 2000],
      ["partial-first", false, 1000], ["partial-after-missing-time", true, 1000],
    ] as const)("refund ordering %s blocks settlement and is isolated", async (_mode, missingTime, amount) => {
      const other = await paidFixture(), unrelated = await other.snapshot();
      const f = await fixture();
      if (missingTime) await f.deliver();
      const before = await f.snapshot();
      await refundEvent(f, "succeeded", amount);
      await refundEvent(f, "succeeded", amount);
      Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: now.getTime() / 1000 } });
      await f.deliver();
      const blocked = await f.snapshot();
      expect(blocked).toEqual(before);
      await f.deliver();
      expect(await f.snapshot()).toEqual(blocked);
      expect(await other.snapshot()).toEqual(unrelated);
      const rows = await f.db.auditLog.findMany({ where: { id: `invoice-capture-refund:${f.paymentId}` } });
      expect(rows).toHaveLength(1);
      expect(rows[0].diff).toMatchObject({ stripeRefundId: "re_exact", amountCents: amount, paymentIntentId: f.paymentId, refundStatus: "succeeded" });
      expect(JSON.stringify(rows)).not.toContain("buyer@example.com");
      expect(seam.refund).not.toHaveBeenCalled();
    });
    it.each(["succeeded", "failed", "canceled", "pending", "foreign"])("rejected invoice tracked refund %s completes once without seat changes", async (status) => {
      const f = await fixture();
      Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: now.getTime() / 1000 } });
      await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: "CANCELLED" } });
      const trackedId = `re_tracked_${randomUUID()}`;
      seam.refund.mockResolvedValue({ id: trackedId, status: "pending" });
      seam.readRefund.mockResolvedValue({ id: trackedId, status: "pending" });
      await f.deliver();
      const before = await f.snapshot();
      const where = { stripeRefundId: trackedId };
      expect(await f.db.pendingRefund.findUnique({ where })).toMatchObject({ status: "PENDING", paymentIntentId: f.paymentId });
      const target = status === "foreign" ? { ...f, paymentId: "pi_foreign" } : f;
      await refundEvent(target, status === "foreign" ? "succeeded" : status, 2000, where.stripeRefundId);
      const terminal = await f.db.pendingRefund.findUnique({ where });
      expect(terminal?.status).toBe(status === "succeeded" ? "SUCCEEDED" : ["failed", "canceled"].includes(status) ? "FAILED" : "PENDING");
      const feed = await f.db.domainEvent.findMany({ where: { eventId: f.order.eventId } });
      expect(feed.filter(row => (row.payload as Record<string, unknown>).stripeRefundId === where.stripeRefundId)).toHaveLength(["pending", "foreign"].includes(status) ? 0 : 1);
      await refundEvent(target, status === "foreign" ? "succeeded" : status, 2000, where.stripeRefundId);
      expect(await f.db.pendingRefund.findUnique({ where })).toEqual(terminal);
      expect(await f.db.domainEvent.findMany({ where: { eventId: f.order.eventId } })).toEqual(feed);
      expect(await f.snapshot()).toEqual(before);
      expect(before.seats.every(row => row.status === "CANCELLED")).toBe(true);
      expect(seam.refund).toHaveBeenCalledTimes(1);
    });
    it.each(["failed", "canceled"])("exact %s refund cannot be upgraded by a full charge aggregate", async (status) => {
      const f = await paidFixture();
      const charge = { id: "ch_exact", payment_intent: f.paymentId, amount: 2000, currency: "usd", amount_refunded: 2000, refunded: true,
        refunds: { data: [{ id: "re_failed_newest", payment_intent: f.paymentId, charge: "ch_exact", amount: 2000, status }] } };
      seam.charge.mockResolvedValue(charge);
      const send = () => POST(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "synthetic" },
        body: JSON.stringify({ id: `evt_${randomUUID()}`, type: "charge.refunded", data: { object: { id: charge.id } } }) }));
      expect((await send()).status).toBe(200);
      const saved = await f.snapshot();
      expect(saved.seats.map(row => row.status)).toEqual(["CONFIRMED", "CONFIRMED"]);
      const where = { id: `invoice-capture-refund:${f.paymentId}` };
      const receipt = await f.db.auditLog.findUnique({ where });
      expect(receipt).toMatchObject({ diff: { refundStatus: status, stripeRefundId: "re_failed_newest", stripeChargeId: charge.id } });
      await refundEvent(f, status, 2000, "re_failed_newest", charge);
      await send();
      expect(await f.snapshot()).toEqual(saved);
      expect(await f.db.auditLog.findUnique({ where })).toEqual(receipt);
      expect(seam.refund).not.toHaveBeenCalled();
    });
    it.each(["owner", "amount", "currency", "missing-time", "corrupt-time", "foreign-receipt"])(
      "stored timestamp cannot reconcile invalid %s evidence", async (mode) => {
        const f = await paidFixture(), before = await f.snapshot();
        f.invoice.amount_paid = 1999;
        await f.deliver();
        f.invoice.amount_paid = 2000;
        Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: null } });
        const id = `stripe-invoice-reconciliation:${f.invoice.id}:${f.paymentId}`;
        const row = await f.db.auditLog.findUniqueOrThrow({ where: { id } });
        const diff = { ...(row.diff as Record<string, string | number>) };
        if (mode === "owner") diff.orderId = "foreign";
        if (mode === "amount") diff.amountCents = 1999;
        if (mode === "currency") diff.currency = "eur";
        if (mode === "missing-time") delete diff.capturedAt;
        if (mode === "corrupt-time") diff.capturedAt = "invalid";
        await f.db.auditLog.update({ where: { id }, data: { diff, ...(mode === "foreign-receipt" ? { entityId: "foreign" } : {}) } });
        await f.deliver();
        await refundEvent(f);
        await f.deliver();
        expect(await f.snapshot()).toEqual(before);
        expect(await f.db.auditLog.findUnique({ where: { id } })).toMatchObject({ diff: { disposition: "manual_review" } });
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each(["provider-full", "provider-partial", "provider-pending", "corrupt-record", "foreign-charge", "currency", "amount", "refunded-false", "failed-partial", "cancelled", "checked-in"])(
      "production charge state %s preserves settlement boundaries", async (mode) => {
        const beforeSettlement = mode.startsWith("provider") || mode === "corrupt-record";
        const f = beforeSettlement ? await fixture() : await paidFixture();
        Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: now.getTime() / 1000 } });
        if (["cancelled", "checked-in"].includes(mode)) await f.db.registration.updateMany({
          where: { ticketOrderId: f.order.id }, data: { status: mode === "cancelled" ? "CANCELLED" : "CHECKED_IN" },
        });
        if (mode === "corrupt-record") {
          await refundEvent(f);
          await f.db.auditLog.update({ where: { id: `invoice-capture-refund:${f.paymentId}` }, data: { diff: { refundStatus: "succeeded" } } });
        }
        const before = await f.snapshot();
        const charge = { id: mode === "foreign-charge" ? "ch_foreign" : "ch_exact", payment_intent: f.paymentId,
          currency: mode === "currency" ? "eur" : "usd", amount: mode === "amount" ? 1999 : 2000,
          amount_refunded: ["provider-partial", "failed-partial"].includes(mode) ? 1000 : mode === "provider-pending" ? 0 : 2000,
          refunded: !["provider-partial", "provider-pending", "refunded-false", "failed-partial"].includes(mode),
          refunds: { data: [{ id: "re_control", payment_intent: f.paymentId, charge: "ch_exact", amount: 2000,
            status: mode === "provider-pending" ? "pending" : "failed" }] } };
        seam.charge.mockResolvedValue(charge);
        const deliver = () => beforeSettlement ? f.deliver() : refundEvent(f, "failed", 2000, "re_control", charge);
        expect((await deliver()).status).toBe(200);
        await deliver();
        if (["failed-partial", "refunded-false"].includes(mode)) expect(await f.db.auditLog.count({
          where: { action: "invoice.capture_refund_reconciliation", entityId: f.invoice.id },
        })).toBe(1);
        expect(await f.snapshot()).toEqual(before);
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it.each([false, true].flatMap(group => ["clean", "currency-drift", "still-marked", "partial", "pending", "failed", "canceled", "CHECKED_IN", "DISPUTED", "CANCELLED", "owner", "event", "payment", "foreign-refund", "refund-currency", "refund-charge", "tracked", "rollback"].map(mode => ({ group, mode })) ))(
      "retained refund settles without redelivery: group=$group / $mode", async ({ group, mode }) => {
        const f = await rolloutFixture(group, false), refundId = `re_${randomUUID()}`;
        const protectedStatus = ["CHECKED_IN", "DISPUTED", "CANCELLED"].includes(mode);
        if (protectedStatus) await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { status: mode as "CHECKED_IN" | "DISPUTED" | "CANCELLED" } });
        const before = await f.snapshot(), receipt = { id: `stripe-invoice-reconciliation:${f.invoice.id}:${f.paymentId}` };
        f.invoice.amount_paid = mode === "currency-drift" ? 2000 : 1999;
        if (mode === "currency-drift") f.invoice.currency = "eur";
        expect((await f.deliver()).status).toBe(200);
        expect(await f.db.auditLog.findUnique({ where: receipt })).toMatchObject({ diff: { disposition: "manual_review" } });
        const status = ["pending", "failed", "canceled"].includes(mode) ? mode : "succeeded";
        expect((await refundEvent(f, status, mode === "partial" ? 1000 : 2000, refundId)).status).toBe(200);
        expect(await f.db.auditLog.findUnique({ where: { id: `invoice-capture-refund:${f.paymentId}` } })).toMatchObject({ diff: { refundStatus: status } });
        expect((await f.deliver()).status).toBe(200);
        expect(await f.snapshot()).toEqual(before);
        if (mode !== "still-marked") { f.invoice.amount_paid = 2000; f.invoice.currency = "usd"; }
        if (mode === "owner") await f.db.auditLog.update({ where: { id: `stripe-invoice-capture:${f.paymentId}` }, data: { entityId: "foreign" } });
        if (mode === "event") await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { eventId: (await f.db.event.create({ data: { name: "Foreign", slug: randomUUID(), startDate: now, endDate: now } })).id } });
        if (mode === "payment") await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: "pi_foreign" } });
        if (mode === "foreign-refund") await f.db.auditLog.update({ where: { id: `invoice-capture-refund:${f.paymentId}` }, data: { entityId: "pi_foreign" } });
        if (["refund-currency", "refund-charge"].includes(mode)) {
          const where = { id: `invoice-capture-refund:${f.paymentId}` }, row = await f.db.auditLog.findUniqueOrThrow({ where });
          await f.db.auditLog.update({ where, data: { diff: { ...(row.diff as Record<string, string>), [mode === "refund-currency" ? "currency" : "stripeChargeId"]: mode === "refund-currency" ? "eur" : "ch_foreign" } } });
        }
        if (mode === "tracked") await f.db.pendingRefund.create({ data: { stripeRefundId: refundId, paymentIntentId: f.paymentId, status: "PENDING", subjectKind: "REGISTRATION", subjectId: f.order.registrations[0].id, eventId: f.order.eventId } });
        const blocked = ["still-marked", "partial", "pending", "failed", "canceled", "owner", "event", "payment", "foreign-refund", "refund-currency", "refund-charge", "tracked"].includes(mode);
        const expected = (await f.snapshot()).seats.map(row => blocked || !["CONFIRMED", "GROUP_RESERVED"].includes(row.status) ? row.status : "CANCELLED");
        const transaction = f.db.$transaction.bind(f.db);
        const calls = vi.spyOn(f.db, "$transaction");
        if (mode === "rollback") calls.mockImplementationOnce(((callback: (tx: unknown) => Promise<unknown>, options: unknown) => transaction(async tx => { await callback(tx); throw new Error("Injected settlement rollback"); }, options as never)) as unknown as typeof f.db.$transaction);
        expect((await f.deliver()).status).toBe(mode === "rollback" ? 500 : 200);
        if (mode === "rollback") {
          expect(await f.snapshot()).toEqual(before);
          expect(await f.db.auditLog.findUnique({ where: receipt })).toMatchObject({ diff: { disposition: "manual_review" } });
          expect(await f.db.auditLog.count({ where: { action: "registration.external_refund", entityId: { in: before.seats.map(row => row.id) } } })).toBe(0);
          expect((await f.deliver()).status).toBe(200);
        }
        expect(calls.mock.calls.every(([, options]) => (options as { isolationLevel?: string })?.isolationLevel === "Serializable")).toBe(true);
        expect((await f.snapshot()).seats.map(row => row.status)).toEqual(expected);
        const audits = await f.db.auditLog.findMany({ where: { action: "registration.external_refund", entityId: { in: before.seats.map(row => row.id) } } });
        expect(audits).toHaveLength(blocked ? 0 : before.seats.filter(row => ["CONFIRMED", "GROUP_RESERVED"].includes(row.status)).length);
        const seats = await f.db.groupSeat.findMany({ where: { registrationId: { in: before.seats.map(row => row.id) } } });
        expect(seats.filter(row => row.revokedAt)).toHaveLength(group ? audits.length : 0);
        if (group) expect(await f.db.groupOrder.findUnique({ where: { ticketOrderId: f.order.id } })).toMatchObject({ status: expected.every(status => status === "CANCELLED") ? "CANCELLED" : "ACTIVE" });
        const terminal = await f.snapshot();
        await f.deliver();
        await refundEvent(f, "pending", mode === "partial" ? 1000 : 2000, refundId);
        await f.deliver();
        expect(await f.snapshot()).toEqual(terminal);
        expect(await f.db.auditLog.findMany({ where: { action: "registration.external_refund", entityId: { in: before.seats.map(row => row.id) } } })).toEqual(audits);
        expect(await f.db.groupSeat.findMany({ where: { registrationId: { in: before.seats.map(row => row.id) } } })).toEqual(seats);
        expect(seam.refund).not.toHaveBeenCalled();
      },
    );
    it("post-settlement drift requires review before refunds can use a receipt", async () => {
      const f = await paidFixture(),
        before = await f.snapshot();
      f.invoice.amount_paid = 1999;
      await f.deliver();
      await f.deliver();
      await refundEvent(f);
      expect(await f.snapshot()).toEqual(before);
      f.invoice.amount_paid = 2000;
      Object.assign(f.invoice.payments.data[0], { status_transitions: { paid_at: null } });
      await f.deliver();
      expect((await f.snapshot()).seats.map((row) => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
      await refundEvent(f);
      expect((await f.snapshot()).seats.map((row) => row.status)).toEqual([
        "CANCELLED",
        "CANCELLED",
      ]);
    });
  },
  { runChild: recordedPostgres },
);
