/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #579: registration opt-in for community / Beehiiv community invites.
 *
 * Community invites require **explicit** CommPreference email × community
 * with optedIn=true (fail-closed). A missing row is not consent — unlike
 * canSend, which defaults to opted-in for other categories.
 *
 * Registration captures an unchecked-by-default checkbox. Only a checked
 * box writes the preference row; unchecked leaves no row so the gate skips.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import {
  isValidCommEmail,
  normalizeCommEmail,
  upsertCommPreference,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';

const log = createLogger("lib-community-opt-in");

/** Channel × category used by the community invite consent gate. */
export const COMMUNITY_INVITE_CHANNEL = 'email' as const;
export const COMMUNITY_INVITE_CATEGORY = 'community' as const;

/**
 * Fail-closed consent for community invites: missing row or optedIn≠true
 * means no consent (do not transmit PII to Beehiiv / community ESP).
 */
export async function hasExplicitCommunityInviteConsent(
  email: string,
  db: CommPreferenceDb
): Promise<boolean> {
  if (!isValidCommEmail(email)) return false;
  const normalized = normalizeCommEmail(email);
  const row = await db.commPreference.findUnique({
    where: {
      email_channel_category: {
        email: normalized,
        channel: COMMUNITY_INVITE_CHANNEL,
        category: COMMUNITY_INVITE_CATEGORY,
      },
    },
    select: { optedIn: true },
  });
  return row?.optedIn === true;
}

export type CaptureCommunityOptInInput = {
  attendeeEmail: string;
  /** Explicit checkbox value; only `true` writes a preference row. */
  communityInviteConsent?: boolean | null;
  phone?: string | null;
  clerkUserId?: string | null;
  /** Injectable for tests; defaults to prisma. */
  db?: CommPreferenceDb;
};

/**
 * After successful registration/claim: if the attendee opted in, upsert
 * CommPreference email × community optedIn=true. Unchecked is a no-op
 * (no silent default opt-in; fail-closed gate remains).
 *
 * Never throws — preference writes must not fail ticket purchase.
 */
export async function captureCommunityOptInAfterRegistration(
  input: CaptureCommunityOptInInput
): Promise<{ written: boolean }> {
  try {
    if (input.communityInviteConsent !== true) {
      return { written: false };
    }
    if (!isValidCommEmail(input.attendeeEmail)) {
      return { written: false };
    }

    const db =
      input.db ?? (prisma as unknown as CommPreferenceDb);

    const result = await upsertCommPreference(
      {
        email: input.attendeeEmail,
        channel: COMMUNITY_INVITE_CHANNEL,
        category: COMMUNITY_INVITE_CATEGORY,
        optedIn: true,
        phone: input.phone ?? null,
        clerkUserId: input.clerkUserId ?? null,
      },
      db
    );

    return { written: result.ok };
  } catch (error) {
    log.error('Community opt-in capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
    return { written: false };
  }
}
