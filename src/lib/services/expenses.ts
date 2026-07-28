/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Expense tracker + P&L service layer (issue #242). Every write for the
 * organizer budget spreadsheet flows through here — server actions call
 * these, never route-level prisma. Pure math lives in
 * src/lib/expenses-core.ts so the UI and tests share one implementation.
 */

import { prisma } from "@/lib/db";
import { z } from "zod";
import {
  computeExpenseSummary,
  computePnl,
  type ExpenseCategoryWithItems,
  type ExpenseSummary,
  type PnlStatement,
} from "@/lib/expenses-core";
import {
  paidOrderCashAsOfWhere,
  singleRegistrationCashAsOfWhere,
} from "@/lib/revenue-dashboard-core";
import { getSponsorshipInventory } from "@/lib/services/sponsorship";

// ─── Zod schemas ──────────────────────────────────────────

export const expenseCategoryInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2000).optional().nullable(),
  displayOrder: z.number().int().default(0),
});

export const expenseItemInputSchema = z.object({
  description: z.string().trim().min(1).max(200),
  vendor: z.string().max(120).optional().nullable(),
  /** Optional link to structured Vendor (#362). Null clears the link. */
  vendorId: z.string().min(1).max(64).nullable().optional(),
  budgetedCents: z.number().int().min(0).max(1_000_000_000).default(0),
  actualCents: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  paid: z.boolean().default(false),
  incurredOn: z.coerce.date().nullable().optional(),
  notes: z.string().max(2000).optional().nullable(),
  displayOrder: z.number().int().default(0),
});

export type ExpenseCategoryInput = z.infer<typeof expenseCategoryInputSchema>;
export type ExpenseItemInput = z.infer<typeof expenseItemInputSchema>;

// ─── Category CRUD ────────────────────────────────────────

export async function createExpenseCategory(
  eventId: string,
  input: ExpenseCategoryInput
) {
  const data = expenseCategoryInputSchema.parse(input);
  return prisma.expenseCategory.create({ data: { ...data, eventId } });
}

export async function updateExpenseCategory(
  categoryId: string,
  input: Partial<ExpenseCategoryInput>
) {
  const data = expenseCategoryInputSchema.partial().parse(input);
  return prisma.expenseCategory.update({ where: { id: categoryId }, data });
}

export async function deleteExpenseCategory(categoryId: string) {
  return prisma.expenseCategory.delete({ where: { id: categoryId } });
}

// ─── Line-item CRUD ───────────────────────────────────────

export async function createExpenseItem(
  categoryId: string,
  input: ExpenseItemInput
) {
  const data = expenseItemInputSchema.parse(input);
  return prisma.expenseItem.create({ data: { ...data, categoryId } });
}

export async function updateExpenseItem(
  itemId: string,
  input: Partial<ExpenseItemInput>
) {
  const data = expenseItemInputSchema.partial().parse(input);
  return prisma.expenseItem.update({ where: { id: itemId }, data });
}

export async function deleteExpenseItem(itemId: string) {
  return prisma.expenseItem.delete({ where: { id: itemId } });
}

// ─── Board + summary ──────────────────────────────────────

export async function getExpenseBoard(eventId: string): Promise<{
  categories: ExpenseCategoryWithItems[];
  summary: ExpenseSummary;
}> {
  const categories = await prisma.expenseCategory.findMany({
    where: { eventId },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    include: {
      items: {
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        include: {
          vendorRecord: {
            select: {
              id: true,
              name: true,
              contactName: true,
              contactEmail: true,
              contactPhone: true,
              website: true,
              quoteAmountCents: true,
              quoteReference: true,
              quoteUrl: true,
            },
          },
        },
      },
    },
  });
  return { categories, summary: computeExpenseSummary(categories) };
}

// ─── Revenue pulls for the P&L ────────────────────────────

/**
 * Sponsorship revenue. Plan = organizer inventory commitments (the tracker
 * from #241). Actual = signed sponsors marked paid (tier price + their paid
 * add-on purchases).
 */
