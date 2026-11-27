'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from "next/cache";
import { requireSiteAdmin } from "@/lib/event-permission";
import { AdsChannelToggleEspConflictError, resolveAdsChannelToggles, setAdsChannelToggle, type AdsChannelToggles } from "@/lib/site-integration-settings";
import { isAdChannelId, requireOrganizerEventAccess } from "./_shared";

export type SetAdsChannelToggleResult =
  | { success: true; toggles: AdsChannelToggles }
  | { success: false; error: string };

/**
 * Flip a deployment-wide paid-ad channel toggle (#1219).
 * Requires organizer access to the event context the UI is acting from.
 * Does not return credentials or account ids.
 */

export async function setPromotionAdsChannelToggle(input: {
  eventId: string;
  slug: string;
  channel: string;
  enabled: boolean;
}): Promise<SetAdsChannelToggleResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  if (!isAdChannelId(input.channel)) {
    return { success: false, error: 'Invalid ad channel.' };
  }
  if (typeof input.enabled !== 'boolean') {
    return { success: false, error: 'Invalid enabled flag.' };
  }

  try {
    const toggles = await setAdsChannelToggle(input.channel, input.enabled);
    revalidatePath(`/organizer/events/${access.event.slug}/promotions`);
    // Never attach secrets — toggles only.
    return {
      success: true,
      toggles: {
        metaAdsEnabled: toggles.metaAdsEnabled,
        linkedInAdsEnabled: toggles.linkedInAdsEnabled,
        googleAdsEnabled: toggles.googleAdsEnabled,
      },
    };
  } catch (err) {
    if (err instanceof AdsChannelToggleEspConflictError) {
      return { success: false, error: err.message };
    }
    return {
      success: false,
      error: 'Could not update ad channel setting.',
    };
  }
}

export async function getPromotionAdsChannelToggles(): Promise<AdsChannelToggles> {
  await requireSiteAdmin();
  return resolveAdsChannelToggles();
}
