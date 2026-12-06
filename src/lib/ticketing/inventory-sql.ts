/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { pendingHoldWindows } from './inventory-policy';

// SQL adapter for the shared policy. Callers alias Registration as r.
export function activePendingInventorySql(now: Date) {
  const windows = pendingHoldWindows(now).map(window => Prisma.sql`
    (r."createdAt" > ${window.createdAfter} AND ${window.expiresAfter
      ? Prisma.sql`r."inventoryExpiresAt" > ${window.expiresAfter}`
      : Prisma.sql`r."inventoryExpiresAt" IS NULL`})`);
  return Prisma.sql`r.status::text = 'PENDING' AND (${Prisma.join(windows, ' OR ')} OR (r."inventoryExpiresAt" > ${now} AND EXISTS (SELECT 1 FROM "TicketOrder" o WHERE o.id = r."ticketOrderId" AND o."stripeInvoiceId" LIKE 'issued:%')))`;
}
