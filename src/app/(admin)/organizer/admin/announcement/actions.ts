"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { requireAdmin } from "@/lib/auth";
import { updateSiteAnnouncement } from "@/lib/site-announcement-write";
import type { SiteAnnouncementView } from "@/lib/site-announcement";

export type SaveAnnouncementResult =
  | { ok: true; announcement: SiteAnnouncementView }
  | { ok: false; error: string };

/**
 * Save the site-wide announcement strip. `requireAdmin()` first, then the same
 * validator and writer the MCP tool uses. Every field is sent, so the form is
 * the source of truth for what is stored.
 */
export async function saveSiteAnnouncement(
  input: SiteAnnouncementView
): Promise<SaveAnnouncementResult> {
  const clerkUserId = await requireAdmin();
  const result = await updateSiteAnnouncement(
    { ...input },
    {
      audit: async (tx, snapshot) => {
        await tx.auditLog.create({
          data: {
            actorType: "HUMAN",
            actorId: clerkUserId,
            action: "UPDATE_SITE_ANNOUNCEMENT",
            entityType: "site_announcement",
            entityId: "site",
            diff: JSON.parse(JSON.stringify(snapshot)),
          },
        });
      },
    }
  );
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, announcement: result.announcement };
}
