/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { finalize, QUERY_LIMIT, usd } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import type { ReportRow } from "../types";

/**
 * Lower-bound forgone revenue for a completed use of a discount code,
 * mirrored from ticketing-data discount math (percent or fixed amount).
 */
function forgoneLowerBoundCents(
  recordedAmountCents: number | null,
  discountPercent: number | null,
  discountAmount: number | null,
  isScholarship: boolean
): number {
  if (recordedAmountCents == null || isScholarship) return 0;
  if (discountPercent != null && discountPercent > 0 && discountPercent < 100) {
    return Math.ceil(
      (recordedAmountCents * discountPercent) / (100 - discountPercent)
    );
  }
  if (
    discountAmount != null &&
    discountAmount > 0 &&
    recordedAmountCents > 0
  ) {
    return discountAmount;
  }
  return 0;
}

function recordedPaidCents(reg: {
  isScholarship: boolean;
  paidAmountCents: number | null;
  stripePaymentId: string | null;
  ticketOrder: { paymentStatus: string; amountCents: number } | null;
  groupSeat: {
    groupOrder: {
      paymentStatus: string;
      unitPriceCents: number;
    } | null;
  } | null;
}): number | null {
  if (reg.isScholarship) return 0;
  const go = reg.groupSeat?.groupOrder;
  if (go && go.paymentStatus === "PAID") return go.unitPriceCents;
  if (reg.ticketOrder && reg.ticketOrder.paymentStatus === "PAID") {
    return reg.ticketOrder.amountCents;
  }
  if (reg.stripePaymentId != null) return reg.paidAmountCents;
  return null;
}

