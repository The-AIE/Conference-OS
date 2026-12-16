/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";

/** Payment ledgers share the same actor and invoice scope; callers own the exact diff. */
export function paymentAuditData(id: string, action: string, owner: string | { ticketInvoiceId: string }, diff: Prisma.InputJsonObject) {
  return { id, actorType: "SYSTEM" as const, actorId: "stripe", action, entityType: "TicketInvoice",
    entityId: typeof owner === "string" ? owner : owner.ticketInvoiceId, diff };
}

/** One review per immutable dispute delivery, regardless of the blocked effect. */
export const disputeReviewId = (historyId: string) => `invoice-dispute-review:${historyId}`;
