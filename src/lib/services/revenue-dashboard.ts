/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Revenue dashboard service (issue #243): assembles actual vs plan vs
 * target across sponsorship + ticketing, net of expenses. Pure math lives
 * in src/lib/revenue-dashboard-core.ts. Plan/actual definitions are shared
 * with the Budget tab (src/lib/services/expenses.ts) so the two pages
 * always agree; only the organizer targets persist here.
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

export const revenueTargetInputSchema = z.object({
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
 * Per-ticket-type collected revenue: paid single registrations grouped by
 * type + paid group orders grouped by type. Order-level invoice revenue has
 * no per-type amount; the core layer surfaces it as an "Other / invoiced"
 * residual against the event-level total from getTicketRevenue.
 *
 * As-of uses cash-collected dates: paidAt on group orders; createdAt proxy
 * on single registrations (no Registration.paidAt — see #262 helpers).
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
