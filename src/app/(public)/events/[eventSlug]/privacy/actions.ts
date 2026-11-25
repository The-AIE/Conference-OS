'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requirePageActor } from '@/lib/auth';
import type { IdentityActor } from '@/lib/identity/types';
import { prisma } from '@/lib/db';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  getSponsorConsentStatus,
  recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_VERSION,
  withdrawSponsorDataSharingConsent,
} from '@/lib/sponsor-consent';
import {
  loadEventSponsorTierScope,
  resolveConsentSourceIp,
} from '@/lib/sponsor-consent-server';

const log = createLogger("eventslug-privacy-actions");

type ActionResult = { success: boolean; error?: string };

async function resolveSubjectForEvent(eventSlug: string, user: IdentityActor) {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) {
    return { error: 'Event not found.' as const };
  }

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      OR: [
        { clerkUserId: user.id },
        ...(user.email
          ? [{ email: { equals: user.email, mode: 'insensitive' as const } }]
          : []),
      ],
      status: { in: ['CONFIRMED', 'PENDING', 'GROUP_RESERVED'] },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      email: true,
      clerkUserId: true,
      firstName: true,
      lastName: true,
    },
  });

  if (!registration) {
    return {
      error:
        'No registration found for this event under your account. Register first, then manage consent here.' as const,
    };
  }

  return { user, event, registration };
}

/**
 * Grant (or re-grant after withdrawal) sponsor data-sharing consent.
 * Creates a new evidence row; does not mutate historical rows.
 */
export async function grantSponsorDataSharingAction(
  eventSlug: string
): Promise<ActionResult> {
  const user = await requirePageActor(`/events/${eventSlug}/privacy`).catch(
    () => null
  );
  if (!user) {
    return { success: false, error: 'Sign in to manage your privacy choices.' };
  }
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, user);
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { event, registration } = resolved;
    const sourceIp = await resolveConsentSourceIp();
    const tierScope = await loadEventSponsorTierScope(event.id);
    const consentText = buildSponsorConsentText(event.name);

    await recordSponsorDataSharingConsent(prisma, {
      eventId: event.id,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId ?? user.id,
      granted: true,
      consentText,
      consentVersion: SPONSOR_CONSENT_VERSION,
      scope: buildDefaultSponsorConsentScope({
        sponsorTierIds: tierScope,
        consentVersion: SPONSOR_CONSENT_VERSION,
      }),
      sourceIp: sourceIp ?? null,
    });

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true };
  } catch (error) {
    log.error('grantSponsorDataSharingAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not save consent',
    };
  }
}

/**
 * Withdraw active sponsor data-sharing consent immediately.
 * Sets withdrawnAt on active rows; preserves them as evidence.
 */
export async function withdrawSponsorDataSharingAction(
  eventSlug: string
): Promise<ActionResult> {
  const user = await requirePageActor(`/events/${eventSlug}/privacy`).catch(
    () => null
  );
  if (!user) {
    return { success: false, error: 'Sign in to manage your privacy choices.' };
  }
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, user);
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { event, registration } = resolved;
    const status = await getSponsorConsentStatus(prisma, {
      eventId: event.id,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId ?? user.id,
    });

    if (!status.active) {
      return {
        success: false,
        error: 'You do not currently have active sponsor data-sharing consent.',
      };
    }

    await withdrawSponsorDataSharingConsent(prisma, {
      eventId: event.id,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId ?? user.id,
    });

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true };
  } catch (error) {
    log.error('withdrawSponsorDataSharingAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Could not withdraw consent',
    };
  }
}
