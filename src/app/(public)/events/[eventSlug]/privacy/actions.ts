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
  findOwnRegistrationForConsent,
  loadEventSponsorTierScope,
  resolveConsentSourceIp,
} from '@/lib/sponsor-consent-server';

const log = createLogger("eventslug-privacy-actions");

type ActionResult = { success: boolean; error?: string };

/**
 * Registrations whose holder can manage sponsor sharing. CHECKED_IN is
 * included for both granting and withdrawing: a checked-in badge is the one
 * being scanned at booths, and the "Not saved" message sends that attendee
 * here to opt in.
 */
const SUBJECT_STATUSES = ['CONFIRMED', 'PENDING', 'GROUP_RESERVED', 'CHECKED_IN'] as const;

/**
 * The signed-in person, the event, and their own registration. Turning sharing
 * on requires a registration under their sign-in email; turning it off also
 * accepts one linked to their account (see findOwnRegistrationForConsent).
 */
async function resolveSubjectForEvent(eventSlug: string, purpose: 'grant' | 'withdraw') {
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

  const found = await findOwnRegistrationForConsent({
    eventId: event.id,
    user,
    statuses: SUBJECT_STATUSES,
    allowAccountMatch: purpose === 'withdraw',
  });
  if (!found) {
    return {
      error:
        purpose === 'grant'
          ? 'Sharing can only be turned on for a registration under the email you signed in with. Sign in with the email you registered with, or register first.'
          : 'No registration found for this event under your account. Register first, then manage consent here.',
    };
  }

  return { user, event, registration: found.registration };
}

/**
 * Grant (or re-grant after withdrawal) sponsor data-sharing consent.
 * Creates a new evidence row; does not mutate historical rows.
 */
export async function grantSponsorDataSharingAction(
  eventSlug: string
): Promise<ActionResult> {
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, 'grant');
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
    const sourceIp = await resolveConsentSourceIp();
    const tierScope = await loadEventSponsorTierScope(event.id);
    const consentText = buildSponsorConsentText(event.name);

    await recordSponsorDataSharingConsent(prisma, {
      eventId: event.id,
      attendeeEmail: registration.email,
      // The account that made this choice, never another id on the row (a
      // buyer's, for a colleague's registration).
      clerkUserId: user.id,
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
    const resolved = await resolveSubjectForEvent(eventSlug, 'withdraw');
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
    // Disclosure follows the registration's email, so that's what decides
    // whether there is anything to withdraw.
    const status = await getSponsorConsentStatus(prisma, {
      eventId: event.id,
      attendeeEmail: registration.email,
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
      clerkUserId: user.id,
    };
    await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, event.id);
        await withdrawSponsorDataSharingConsent(tx, subject);
      },
      // Outlasts the sponsor export's 30s hold on the shared lock.
      { maxWait: 10_000, timeout: 45_000 }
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
