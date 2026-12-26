'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { appError } from "@/lib/errors";
import { requireEventPermission } from "@/lib/event-permission";
import { idParam } from "@/lib/schemas";
import { sponsorshipActionFailure, type SponsorshipActionResult } from "@/lib/services/sponsorship-action-result";
import {
  loadSponsorEntitlementEditor,
  saveSponsorEntitlementPolicy,
  saveSponsorEntitlementSource,
  type SponsorEntitlementWriteDb,
} from "@/lib/sponsor-entitlement-writes";

const db = prisma as unknown as SponsorEntitlementWriteDb;

const sourceInput = z.object({
  kind: z.enum(["tier", "addOn", "exception"]),
  targetId: idParam,
  allowances: z.array(z.object({ ticketTypeId: idParam, quantity: z.number().int().min(0) })).max(100),
  attendeeReportAllowed: z.boolean().nullable(),
  approvalReason: z.string().max(500).nullable().optional(),
});

async function eventForSlug(slug: string) {
  return prisma.event.findUnique({ where: { slug }, select: { id: true, slug: true } });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/sponsorship`);
}

export async function loadSponsorEntitlementEditorAction(slug: string) {
  try {
    await requireEventPermission("event:manage", { eventSlug: slug });
    const event = await eventForSlug(slug);
    if (!event) return { success: false as const, error: "Event not found" };
    return { success: true as const, editor: await loadSponsorEntitlementEditor(db, event.id) };
  } catch (error) {
    return sponsorshipActionFailure(error);
  }
}

export async function saveSponsorEntitlementPolicyAction(
  slug: string,
  input: { ticketsConfigured: boolean; reportsConfigured: boolean },
): Promise<SponsorshipActionResult> {
  try {
    const parsed = z.object({ ticketsConfigured: z.boolean(), reportsConfigured: z.boolean() }).parse(input);
    const actorId = await requireEventPermission("event:manage", { eventSlug: slug });
    if (!actorId) throw appError("ERR_AUTH_001");
    if (parsed.ticketsConfigured || parsed.reportsConfigured) {
      throw appError("ERR_API_001", { message: "Entitlement activation is not available on this screen yet" });
    }
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: "Event not found" };
    await saveSponsorEntitlementPolicy(db, { eventId: event.id, actorId, ...parsed });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return sponsorshipActionFailure(error);
  }
}

export async function saveSponsorEntitlementSourceAction(
  slug: string,
  input: z.infer<typeof sourceInput>,
): Promise<SponsorshipActionResult> {
  try {
    const parsed = sourceInput.parse(input);
    const actorId = await requireEventPermission("event:manage", { eventSlug: slug });
    if (!actorId) throw appError("ERR_AUTH_001");
    const event = await eventForSlug(slug);
    if (!event) return { success: false, error: "Event not found" };
    await saveSponsorEntitlementSource(db, { eventId: event.id, actorId, ...parsed });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return sponsorshipActionFailure(error);
  }
}
