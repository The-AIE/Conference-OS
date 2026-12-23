/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { prisma } from "@/lib/db";
import { visibleEventSponsorWhere } from "@/lib/community-partner-retirement";
import { finalize, QUERY_LIMIT, usd } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import type { ReportRow } from "../types";

function pct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

const runner: ReportRunner = async ({ eventId, filters }) => {
  // Sponsor comps occupy inventory but are unpaid — exclude like ticket-sales.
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

  const [tickets, ticketSold, ticketCollected, tiers, sponsorCounts, paidSponsors] =
    await Promise.all([
      prisma.ticketType.findMany({
        where: { eventId },
        orderBy: [{ price: "asc" }, { id: "asc" }],
        take: QUERY_LIMIT,
        select: {
          id: true,
          name: true,
          price: true,
          quantity: true,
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
      // Collected cash per type: paid singles (Stripe) + paid group orders.
      // Order-level invoices lack per-type split; grand total includes them.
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
      }),
      prisma.sponsorTier.findMany({
        where: { eventId, kind: "LEVEL" },
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
        take: QUERY_LIMIT,
        select: { id: true, name: true, price: true, maxSponsors: true },
      }),
      prisma.eventSponsor.groupBy({
        by: ["tierId"],
        where: { eventId, ...visibleEventSponsorWhere() },
        _count: { _all: true },
      }),
      prisma.eventSponsor.findMany({
        where: { eventId, paid: true, ...visibleEventSponsorWhere() },
        select: { tierId: true, tier: { select: { price: true } } },
      }),
    ]);

  const [groupCollected, paidOrders] = await Promise.all([
    prisma.groupOrder.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        paymentStatus: "PAID",
        ticketOrderId: null,
      },
      _sum: { amountCents: true },
    }),
    prisma.ticketOrder.aggregate({
      where: { eventId, paymentStatus: "PAID" },
      _sum: { amountCents: true },
    }),
  ]);

  const soldMap = new Map(
    ticketSold.map((g) => [g.ticketTypeId, g._count._all])
  );
  const singleCollectedMap = new Map(
    ticketCollected.map((g) => [g.ticketTypeId, g._sum.paidAmountCents ?? 0])
  );
  const groupCollectedMap = new Map(
    groupCollected.map((g) => [g.ticketTypeId, g._sum.amountCents ?? 0])
  );
  const sponsorCountMap = new Map(
    sponsorCounts.map((g) => [g.tierId, g._count._all])
  );
  const paidByTier = new Map<string, number>();
  for (const es of paidSponsors) {
    paidByTier.set(es.tierId, (paidByTier.get(es.tierId) ?? 0) + es.tier.price);
  }

  const streamFilter = filters.stream;

  const ticketRows: ReportRow[] = tickets.map((ticket) => {
    const sold = soldMap.get(ticket.id) ?? 0;
    const capacity = ticket.quantity;
    const remaining = Math.max(0, capacity - sold);
    const potentialCents = Math.max(0, ticket.price) * Math.max(0, capacity);
    const committedCents = Math.max(0, ticket.price) * sold;
    const collectedCents =
      (singleCollectedMap.get(ticket.id) ?? 0) +
      (groupCollectedMap.get(ticket.id) ?? 0);
    return {
      __rowId: `ticket:${ticket.id}`,
      __potentialCents: potentialCents,
      __committedCents: committedCents,
      __collectedCents: collectedCents,
      __sold: sold,
      __capacity: capacity,
      stream: "Ticket",
      name: ticket.name,
      capacity,
      sold,
      remaining,
      price: usd(ticket.price),
      potential: usd(potentialCents),
      committed: usd(committedCents),
      percentRealized: pct(committedCents, potentialCents),
      collected: usd(collectedCents),
    };
  });

  const sponsorRows: ReportRow[] = tiers.map((tier) => {
    const sold = sponsorCountMap.get(tier.id) ?? 0;
    const capacity = tier.maxSponsors;
    const remaining =
      capacity == null ? null : Math.max(0, capacity - sold);
    const potentialCents =
      capacity == null ? null : Math.max(0, tier.price) * capacity;
    const committedCents = Math.max(0, tier.price) * sold;
    const collectedCents = paidByTier.get(tier.id) ?? 0;
    return {
      __rowId: `sponsor:${tier.id}`,
      __potentialCents: potentialCents ?? 0,
      __committedCents: committedCents,
      __collectedCents: collectedCents,
      __sold: sold,
      __capacity: capacity ?? 0,
      stream: "Sponsor",
      name: tier.name,
      capacity: capacity == null ? "Open" : capacity,
      sold,
      remaining: remaining == null ? "—" : remaining,
      price: usd(tier.price),
      potential: potentialCents == null ? "Open capacity" : usd(potentialCents),
      committed: usd(committedCents),
      percentRealized:
        potentialCents == null || potentialCents === 0
          ? "—"
          : pct(committedCents, potentialCents),
      collected: usd(collectedCents),
    };
  });

  let rows = [...ticketRows, ...sponsorRows];
  if (streamFilter === "Ticket" || streamFilter === "Sponsor") {
    rows = rows.filter((row) => row.stream === streamFilter);
  }

  // Grand total row (after stream filter so filtered views still total correctly).
  const totalPotential = rows.reduce(
    (sum, row) =>
      sum + (typeof row.__potentialCents === "number" ? row.__potentialCents : 0),
    0
  );
  const totalCommitted = rows.reduce(
    (sum, row) =>
      sum + (typeof row.__committedCents === "number" ? row.__committedCents : 0),
    0
  );
  // Invoice residual only when ticket stream is in the result set.
  const includeInvoiceResidual =
    !streamFilter || streamFilter === "Ticket";
  const invoiceCollected = includeInvoiceResidual
    ? (paidOrders._sum.amountCents ?? 0)
    : 0;
  const totalCollected =
    rows.reduce(
      (sum, row) =>
        sum +
        (typeof row.__collectedCents === "number" ? row.__collectedCents : 0),
      0
    ) + invoiceCollected;

  if (rows.length > 0) {
    rows.push({
      __rowId: "total",
      __potentialCents: totalPotential,
      __committedCents: totalCommitted,
      __collectedCents: totalCollected,
      __sold: rows.reduce(
        (sum, row) => sum + (typeof row.__sold === "number" ? row.__sold : 0),
        0
      ),
      __capacity: rows.reduce(
        (sum, row) =>
          sum + (typeof row.__capacity === "number" ? row.__capacity : 0),
        0
      ),
      stream: "Total",
      name: includeInvoiceResidual
        ? "All streams (incl. paid invoices)"
        : "All streams",
      capacity: "",
      sold: "",
      remaining: "",
      price: "",
      potential: usd(totalPotential),
      committed: usd(totalCommitted),
      percentRealized: pct(totalCommitted, totalPotential),
      collected: usd(totalCollected),
    });
  }

  return finalize(
    rows,
    tickets.length > REPORT_EXPORT_LIMIT || tiers.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
