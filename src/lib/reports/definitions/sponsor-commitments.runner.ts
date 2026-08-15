/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { dt, finalize, QUERY_LIMIT, usd } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

/** Aging for unpaid balances, keyed off commitment date (createdAt). */
function agingBucket(
  fullyPaid: boolean,
  committedAt: Date,
  now: Date
): string {
  if (fullyPaid) return "Paid";
  const days = Math.floor(
    (now.getTime() - committedAt.getTime()) / (1000 * 60 * 60 * 24)
  );
  if (days < 30) return "Current";
  if (days < 60) return "30";
  if (days < 90) return "60";
  return "90+";
}

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const now = new Date();
  const list = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      ...(filters.paid ? { paid: filters.paid === "Yes" } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      paid: true,
      createdAt: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
      tier: { select: { name: true, price: true } },
      addOns: {
        select: {
          paid: true,
          addOn: { select: { price: true } },
        },
      },
    },
  });

  const rows = list
    .map((es) => {
      const tierCents = es.tier.price;
      const addOnCommitted = es.addOns.reduce(
        (sum, row) => sum + row.addOn.price,
        0
      );
      const addOnPaid = es.addOns.reduce(
        (sum, row) => sum + (row.paid ? row.addOn.price : 0),
        0
      );
      const committedCents = tierCents + addOnCommitted;
      const paidToDateCents = (es.paid ? tierCents : 0) + addOnPaid;
      const balanceCents = Math.max(0, committedCents - paidToDateCents);
      // Fully paid when tier flag is set and every priced add-on is paid.
      const fullyPaidFlag =
        es.paid && es.addOns.every((a) => a.paid || a.addOn.price === 0);
      const bucket = agingBucket(fullyPaidFlag, es.createdAt, now);

      return {
        __rowId: es.id,
        __committedCents: committedCents,
        __paidToDateCents: paidToDateCents,
        __balanceCents: balanceCents,
        company: es.sponsor.companyName,
        tier: es.tier.name,
        committed: usd(committedCents),
        paidToDate: usd(paidToDateCents),
        balance: usd(balanceCents),
        paid: fullyPaidFlag ? "Yes" : "No",
        // No paidAt on EventSponsor / EventSponsorAddOn yet.
        paymentDates: "",
        agingBucket: bucket,
        committedAt: dt(es.createdAt, timezone),
        contactName: primaryFromSponsor(es.sponsor).name,
        contactEmail: primaryFromSponsor(es.sponsor).email,
      };
    })
    .filter((row) => {
      if (!filters.agingBucket) return true;
      return row.agingBucket === filters.agingBucket;
    });

  return finalize(rows, list.length > REPORT_EXPORT_LIMIT);
};

export default runner;