const runner: ReportRunner = async ({ eventId, filters }) => {
  const sponsorCompRegs = await prisma.sponsorCompTicket.findMany({
    where: {
      eventId,
      status: "CLAIMED",
      claimedByRegistrationId: { not: null },
    },
    select: { claimedByRegistrationId: true },
  });
  const excludeIds = sponsorCompRegs
    .map((r) => r.claimedByRegistrationId)
    .filter((id): id is string => Boolean(id));

  const [
    tickets,
    soldGrouped,
    singlesCollected,
    groupOrders,
    paidOrders,
    discountCodes,
    discountedRegs,
    cancelledPaid,
    compRegs,
  ] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: [{ price: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        name: true,
        price: true,
        isScholarship: true,
        isComped: true,
      },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
      },
      _count: { _all: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { not: "CANCELLED" },
        stripePaymentId: { not: null },
        ticketOrderId: null,
        paidAmountCents: { not: null },
      },
      _sum: { paidAmountCents: true },
      _count: { _all: true },
    }),
    prisma.groupOrder.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        paymentStatus: "PAID",
        ticketOrderId: null,
      },
      _sum: { amountCents: true },
      _count: { _all: true },
    }),
    prisma.ticketOrder.aggregate({
      where: { eventId, paymentStatus: "PAID" },
      _sum: { amountCents: true },
      _count: { _all: true },
    }),
    prisma.discountCode.findMany({
      where: { eventId },
      orderBy: [{ code: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: {
        id: true,
        code: true,
        discountPercent: true,
        discountAmount: true,
        isScholarship: true,
        uses: true,
      },
    }),
    prisma.registration.findMany({
      where: {
        eventId,
        discountCodeId: { not: null },
        status: { in: ["GROUP_RESERVED", "CONFIRMED", "CHECKED_IN"] },
      },
      take: QUERY_LIMIT,
      select: {
        id: true,
        discountCodeId: true,
        isScholarship: true,
        paidAmountCents: true,
        stripePaymentId: true,
        ticketOrder: {
          select: { paymentStatus: true, amountCents: true },
        },
        groupSeat: {
          select: {
            groupOrder: {
              select: { paymentStatus: true, unitPriceCents: true },
            },
          },
        },
      },
    }),
    prisma.registration.findMany({
      where: {
        eventId,
        status: "CANCELLED",
        stripePaymentId: { not: null },
        paidAmountCents: { not: null, gt: 0 },
      },
      take: QUERY_LIMIT,
      select: {
        id: true,
        paidAmountCents: true,
        ticketType: { select: { name: true, price: true } },
      },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        OR: [
          { isScholarship: true },
          { ticketType: { isScholarship: true } },
          { ticketType: { isComped: true } },
        ],
      },
      _count: { _all: true },
    }),
  ]);

  const soldMap = new Map(
    soldGrouped.map((g) => [g.ticketTypeId, g._count._all])
  );
  const singleMap = new Map(
    singlesCollected.map((g) => [
      g.ticketTypeId,
      {
        cents: g._sum.paidAmountCents ?? 0,
        count: g._count._all,
      },
    ])
  );
  const groupMap = new Map(
    groupOrders.map((g) => [
      g.ticketTypeId,
      {
        cents: g._sum.amountCents ?? 0,
        count: g._count._all,
      },
    ])
  );
  const compMap = new Map(
    compRegs.map((g) => [g.ticketTypeId, g._count._all])
  );

  // Aggregate discount usage
  type DiscAgg = {
    uses: number;
    collectedCents: number;
    forgoneCents: number;
  };
  const discAgg = new Map<string, DiscAgg>();
  for (const reg of discountedRegs) {
    if (!reg.discountCodeId) continue;
    const code = discountCodes.find((c) => c.id === reg.discountCodeId);
    if (!code) continue;
    const recorded = recordedPaidCents(reg);
    const forgone = forgoneLowerBoundCents(
      recorded,
      code.discountPercent,
      code.discountAmount,
      code.isScholarship || reg.isScholarship
    );
    const prev = discAgg.get(code.id) ?? {
      uses: 0,
      collectedCents: 0,
      forgoneCents: 0,
    };
    prev.uses += 1;
    prev.collectedCents += recorded ?? 0;
    prev.forgoneCents += forgone;
    discAgg.set(code.id, prev);
  }

  const rows: ReportRow[] = [];

  // ── Gross by ticket type ─────────────────────────────────
  let grossFaceCents = 0;
  let grossCollectedCents = 0;
  let grossSold = 0;
  for (const ticket of tickets) {
    const sold = soldMap.get(ticket.id) ?? 0;
    const faceCents = Math.max(0, ticket.price) * sold;
    const single = singleMap.get(ticket.id);
    const group = groupMap.get(ticket.id);
    const collectedCents = (single?.cents ?? 0) + (group?.cents ?? 0);
    grossFaceCents += faceCents;
    grossCollectedCents += collectedCents;
    grossSold += sold;
    rows.push({
      __rowId: `gross:${ticket.id}`,
      __faceValueCents: faceCents,
      __collectedCents: collectedCents,
      __forgoneCents: 0,
      __count: sold,
      section: "Gross",
      label: ticket.name,
      count: sold,
      faceValue: usd(faceCents),
      collected: usd(collectedCents),
      forgone: usd(0),
      detail: "List price × sold (excludes sponsor comps)",
    });
  }
  const invoiceCollected = paidOrders._sum.amountCents ?? 0;
  if (invoiceCollected > 0 || (paidOrders._count._all ?? 0) > 0) {
    grossCollectedCents += invoiceCollected;
    rows.push({
      __rowId: "gross:invoices",
      __faceValueCents: 0,
      __collectedCents: invoiceCollected,
      __forgoneCents: 0,
      __count: paidOrders._count._all ?? 0,
      section: "Gross",
      label: "Corporate invoices (paid)",
      count: paidOrders._count._all ?? 0,
      faceValue: "—",
      collected: usd(invoiceCollected),
      forgone: usd(0),
      detail: "Paid TicketOrder totals (not allocated per ticket type)",
    });
  }

  // ── Discount codes ───────────────────────────────────────
  let totalForgone = 0;
  for (const code of discountCodes) {
    const agg = discAgg.get(code.id) ?? {
      uses: 0,
      collectedCents: 0,
      forgoneCents: 0,
    };
    totalForgone += agg.forgoneCents;
    const detailParts: string[] = [];
    if (code.discountPercent != null) {
      detailParts.push(`${code.discountPercent}% off`);
    }
    if (code.discountAmount != null && code.discountAmount > 0) {
      detailParts.push(`${usd(code.discountAmount)} off`);
    }
    if (code.isScholarship) detailParts.push("scholarship code");
    rows.push({
      __rowId: `discount:${code.id}`,
      __faceValueCents: 0,
      __collectedCents: agg.collectedCents,
      __forgoneCents: agg.forgoneCents,
      __count: agg.uses,
      section: "Discount",
      label: code.code,
      count: agg.uses,
      faceValue: "—",
      collected: usd(agg.collectedCents),
      forgone: usd(agg.forgoneCents),
      detail: detailParts.join(" · ") || "No discount terms",
    });
  }

  // ── Refunds (CANCELLED with prior Stripe payment) ────────
  let refundCents = 0;
  let refundCount = 0;
  for (const reg of cancelledPaid) {
    const amount = reg.paidAmountCents ?? 0;
    refundCents += amount;
    refundCount += 1;
    rows.push({
      __rowId: `refund:${reg.id}`,
      __faceValueCents: reg.ticketType.price,
      __collectedCents: 0,
      __forgoneCents: amount,
      __count: 1,
      section: "Refund",
      label: reg.ticketType.name,
      count: 1,
      faceValue: usd(reg.ticketType.price),
      collected: usd(0),
      forgone: usd(amount),
      detail: "CANCELLED registration with recorded Stripe payment (proxy)",
    });
  }
  if (refundCount === 0) {
    rows.push({
      __rowId: "refund:none",
      __faceValueCents: 0,
      __collectedCents: 0,
      __forgoneCents: 0,
      __count: 0,
      section: "Refund",
      label: "(none)",
      count: 0,
      faceValue: usd(0),
      collected: usd(0),
      forgone: usd(0),
      detail: "No cancelled registrations with recorded Stripe payments",
    });
  }

  // ── Comps / scholarships ─────────────────────────────────
  let compCount = 0;
  let compFaceCents = 0;
  for (const ticket of tickets) {
    const n = compMap.get(ticket.id) ?? 0;
    if (n === 0) continue;
    const face = Math.max(0, ticket.price) * n;
    compCount += n;
    compFaceCents += face;
    rows.push({
      __rowId: `comp:${ticket.id}`,
      __faceValueCents: face,
      __collectedCents: 0,
      __forgoneCents: face,
      __count: n,
      section: "Comp",
      label: ticket.name,
      count: n,
      faceValue: usd(face),
      collected: usd(0),
      forgone: usd(face),
      detail: ticket.isScholarship
        ? "Scholarship ticket type"
        : ticket.isComped
          ? "Comped ticket type"
          : "Scholarship-flagged registrations",
    });
  }
  // Claimed sponsor comps (excluded from gross sold)
  if (excludeIds.length > 0) {
    rows.push({
      __rowId: "comp:sponsor-comps",
      __faceValueCents: 0,
      __collectedCents: 0,
      __forgoneCents: 0,
      __count: excludeIds.length,
      section: "Comp",
      label: "Sponsor comp tickets (claimed)",
      count: excludeIds.length,
      faceValue: "—",
      collected: usd(0),
      forgone: "—",
      detail: "Excluded from Ticket Sales / gross sold counts",
    });
    compCount += excludeIds.length;
  }
  if (compCount === 0) {
    rows.push({
      __rowId: "comp:none",
      __faceValueCents: 0,
      __collectedCents: 0,
      __forgoneCents: 0,
      __count: 0,
      section: "Comp",
      label: "(none)",
      count: 0,
      faceValue: usd(0),
      collected: usd(0),
      forgone: usd(0),
      detail: "No scholarship/comp registrations found",
    });
  }

  // ── Net ──────────────────────────────────────────────────
  const netCollected = Math.max(0, grossCollectedCents - refundCents);
  rows.push({
    __rowId: "net",
    __faceValueCents: grossFaceCents,
    __collectedCents: netCollected,
    __forgoneCents: totalForgone + compFaceCents + refundCents,
    __count: grossSold,
    section: "Net",
    label: "Net collected (after refund proxy)",
    count: grossSold,
    faceValue: usd(grossFaceCents),
    collected: usd(netCollected),
    forgone: usd(totalForgone + compFaceCents + refundCents),
    detail: `Gross collected ${usd(grossCollectedCents)} − refunds ${usd(refundCents)}; discount forgone lower-bound ${usd(totalForgone)}`,
  });

  const sectionFilter = filters.section;
  const filtered =
    sectionFilter &&
    ["Gross", "Discount", "Refund", "Comp", "Net"].includes(sectionFilter)
      ? rows.filter((row) => row.section === sectionFilter)
      : rows;

  return finalize(
    filtered,
    tickets.length > REPORT_EXPORT_LIMIT ||
      discountCodes.length > REPORT_EXPORT_LIMIT ||
      discountedRegs.length > REPORT_EXPORT_LIMIT ||
      cancelledPaid.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
