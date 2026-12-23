"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { requireEventPermission } from "@/lib/event-permission";
import { updateEventIntegrationConfig } from "@/lib/integrations/update-event-config";
import { parseCfpSubmissionTags } from "@/lib/esp/cfp-submission-tags";

const log = createLogger("slug-esp-actions");

/** Same Beehiiv row `syncRegistration` and signup routing write. */
const CFP_SUBMISSION_TAGS_INTEGRATION_ID = "beehiiv";

interface SaveBeehiivCfpSubmissionTagsResult {
  success: boolean;
  /** Canonical tag list written, or empty when the key was removed. */
  tags?: string[];
  error?: string;
}

/**
 * Parse comma-separated CFP tags, removing an empty override so runtime falls back to the year
 * default. Preserve sibling integration keys from a fresh read inside the serializable transaction,
 * with the public wrapper remaining in esp/actions.ts.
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

    await updateEventIntegrationConfig(event.id, {
      owner: "cfpSubmissionTags",
      integrationId: CFP_SUBMISSION_TAGS_INTEGRATION_ID,
      value: tags,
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
