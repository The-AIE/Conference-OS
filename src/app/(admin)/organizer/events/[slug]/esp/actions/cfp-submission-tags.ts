"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { requireEventPermission } from "@/lib/event-permission";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { preserveKnownConfigKeys } from "@/lib/integrations/config-fields";
import { parseCfpSubmissionTags } from "@/lib/esp/cfp-submission-tags";

const log = createLogger("slug-esp-actions");

/** Same Beehiiv row `syncRegistration` and signup routing write. */
const CFP_SUBMISSION_TAGS_INTEGRATION_ID = "beehiiv";

/**
 * Excluded from preserve so an empty save deletes the key instead of
 * restoring the previous list from the row we just read.
 */
const CFP_SUBMISSION_TAGS_OWN_KEYS: ReadonlySet<string> = new Set([
  "cfpSubmissionTags",
]);

interface SaveBeehiivCfpSubmissionTagsResult {
  success: boolean;
  /** Canonical tag list written, or empty when the key was removed. */
  tags?: string[];
  error?: string;
}

/**
 * Save the Beehiiv tags applied to a new CFP submitter (#2309).
 *
 * `tagsText` is comma-separated. Blank, or a list that parses to nothing,
 * deletes `cfpSubmissionTags` so runtime uses the year default. Sibling
 * keys (`signupRouting`, `fieldMappings`, scalar notes) are preserved
 * from a fresh read inside the serializable transaction.
 *
 * Lives next to `esp/actions.ts` because that barrel is at the 800-line
 * domain split. Callers still import it from `esp/actions.ts`.
 */
export async function saveBeehiivCfpSubmissionTagsAction(
  eventSlug: string,
  tagsText: string,
): Promise<SaveBeehiivCfpSubmissionTagsResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    if (typeof tagsText !== "string") {
      return { success: false, error: "Invalid CFP submission tags" };
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) {
      return { success: false, error: "Event not found" };
    }

    const tags = parseCfpSubmissionTags(tagsText.split(","));

    await withSerializableRetry(async (tx) => {
      const existing = await tx.eventIntegration.findUnique({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: CFP_SUBMISSION_TAGS_INTEGRATION_ID,
          },
        },
        select: { config: true },
      });

      const preserved = preserveKnownConfigKeys(
        existing?.config,
        CFP_SUBMISSION_TAGS_INTEGRATION_ID,
        CFP_SUBMISSION_TAGS_OWN_KEYS,
      );
      const nextConfig: Record<string, unknown> = { ...preserved };
      if (tags) {
        nextConfig.cfpSubmissionTags = tags;
      } else {
        delete nextConfig.cfpSubmissionTags;
      }

      return tx.eventIntegration.upsert({
        where: {
          eventId_integrationId: {
            eventId: event.id,
            integrationId: CFP_SUBMISSION_TAGS_INTEGRATION_ID,
          },
        },
        create: {
          eventId: event.id,
          integrationId: CFP_SUBMISSION_TAGS_INTEGRATION_ID,
          enabled: false,
          config: nextConfig as unknown as Prisma.InputJsonValue,
        },
        update: {
          config: nextConfig as unknown as Prisma.InputJsonValue,
        },
      });
    });

    revalidatePath(`/organizer/events/${eventSlug}/esp`);

    return { success: true, tags: tags ?? [] };
  } catch (error) {
    log.error(
      "Failed to save Beehiiv CFP submission tags:",
      error instanceof Error ? error.message : "unknown error",
    );
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save CFP submission tags",
    };
  }
}
