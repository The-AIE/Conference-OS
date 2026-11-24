'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { getCurrentUser, requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  getBadgeScanSharing,
  getSponsorConsentStatus,
  lockBadgeScanChoice,
  lockSponsorConsentForWithdrawal,
  recordBadgeScanSharingChoice,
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
 * A sponsor-sharing change's result. `badgeScansFollowSponsorSharing` is read
 * in the same transaction as the write: true when the attendee has no
 * badge-scan choice, so badge scans follow this answer. Absent when that
 * read failed; the page then points to the Badge scans control.
 */
type SponsorSharingResult = ActionResult & { badgeScansFollowSponsorSharing?: boolean };

/** Whether badge scans follow sponsor sharing, or undefined if that can't be read. */
async function badgeScansFollow(
  db: Parameters<typeof getBadgeScanSharing>[0],
  subject: { eventId: string; attendeeEmail: string }
): Promise<boolean | undefined> {
  try {
    return (await getBadgeScanSharing(db, subject)).basis !== 'choice';
  } catch (error) {
    log.warn('Badge-scan state read after a sponsor-sharing change failed', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return undefined;
  }
}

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
): Promise<SponsorSharingResult> {
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, 'grant');
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
    const sourceIp = await resolveConsentSourceIp();
    const tierScope = await loadEventSponsorTierScope(event.id);
    const consentText = buildSponsorConsentText(event.name);

    // Holding the attendee's exclusive consent key until the grant commits,
    // so a registration refusal's locked re-read either sees this grant (and
    // escalates to the event key) or this grant waits for the refusal
    // (CodeRabbit r4685772593).
    const subject = { eventId: event.id, attendeeEmail: registration.email };
    const badgeScansFollowSponsorSharing = await prisma.$transaction(
      async (tx) => {
        await lockBadgeScanChoice(tx, event.id, registration.email);
        await recordSponsorDataSharingConsent(tx, {
          ...subject,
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
        return badgeScansFollow(tx, subject);
      },
      { maxWait: 10_000, timeout: 15_000 }
    );

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true, badgeScansFollowSponsorSharing };
  } catch (error) {
    log.error('grantSponsorDataSharingAction failed:', error);
    return { success: false, error: 'Could not save your choice right now. Please try again.' };
  }
}

/**
 * Withdraw active sponsor data-sharing consent immediately.
 * Sets withdrawnAt on active rows; preserves them as evidence. Badge-scan
 * sharing is a separate choice (setBadgeScanSharingAction), except for an
 * attendee who never made one: for them this also stops badge scans sharing
 * (see currentBadgeScanSharing).
 */
export async function withdrawSponsorDataSharingAction(
  eventSlug: string
): Promise<SponsorSharingResult> {
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, 'withdraw');
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { event, registration } = resolved;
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

    // Exclusive on this attendee's consent lock, so no scan or export can
    // disclose their details after the withdrawal commits (see
    // lockSponsorConsentForDisclosure).
    // Email only, the same identity disclosure uses. Matching the account's
    // Clerk id too would withdraw grants recorded under it for colleagues'
    // registrations the user bought.
    const subject = {
      eventId: event.id,
      attendeeEmail: registration.email,
    };
    const badgeScansFollowSponsorSharing = await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, event.id, registration.email);
        await withdrawSponsorDataSharingConsent(tx, subject);
        return badgeScansFollow(tx, subject);
      },
      // Outlasts the sponsor export's 30s hold on the event's consent lock.
      { maxWait: 10_000, timeout: 45_000 }
    );

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true, badgeScansFollowSponsorSharing };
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

/**
 * Turn badge-scan sharing on or off: whether a sponsor that scans this
 * attendee's badge receives their details. On by default (a scan is consent
 * to share with the scanning sponsor); each change adds an evidence row.
 */
export async function setBadgeScanSharingAction(
  eventSlug: string,
  sharing: boolean
): Promise<ActionResult> {
  // The listed sign-in gate first (#355): a signed-out caller is sent to sign in.
  await requireAuth(`/events/${encodeURIComponent(eventSlug)}/privacy`);
  const on = sharing === true;
  try {
    const resolved = await resolveSubjectForEvent(eventSlug, on ? 'grant' : 'withdraw');
    if ('error' in resolved) return { success: false, error: resolved.error };

    const { user, event, registration } = resolved;
    const choice = {
      eventId: event.id,
      // Email only, the identity a badge scan checks.
      attendeeEmail: registration.email,
      // The account that made this choice, never another id on the row.
      clerkUserId: user.id,
      sharing: on,
      eventName: event.name,
      sourceIp: (await resolveConsentSourceIp()) ?? null,
    };

    // Both directions hold this attendee's exclusive consent lock: turning
    // off so no scan can disclose their details after it commits (see
    // lockBadgeScanChoice), and turning on so the two choices are written in
    // lock order and the later one is stamped later (Codex r4686000825). The
    // export doesn't read this choice, so it never waits behind one.
    await prisma.$transaction(
      async (tx) => {
        await lockBadgeScanChoice(tx, event.id, registration.email);
        await recordBadgeScanSharingChoice(tx, choice);
      },
      { maxWait: 10_000, timeout: 15_000 }
    );

    revalidatePath(`/events/${event.slug}/privacy`);
    revalidatePath(`/events/${event.slug}/me`);
    return { success: true };
  } catch (error) {
    log.error('setBadgeScanSharingAction failed:', error);
    return {
      success: false,
      error: on
        ? 'Could not save your choice right now. Please try again.'
        : 'Could not turn off badge-scan sharing right now. Badge scans still share your details; please try again.',
    };
  }
}
