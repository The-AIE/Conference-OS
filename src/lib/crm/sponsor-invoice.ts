/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { prisma } from "@/lib/db";
import { recordCrmActivity } from "@/lib/crm/activity";
import { sponsorInvoiceInput } from "./sponsor-invoice-input";

/** Caller authorizes the organizer for eventId. Serializable history and edit commit together. */
export async function saveSponsorInvoice(
  eventId: string,
  eventSponsorId: string,
  actorClerkId: string,
  input: unknown,
) {
  const next = sponsorInvoiceInput.parse(input);
  await prisma.$transaction(
    async (tx) => {
      const previous = await tx.eventSponsor.findFirst({
        where: { id: eventSponsorId, eventId },
        select: { invoiceSentDate: true, invoiceReference: true },
      });
      if (!previous) throw new Error("Sponsorship not found");
      await tx.eventSponsor.update({
        where: { id: eventSponsorId, eventId },
        data: {
          invoiceSentDate: next.invoiceSentDate
            ? new Date(`${next.invoiceSentDate}T00:00:00Z`)
            : null,
          invoiceReference: next.invoiceReference,
        },
        select: { id: true },
      });
      await recordCrmActivity(
        {
          eventId,
          subjectKind: "EVENT_SPONSOR",
          subjectId: eventSponsorId,
          kind: "invoice_sent",
          summary:
            next.invoiceSentDate === null
              ? "Sponsor invoice sent cleared"
              : previous.invoiceSentDate
                ? "Sponsor invoice sent updated"
                : "Sponsor invoice sent recorded",
          actorClerkId,
          payload: {
            previousInvoiceSentDate:
              previous.invoiceSentDate?.toISOString().slice(0, 10) ?? null,
            previousInvoiceReference: previous.invoiceReference,
            invoiceSentDate: next.invoiceSentDate,
            invoiceReference: next.invoiceReference,
          },
        },
        tx,
      );
    },
    { isolationLevel: "Serializable" },
  );
}
