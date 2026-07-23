/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  dt,
  finalize,
  QUERY_LIMIT,
  usd,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  // Deliberate select only — full ticketOrder rows are not needed (#449).
  const list = await prisma.ticketInvoice.findMany({
    where: {
      ticketOrder: { eventId },
      ...(filters.status ? { status: filters.status as 'OUTSTANDING' | 'PAID' | 'VOID' } : {}),
    },
    orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      number: true,
      amountCents: true,
      status: true,
      issuedAt: true,
      dueAt: true,
      paidAt: true,
      ticketOrder: {
        select: {
          billingCompany: true,
          billingContactName: true,
          billingEmail: true,
          purchaseOrderNumber: true,
        },
      },
    },
  });
  return finalize(list.map((invoice) => ({
    __rowId: invoice.id,
    __amountCents: invoice.amountCents,
    invoice: invoice.number,
    company: invoice.ticketOrder.billingCompany,
    contact: invoice.ticketOrder.billingContactName,
    email: invoice.ticketOrder.billingEmail,
    purchaseOrder: invoice.ticketOrder.purchaseOrderNumber ?? '',
    amount: usd(invoice.amountCents),
    status: invoice.status,
    issuedAt: dt(invoice.issuedAt, timezone),
    dueAt: dt(invoice.dueAt, timezone),
    paidAt: dt(invoice.paidAt, timezone),
  })), list.length > REPORT_EXPORT_LIMIT);
};

export default runner;
