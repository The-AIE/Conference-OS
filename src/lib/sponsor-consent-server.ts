/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Server-only helpers for sponsor consent: request IP + best-effort capture
 * after registration so a consent write never fails the ticket purchase.
 */

import { createLogger } from "@/lib/logger";
import { headers } from 'next/headers';
import { prisma } from '@/lib/db';
import { findIdsByEmail } from '@/lib/people/email-match';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  getSponsorConsentStatus,
  lockSponsorConsentForWithdrawal,
  normalizeConsentEmail,
  recordBadgeScanSharingChoice,
  recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_VERSION,
} from '@/lib/sponsor-consent';
import type { Prisma } from '@prisma/client';

const log = createLogger("lib-sponsor-consent-server");

/** Best-effort client IP from proxy headers. */
export async function resolveConsentSourceIp(): Promise<string | undefined> {
  try {
    const requestHeaders = await headers();
    const forwarded = requestHeaders
      .get('x-forwarded-for')
      ?.split(',')[0]
      ?.trim();
    if (forwarded) return forwarded;
    const realIp = requestHeaders.get('x-real-ip')?.trim();
    if (realIp) return realIp;
  } catch {
    // headers() unavailable outside a request context (e.g. some tests).
  }
  return undefined;
}

export type CaptureRegistrationConsentInput = {
  eventId: string;
  eventName: string;
  attendeeEmail: string;
  clerkUserId?: string | null;
  /** Explicit opt-in from the checkbox; default false (unchecked). */
  sponsorDataSharingConsent?: boolean | null;
  /**
   * The badge-scan choice from the registration form, where the form showed
   * the badge-scan disclosure: true if the attendee checked "Don't share my
   * details when sponsors scan my badge". Leave undefined on a form that
   * didn't show the disclosure, so no choice is recorded.
   */
  badgeScanOptOut?: boolean;
  sourceIp?: string | null;
  sponsorTierIds?: string[] | 'all';
};

/**
 * Persist consent evidence after a successful registration write.
 * Swallows errors so consent never fails ticket purchase.
 */
export async function captureSponsorConsentAfterRegistration(
  input: CaptureRegistrationConsentInput
): Promise<void> {
  const sourceIp =
    input.sourceIp === undefined
      ? ((await resolveConsentSourceIp()) ?? null)
      : input.sourceIp;
  await captureBadgeScanChoiceAfterRegistration(input, sourceIp);
  await captureSponsorSharingAfterRegistration(input, sourceIp);
}

async function captureSponsorSharingAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null
): Promise<void> {
  try {
    const consentText = buildSponsorConsentText(input.eventName);
    const scope = buildDefaultSponsorConsentScope({
      sponsorTierIds: input.sponsorTierIds ?? 'all',
      consentVersion: SPONSOR_CONSENT_VERSION,
    });

    const record = {
      eventId: input.eventId,
      attendeeEmail: input.attendeeEmail,
      clerkUserId: input.clerkUserId,
      granted: input.sponsorDataSharingConsent === true,
      consentText,
      consentVersion: SPONSOR_CONSENT_VERSION,
      scope,
      sourceIp: sourceIp ?? null,
    };
    // An unchecked box on a re-registration turns an active grant off, like a
    // withdrawal, so it takes the same exclusive lock: no badge scan or export
    // can disclose on the old grant after this commits. A refusal with no
    // active grant changes nothing anyone discloses on, so it skips the lock.
    // The refusal row must land either way: if the status read or the locked
    // write fails (say the lock wait outlasts its budget), it is written
    // without the lock. A refusal a moment late is safer than none.
    if (record.granted) {
      await recordSponsorDataSharingConsent(prisma, record);
      return;
    }
    let turnsConsentOff = true;
    try {
      turnsConsentOff = (
        await getSponsorConsentStatus(prisma, { eventId: input.eventId, attendeeEmail: input.attendeeEmail })
      ).active;
    } catch (error) {
      log.warn('Sponsor consent status read failed; recording the refusal under the lock', { errorName: error instanceof Error ? error.name : 'unknown' });
    }
    if (turnsConsentOff) {
      await writeTurningSharingOff(input, (db) => recordSponsorDataSharingConsent(db, record), 'sponsor consent refusal');
    } else {
      await recordSponsorDataSharingConsent(prisma, record);
    }
  } catch (error) {
    log.error('Sponsor consent capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
  }
}

/**
 * Record the badge-scan choice the registration form showed. Separate from
 * sponsor-sharing consent and its own failure domain: either can fail
 * without losing the other, and neither fails the registration.
 */
async function captureBadgeScanChoiceAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null
): Promise<void> {
  if (typeof input.badgeScanOptOut !== 'boolean') return;
  try {
    const choice = {
      eventId: input.eventId,
      attendeeEmail: input.attendeeEmail,
      clerkUserId: input.clerkUserId,
      sharing: !input.badgeScanOptOut,
      eventName: input.eventName,
      sourceIp,
    };
    if (choice.sharing) {
      await recordBadgeScanSharingChoice(prisma, choice);
    } else {
      await writeTurningSharingOff(input, (db) => recordBadgeScanSharingChoice(db, choice), 'badge-scan opt-out');
    }
  } catch (error) {
    log.error('Badge-scan choice capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
  }
}

/**
 * Write a record that turns sharing off under the withdrawal locks, so no
 * badge scan or export can disclose on the old state after it commits. The
 * record must land either way: if the locked write fails (say the lock wait
 * outlasts its budget), it is written without the lock. A refusal a moment
 * late is safer than none.
 */
async function writeTurningSharingOff(
  input: { eventId: string; attendeeEmail: string },
  write: (db: Prisma.TransactionClient | typeof prisma) => Promise<unknown>,
  what: string
): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForWithdrawal(tx, input.eventId, input.attendeeEmail);
        await write(tx);
      },
      // Outlasts the sponsor export's 30s hold on the event's consent lock.
      { maxWait: 10_000, timeout: 45_000 }
    );
    return;
  } catch (error) {
    log.warn(`Locked ${what} failed; recording it without the lock`, { errorName: error instanceof Error ? error.name : 'unknown' });
  }
  await write(prisma);
}

