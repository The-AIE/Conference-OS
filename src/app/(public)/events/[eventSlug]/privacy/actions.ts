'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  getSponsorConsentStatus,
  lockSponsorConsentForWithdrawal,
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

/** Registrations that can grant sponsor-sharing consent. */
/**
 * Registrations whose holder can manage sponsor sharing. CHECKED_IN is
 * included for both granting and withdrawing: a checked-in badge is the one
 * being scanned at booths, and the "Not saved" message sends that attendee
 * here to opt in.
 */
const SUBJECT_STATUSES = ['CONFIRMED', 'PENDING', 'GROUP_RESERVED', 'CHECKED_IN'] as const;

async function resolveSubjectForEvent(eventSlug: string) {
  const user = await getCurrentUser();
  if (!user) {
    return { error: 'Sign in to manage your privacy choices.' as const };
  }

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
      status: { in: [...SUBJECT_STATUSES] },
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
  try {
    const resolved = await resolveSubjectForEvent(eventSlug);
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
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
    return { success: false, error: 'Could not save your choice right now. Please try again.' };
  }
}

/**
 * Withdraw active sponsor data-sharing consent immediately.
 * Sets withdrawnAt on active rows; preserves them as evidence.
 */
export async function withdrawSponsorDataSharingAction(
  eventSlug: string
): Promise<ActionResult> {
  try {
    const resolved = await resolveSubjectForEvent(eventSlug);
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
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

    // Exclusive on the lock every booth badge capture shares, so no scan can
    // disclose this attendee's details after the withdrawal commits. Captures
    // hold it for a few short queries; the wait budget covers a busy hall.
    const subject = {
      eventId: event.id,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId ?? user.id,
    };
    await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, event.id);
        await withdrawSponsorDataSharingConsent(tx, subject);
      },
      { maxWait: 10_000, timeout: 20_000 }
    );

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true };
  } catch (error) {
    log.error('withdrawSponsorDataSharingAction failed:', error);
    // Never surface the raw error (AGENTS.md); the attendee needs to know
    // sharing is still on and to retry.
    return {
      success: false,
      error: 'Could not stop sharing right now. Your details are still shared with sponsors; please try again.',
    };
  }
}
