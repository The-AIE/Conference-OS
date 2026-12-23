/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";

export const SPONSOR_DEAL_SELECT = {
  id: true,
  sponsorId: true,
  paid: true,
  invoiceSentDate: true,
  invoiceReference: true,
  pipelineStage: true,
  pipelineAmountCents: true,
  expectedCloseAt: true,
  notes: true,
  createdAt: true,
  event: { select: { id: true, slug: true, name: true } },
  sponsor: {
    select: {
      companyName: true,
      website: true,
    },
  },
  tier: { select: { name: true } },
} as const satisfies Prisma.EventSponsorSelect;

export const SPONSOR_PORTFOLIO_SELECT = {
  id: true,
  sponsorId: true,
  paid: true,
  invoiceSentDate: true,
  invoiceReference: true,
  pipelineStage: true,
  pipelineAmountCents: true,
  expectedCloseAt: true,
  createdAt: true,
  sponsor: {
    select: {
      companyName: true,
      contactName: true,
      contactEmail: true,
      contacts: {
        where: { isPrimary: true },
        take: 1,
        orderBy: { createdAt: "asc" },
        select: { name: true, email: true },
      },
    },
  },
  tier: { select: { name: true } },
} as const satisfies Prisma.EventSponsorSelect;
