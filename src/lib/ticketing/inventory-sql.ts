/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { invoiceDueDateHoldsEnabled } from './invoice-due-holds';
import { pendingHoldWindows, reservationHoldWindows } from './inventory-policy';

// SQL adapter for the shared policy. Callers alias Registration as r.
export function activePendingInventorySql(now: Date) {
  if (!invoiceDueDateHoldsEnabled()) {
    const windows = pendingHoldWindows(now).map(window => Prisma.sql`
    (r."createdAt" > ${window.createdAfter} AND ${window.expiresAt ? Prisma.sql`r."inventoryExpiresAt" = ${window.expiresAt}` : window.expiresAfter
        ? Prisma.sql`r."inventoryExpiresAt" > ${window.expiresAfter}`
        : Prisma.sql`r."inventoryExpiresAt" IS NULL`})`);
    return Prisma.sql`r.status::text = 'PENDING' AND (${Prisma.join(windows, ' OR ')} OR EXISTS (SELECT 1 FROM "TicketOrder" o JOIN "TicketInvoice" i ON i."ticketOrderId" = o.id WHERE o.id = r."ticketOrderId" AND i.status::text = 'OUTSTANDING' AND o."stripeInvoiceId" IS NOT NULL))`;
  }
  const windows = reservationHoldWindows(now).map(window => {
    const clauses = [];
    if (window.invoice) clauses.push(Prisma.sql`EXISTS (SELECT 1 FROM "TicketOrder" o JOIN "TicketInvoice" i ON i."ticketOrderId" = o.id WHERE o.id = r."ticketOrderId" AND i.status::text = 'OUTSTANDING' AND o."stripeInvoiceId" IS NOT NULL ${window.paymentMethod ? Prisma.sql`AND o."paymentMethod"::text = ${window.paymentMethod}` : Prisma.empty})`);
    if (window.createdAfter) clauses.push(Prisma.sql`r."createdAt" > ${window.createdAfter}`);
    if (window.expiry !== 'any') clauses.push(window.expiresAt ? Prisma.sql`r."inventoryExpiresAt" = ${window.expiresAt}` : window.expiresAfter
      ? Prisma.sql`r."inventoryExpiresAt" > ${window.expiresAfter}` : Prisma.sql`r."inventoryExpiresAt" IS NULL`);
    return Prisma.sql`(${Prisma.join(clauses, ' AND ')})`;
  });
  return Prisma.sql`r.status::text = 'PENDING' AND (${Prisma.join(windows, ' OR ')})`;
}
