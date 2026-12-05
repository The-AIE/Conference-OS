/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Assemble revenue actuals, plan, targets, and net expenses from the same definitions used by the
 * Budget tab.
 */

import { prisma } from "@/lib/db";
import { z } from "zod";
import {
  buildRevenueDashboard,
  paidOrderCashAsOfWhere,
  singleRegistrationCashAsOfWhere,
  ticketTypeStreamKey,
  SPONSORSHIP_STREAM_KEY,
  TICKETS_STREAM_KEY,
  type RevenueDashboard,
} from "@/lib/revenue-dashboard-core";
import {
  getExpenseBoard,
  getSponsorshipRevenue,
  getTicketRevenue,
} from "@/lib/services/expenses";

// ─── Targets ──────────────────────────────────────────────

const revenueTargetInputSchema = z.object({
  streamKey: z
    .string()
    .min(1)
    .max(120)
    .regex(/^(sponsorship|tickets|ticket-type:[A-Za-z0-9_-]+)$/),
  targetCents: z.number().int().min(0).max(10_000_000_000),
});

export async function setRevenueTarget(
  eventId: string,
  streamKey: string,
  targetCents: number,
  byUserId?: string
) {
  const data = revenueTargetInputSchema.parse({ streamKey, targetCents });
  return prisma.revenueTarget.upsert({
    where: { eventId_streamKey: { eventId, streamKey: data.streamKey } },
    create: { eventId, ...data, updatedBy: byUserId ?? null },
    update: { targetCents: data.targetCents, updatedBy: byUserId ?? null },
  });
}

// ─── Dashboard assembly ───────────────────────────────────

/**
 * Group collected revenue from paid individual registrations and paid group orders by ticket type,
 * then expose invoice revenue without a per-type amount as an Other / invoiced residual against the
 * event total. Apply as-of cutoffs using group paidAt and the documented individual-registration
 * createdAt proxy because Registration has no paidAt.
 */
async function getTicketTypeActuals(
  eventId: string,
  asOf?: Date
): Promise<Map<string, number>> {
  const [singles, groups] = await Promise.all([
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { not: "CANCELLED" },
        stripePaymentId: { not: null },
        ticketOrderId: null,
        paidAmountCents: { not: null },
        ...singleRegistrationCashAsOfWhere(asOf),
      },
      _sum: { paidAmountCents: true },
    }),
    prisma.groupOrder.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        paymentStatus: "PAID",
        ticketOrderId: null,
        ...paidOrderCashAsOfWhere(asOf),
      },
      _sum: { amountCents: true },
    }),
  ]);
  const totals = new Map<string, number>();
  for (const row of singles) {
    totals.set(row.ticketTypeId, row._sum.paidAmountCents ?? 0);
  }
  for (const row of groups) {
    totals.set(
      row.ticketTypeId,
      (totals.get(row.ticketTypeId) ?? 0) + (row._sum.amountCents ?? 0)
    );
  }
  return totals;
}

/**
 * Assemble the dashboard. When asOf is set, collected ticket revenue is cut
 * off at cash-collected dates (order paidAt; single-registration createdAt
 * proxy — see revenue-dashboard-core helpers); sponsorship pipeline and
 * expense budgets are always current-state.
 */
export async function getRevenueDashboard(
  eventId: string,
  asOf?: Date
): Promise<RevenueDashboard> {
  const [sponsorship, tickets, board, types, typeActuals, targets] =
    await Promise.all([
      getSponsorshipRevenue(eventId),
      getTicketRevenue(eventId, asOf),
      getExpenseBoard(eventId),
      prisma.ticketType.findMany({
        where: { eventId, isScholarship: false, isComped: false },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, price: true, quantity: true },
      }),
      getTicketTypeActuals(eventId, asOf),
      prisma.revenueTarget.findMany({ where: { eventId } }),
    ]);

  const targetByKey = new Map(targets.map((t) => [t.streamKey, t.targetCents]));

  return buildRevenueDashboard({
    sponsorship: {
      ...sponsorship,
      targetCents: targetByKey.get(SPONSORSHIP_STREAM_KEY) ?? null,
    },
    tickets: {
      ...tickets,
      targetCents: targetByKey.get(TICKETS_STREAM_KEY) ?? null,
    },
    ticketTypes: types.map((type) => ({
      ticketTypeId: type.id,
      label: type.name,
      planCents: Math.max(0, type.price) * Math.max(0, type.quantity),
      actualCents: typeActuals.get(type.id) ?? 0,
      targetCents: targetByKey.get(ticketTypeStreamKey(type.id)) ?? null,
    })),
    expenses: {
      budgetedCents: board.summary.totals.budgetedCents,
      actualCents: board.summary.totals.actualCents,
    },
  });
}
