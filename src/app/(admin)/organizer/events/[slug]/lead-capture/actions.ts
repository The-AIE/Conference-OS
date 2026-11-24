/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

"use server";

import { revalidatePath } from "next/cache";
import { requireEventPermission } from "@/lib/event-permission";
import {
  issueBoothStaffToken,
  revokeBoothStaffToken,
} from "@/lib/booth-lead-capture";
import { prisma } from "@/lib/db";

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/lead-capture`);
  revalidatePath(`/organizer/events/${slug}/sponsorship`);
}

export type IssueTokenActionResult =
  | {
      success: true;
      /** Shown once in the UI — not persisted client-side beyond the session flash. */
      rawToken: string;
      token: {
        id: string;
        displayLabel: string;
        expiresAt: string;
      };
    }
  | { success: false; error: string };

export async function issueBoothStaffTokenAction(
  slug: string,
  eventSponsorId: string,
  ttlHours?: number | null
): Promise<IssueTokenActionResult> {
  try {
    const issuedByUserId = await requireEventPermission("event:manage", { eventSlug: slug });
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) {
      return { success: false, error: "Event not found." };
    }

    const result = await issueBoothStaffToken({
      eventSponsorId,
      eventId: event.id,
      issuedByUserId,
      ttlHours,
    });

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    refresh(slug);
    return {
      success: true,
      rawToken: result.rawToken,
      token: {
        id: result.token.id,
        displayLabel: result.token.displayLabel,
        expiresAt: result.token.expiresAt.toISOString(),
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to issue token.",
    };
  }
}

export type RevokeTokenActionResult =
  | { success: true; alreadyRevoked: boolean }
  | { success: false; error: string };

export async function revokeBoothStaffTokenAction(
  slug: string,
  tokenId: string
): Promise<RevokeTokenActionResult> {
  try {
    await requireEventPermission("event:manage", { eventSlug: slug });
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) {
      return { success: false, error: "Event not found." };
    }

    const result = await revokeBoothStaffToken({
      tokenId,
      eventId: event.id,
    });

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    refresh(slug);
    return { success: true, alreadyRevoked: result.alreadyRevoked };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to revoke token.",
    };
  }
}
