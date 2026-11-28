/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  LINKED_SPEAKER_PROFILE_SELECT,
  type LinkedSpeakerProfile,
} from "@/lib/speaker-display";

/**
 * Load UserProfiles for a page’s linked speaker accounts in one batched read. Do not query when
 * no accounts are linked.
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