export async function getSponsorshipRevenue(eventId: string) {
  const [inventory, paidSponsors, paidAddOns, pipelineDeals] =
    await Promise.all([
      getSponsorshipInventory(eventId),
      prisma.eventSponsor.findMany({
        where: { eventId, paid: true },
        select: { tier: { select: { price: true, kind: true } } },
      }),
      prisma.eventSponsorAddOn.findMany({
        where: { paid: true, eventSponsor: { eventId } },
        select: { addOn: { select: { price: true } } },
      }),
      // #876: open-deal amounts feed plan vs RevenueTarget. Exclude paid
      // (already in actuals) and LOST so plan is not double-counted / inflated.
      prisma.eventSponsor.findMany({
        where: {
          eventId,
          paid: false,
          pipelineAmountCents: { not: null, gt: 0 },
          OR: [
            { pipelineStage: null },
            {
              pipelineStage: {
                in: [
                  "LEAD",
                  "PROSPECT",
                  "QUALIFIED",
                  "PROPOSAL",
                  "COMMITTED",
                ],
              },
            },
          ],
        },
        select: { pipelineAmountCents: true },
      }),
    ]);
  const actualCents =
    paidSponsors.reduce(
      (sum, s) => sum + (s.tier.kind === "LEVEL" ? s.tier.price : 0),
      0
    ) + paidAddOns.reduce((sum, p) => sum + p.addOn.price, 0);
  const openPipelineAmountCents = pipelineDeals.reduce(
    (sum, d) => sum + (d.pipelineAmountCents ?? 0),
    0
  );
  // Inventory commitments remain the default plan; explicit deal amounts raise
  // the forecast when organizers model pipeline above inventory.
  const planCents = Math.max(
    inventory.kpis.totalCommittedRevenue,
    openPipelineAmountCents
  );
  return { planCents, actualCents };
}

/**
 * Ticket revenue. Plan = price × quantity across sellable (non-scholarship,
 * non-comped) ticket types. Actual = collected: paid single registrations
 * (immutable Stripe-confirmed paidAmountCents), paid ticket orders
 * (invoiced/corporate), and paid group orders not yet linked to an order —
 * mirroring the amount semantics in src/lib/ticketing-data.ts without
 * double-counting order-linked registrations. Optional asOf cuts collected
 * revenue off at cash-collected dates (see singleRegistrationCashAsOfWhere /
 * paidOrderCashAsOfWhere in revenue-dashboard-core); plan is always
 * current-state.
 */
export async function getTicketRevenue(eventId: string, asOf?: Date) {
  const [types, singles, orders, groupOrders] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId, isScholarship: false, isComped: false },
      select: { price: true, quantity: true },
    }),
    prisma.registration.aggregate({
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
    prisma.ticketOrder.aggregate({
      where: {
        eventId,
        paymentStatus: "PAID",
        ...paidOrderCashAsOfWhere(asOf),
      },
      _sum: { amountCents: true },
    }),
    prisma.groupOrder.aggregate({
      where: {
        eventId,
        paymentStatus: "PAID",
        ticketOrderId: null,
        ...paidOrderCashAsOfWhere(asOf),
      },
      _sum: { amountCents: true },
    }),
  ]);
  const planCents = types.reduce(
    (sum, t) => sum + Math.max(0, t.price) * Math.max(0, t.quantity),
    0
  );
  const actualCents =
    (singles._sum.paidAmountCents ?? 0) +
    (orders._sum.amountCents ?? 0) +
    (groupOrders._sum.amountCents ?? 0);
  return { planCents, actualCents };
}

/** Combined P&L: sponsorship + tickets − expenses, plan vs actual. */
export async function getEventPnl(eventId: string): Promise<PnlStatement> {
  const [sponsorship, tickets, board] = await Promise.all([
    getSponsorshipRevenue(eventId),
    getTicketRevenue(eventId),
    getExpenseBoard(eventId),
  ]);
  return computePnl({
    sponsorship,
    tickets,
    expenses: {
      budgetedCents: board.summary.totals.budgetedCents,
      actualCents: board.summary.totals.actualCents,
    },
  });
}