/** Load active sponsor tier ids for scope evidence at consent time. */
export async function loadEventSponsorTierScope(
  eventId: string
): Promise<string[] | 'all'> {
  try {
    const tiers = await prisma.sponsorTier.findMany({
      where: { eventId },
      select: { id: true },
    });
    if (tiers.length === 0) return 'all';
    return tiers.map((t) => t.id);
  } catch {
    return 'all';
  }
}

/**
 * Registrations whose holder can manage sponsor sharing, on the privacy page
 * and in its actions alike. CHECKED_IN is included: a checked-in badge is the
 * one being scanned at booths, and the "Not saved" message sends that
 * attendee to the privacy page.
 */
const CONSENT_SUBJECT_STATUSES = ['CONFIRMED', 'PENDING', 'GROUP_RESERVED', 'CHECKED_IN'] as const;

/** The fields the privacy page and its actions need from a registration. */
const CONSENT_REGISTRATION_SELECT = {
  id: true,
  email: true,
  clerkUserId: true,
  firstName: true,
  lastName: true,
  status: true,
} as const;

/**
 * The signed-in person's own registration for sponsor-sharing choices.
 *
 * Consent belongs to the person whose email is on the registration, so the
 * match is by the signed-in email first, compared literally (findIdsByEmail,
 * never ILIKE). A registration matched only by Clerk user id may be one the
 * user bought for a colleague under the colleague's email, so it is used only
 * when `allowAccountMatch` is set, which callers allow for viewing and for
 * turning sharing off, never for turning it on.
 */
export async function findOwnRegistrationForConsent(input: {
  eventId: string;
  user: { id: string; email?: string | null };
  allowAccountMatch: boolean;
}) {
  // One status rule for the page and its actions, so the page never shows a
  // registration the actions would refuse, or the reverse.
  const statusFilter = { status: { in: [...CONSENT_SUBJECT_STATUSES] } };
  const ids = input.user.email
    ? await findIdsByEmail('Registration', input.eventId, [input.user.email])
    : [];
  if (ids.length > 0) {
    const byEmail = await prisma.registration.findFirst({
      where: { id: { in: ids }, ...statusFilter },
      orderBy: { createdAt: 'desc' },
      select: CONSENT_REGISTRATION_SELECT,
    });
    // The ids were matched by email in a separate read, so a transfer that
    // commits in between leaves an id whose row now holds someone else's
    // address. Accept the row only if it is still under the signed-in email.
    if (
      byEmail &&
      normalizeConsentEmail(byEmail.email) === normalizeConsentEmail(input.user.email ?? '')
    ) {
      return { registration: byEmail, matchedByEmail: true as const };
    }
  }
  if (!input.allowAccountMatch) return null;
  const byAccount = await prisma.registration.findFirst({
    where: { eventId: input.eventId, clerkUserId: input.user.id, ...statusFilter },
    orderBy: { createdAt: 'desc' },
    select: CONSENT_REGISTRATION_SELECT,
  });
  return byAccount ? { registration: byAccount, matchedByEmail: false as const } : null;
}
