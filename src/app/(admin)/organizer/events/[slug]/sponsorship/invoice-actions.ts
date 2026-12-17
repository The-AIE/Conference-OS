"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireEventMemberAction } from "@/lib/event-member";
import { saveSponsorInvoice } from "@/lib/crm/sponsor-invoice";
import { sponsorInvoiceInput } from "@/lib/crm/sponsor-invoice-input";

export async function saveSponsorInvoiceAction(
  eventId: string,
  slug: string,
  eventSponsorId: string,
  input: unknown,
) {
  try {
    const access = await requireEventMemberAction(eventId, "event:manage", {
      linkIdentity: false,
    });
    if (!access)
      return { success: false, error: "Unable to save invoice tracking." };
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event || event.id !== eventId)
      return { success: false, error: "Unable to save invoice tracking." };
    const parsed = sponsorInvoiceInput.safeParse(input);
    if (!parsed.success)
      return {
        success: false,
        error:
          "Enter a valid invoice date (YYYY-MM-DD) and a reference of at most 120 characters.",
      };
    await saveSponsorInvoice(
      event.id,
      eventSponsorId,
      access.clerkUserId,
      parsed.data,
    );
    revalidatePath(`/organizer/events/${slug}/sponsorship`);
    revalidatePath(`/organizer/events/${slug}/crm`, "layout");
    return { success: true };
  } catch {
    // Fail closed; auth and database details must not reach the browser or logs.
    return { success: false, error: "Unable to save invoice tracking." };
  }
}
