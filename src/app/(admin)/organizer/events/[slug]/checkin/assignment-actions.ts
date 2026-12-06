"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { requireEventMemberAction } from "@/lib/event-member";

const input = z.object({
  userId: z.string().trim().min(1).max(200),
  operation: z.enum(["assign", "revoke"]),
});

export async function setCheckinAssignment(slug: string, _previous: string, form: FormData): Promise<string> {
  await requireAuth();
  const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
  const access = event && await requireEventMemberAction(event.id, "event:manage");
  if (!event || !access) return "Not authorized to manage this event";
  const parsed = input.safeParse({ userId: form.get("userId"), operation: form.get("operation") });
  if (!parsed.success) return "Enter a user ID and choose assign or revoke";
  const { userId, operation } = parsed.data;
  try {
    if (operation === "revoke") {
      const revoked = await prisma.eventCheckinAssignment.updateMany({
        where: { eventId: event.id, userId, active: true },
        data: { active: false, revokedAt: new Date(), revokedBy: access.clerkUserId },
      });
      return revoked.count ? "Check-in assignment revoked" : "No active check-in assignment";
    }
    const grant = { active: true, createdAt: new Date(), createdBy: access.clerkUserId, revokedAt: null, revokedBy: null };
    await prisma.eventCheckinAssignment.upsert({
      where: { eventId_userId: { eventId: event.id, userId } },
      create: { eventId: event.id, userId, ...grant },
      update: grant,
    });
    return "Check-in assignment saved";
  } catch {
    return "Could not save check-in assignment";
  }
}
