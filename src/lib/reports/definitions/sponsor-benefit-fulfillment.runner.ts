/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { dt, finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
      tier: {
        select: {
          name: true,
          benefitItems: {
            orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
            select: {
              id: true,
              name: true,
              quantity: true,
            },
          },
        },
      },
      addOns: {
        select: { addOnId: true },
      },
      benefitStatuses: {
        select: {
          benefitId: true,
          completed: true,
          completedAt: true,
          notes: true,
        },
      },
    },
  });

  const purchasedAddOnIds = [
    ...new Set(sponsors.flatMap((s) => s.addOns.map((a) => a.addOnId))),
  ];

  // Benefits on any event-scoped (or unscoped) tier that list these add-ons
  // under alsoGrantedByAddOnIds — used when a sponsor bought the add-on but
  // the benefit is not on their tier catalog.
  const addOnGrantedBenefits =
    purchasedAddOnIds.length > 0
      ? (
          await prisma.sponsorBenefit.findMany({
            where: {
              OR: [{ tier: { eventId } }, { tier: { eventId: null } }],
            },
            select: {
              id: true,
              name: true,
              quantity: true,
              alsoGrantedByAddOnIds: true,
            },
          })
        ).filter((b) =>
          b.alsoGrantedByAddOnIds.some((id) => purchasedAddOnIds.includes(id))
        )
      : [];

  const rows: Array<{
    __rowId: string;
    company: string;
    tier: string;
    benefit: string;
    quantity: number | string;
    source: string;
    delivered: string;
    completedAt: string;
    notes: string;
    contactName: string;
    contactEmail: string;
  }> = [];

  for (const es of sponsors) {
    const statusByBenefit = new Map(
      es.benefitStatuses.map((s) => [s.benefitId, s])
    );
    const purchased = new Set(es.addOns.map((a) => a.addOnId));
    const seenBenefitIds = new Set<string>();

    const pushBenefit = (
      benefit: {
        id: string;
        name: string;
        quantity: number | null;
      },
      source: string
    ) => {
      if (seenBenefitIds.has(benefit.id)) return;
      seenBenefitIds.add(benefit.id);
      const status = statusByBenefit.get(benefit.id);
      const delivered = status?.completed ? "Yes" : "No";
      if (filters.delivered && delivered !== filters.delivered) return;
      rows.push({
        __rowId: `${es.id}:${benefit.id}`,
        company: es.sponsor.companyName,
        tier: es.tier.name,
        benefit: benefit.name,
        quantity: benefit.quantity ?? "",
        source,
        delivered,
        completedAt: dt(status?.completedAt, timezone),
        notes: status?.notes ?? "",
        contactName: primaryFromSponsor(es.sponsor).name,
        contactEmail: primaryFromSponsor(es.sponsor).email,
      });
    };

    for (const benefit of es.tier.benefitItems) {
      pushBenefit(benefit, "Tier");
    }

    for (const benefit of addOnGrantedBenefits) {
      const granted = benefit.alsoGrantedByAddOnIds.some((id) =>
        purchased.has(id)
      );
      if (!granted) continue;
      pushBenefit(benefit, "Add-on");
    }
  }

  return finalize(
    rows,
    sponsors.length > REPORT_EXPORT_LIMIT || rows.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
