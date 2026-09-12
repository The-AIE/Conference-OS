/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  LINKED_SPEAKER_PROFILE_SELECT,
  type LinkedSpeakerProfile,
} from "@/lib/speaker-display";

/**
 * One batched UserProfile read for the accounts linked to speakers on a page
 * (#2001). No query when nothing is linked, so unlinked pages do no extra work.
 */
export async function loadLinkedSpeakerProfiles(
  clerkUserIds: Iterable<string | null | undefined>,
): Promise<Map<string, LinkedSpeakerProfile>> {
  const ids = [
    ...new Set(
      [...clerkUserIds].filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await prisma.userProfile.findMany({
    where: { clerkUserId: { in: ids } },
    select: LINKED_SPEAKER_PROFILE_SELECT,
  });
  return new Map(rows.map(({ clerkUserId, ...profile }) => [clerkUserId, profile]));
}
