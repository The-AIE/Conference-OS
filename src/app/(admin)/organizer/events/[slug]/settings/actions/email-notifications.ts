"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { boundedErrorFields } from '@/lib/bounded-error-fields';
import { revalidatePath } from "next/cache";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { withSerializableRetry } from "@/lib/prisma-retry";
import {
  ORGANIZER_EMAIL_INTEGRATION_ID,
  nextOrganizerEmailSettings,
  organizerEmailSettingsInputSchema,
  parseOrganizerEmailSettings,
  type OrganizerEmailSettings,
} from "@/lib/organizer-notifications/settings";

const log = createLogger("organizer-email-settings");

export async function saveOrganizerEmailSettings(
  eventSlug: string,
  input: unknown,
): Promise<
  | { success: true; settings: OrganizerEmailSettings }
  | { success: false; error: string }
> {
  const admin = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
  if (!admin) return { success: false, error: "Unauthorized" };

  const parsed = organizerEmailSettingsInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error:
        parsed.error.issues[0]?.message ??
        "Invalid email notification settings",
    };
  }
  if (typeof eventSlug !== "string" || !eventSlug.trim()) {
    return { success: false, error: "Event not found" };
  }

  try {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) return { success: false, error: "Event not found" };

    const settings = await withSerializableRetry(async (tx) => {
      const where = {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
        },
      };
      const existing = await tx.eventIntegration.findUnique({
        where,
        select: { config: true, enabled: true },
      });
      const previous = parseOrganizerEmailSettings(
        existing?.enabled ? existing.config : null,
      );
      const next = nextOrganizerEmailSettings(
        previous,
        parsed.data,
        new Date(),
      );
      const data = {
        enabled: next.registrations || next.cfp,
        config: { ...next },
      };
      await tx.eventIntegration.upsert({
        where,
        create: {
          eventId: event.id,
          integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
          ...data,
        },
        update: data,
      });
      return next;
    });

    revalidatePath(`/organizer/events/${event.slug}/settings`);
    return { success: true, settings };
  } catch (error) {
    log.error("Failed to save organizer email notifications", undefined, boundedErrorFields(error));
    return {
      success: false,
      error: "Failed to save email notification settings",
    };
  }
}
