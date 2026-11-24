/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Server-only helpers for sponsor consent: request IP + best-effort capture
 * after registration so a consent write never fails the ticket purchase.
 */

import { createLogger, redactEmail } from "@/lib/logger";
import { headers } from 'next/headers';
import { prisma } from '@/lib/db';
import { findIdsByEmail } from '@/lib/people/email-match';
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import {
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  currentBadgeScanSharing,
  currentSponsorConsentStatus,
  readSponsorConsentRows,
  type AttendeeConsentRow,
  lockBadgeScanChoice,
  lockSponsorConsentForWithdrawal,
  normalizeConsentEmail,
  recordBadgeScanSharingChoice,
  recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_VERSION,
  SPONSOR_DATA_SHARING_PURPOSE,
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
  const optOutLost = !(await captureBadgeScanChoiceAfterRegistration(input, sourceIp));
  await captureSponsorSharingAfterRegistration(input, sourceIp, optOutLost);
}

async function captureSponsorSharingAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null,
  badgeOptOutLost: boolean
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
    if (record.granted) {
      // The attendee also said "Don't share" on badge scans, and that row
      // didn't land. A grant without it would leave scans sharing, so fail
      // closed: record neither.
      if (badgeOptOutLost) {
        log.error('Sponsor consent grant not recorded: the badge-scan opt-out beside it was lost');
        return;
      }
      await recordSponsorGrantUnlessWithdrawn(input, record);
      return;
    }
    await recordRegistrationRefusal(input, record);
  } catch (error) {
    log.error('Sponsor consent capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
  }
}

/**
 * Record the badge-scan choice the registration form showed. Separate from
 * sponsor-sharing consent and its own failure domain: neither fails the
 * registration. Returns false only when an opt-out couldn't be recorded.
 *
 * "Share" is recorded only for an email with no badge-scan choice or
 * sponsor-sharing refusal yet: the form's email is unverified, and the
 * privacy page requires a matched sign-in to turn sharing back on.
 */
async function captureBadgeScanChoiceAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null
): Promise<boolean> {
  if (typeof input.badgeScanOptOut !== 'boolean') return true;
  const choice = {
    eventId: input.eventId,
    attendeeEmail: input.attendeeEmail,
    clerkUserId: input.clerkUserId,
    sharing: !input.badgeScanOptOut,
    eventName: input.eventName,
    sourceIp,
  };
  try {
    if (choice.sharing) {
      // The state check and the "share" row commit under the attendee's
      // exclusive consent lock, the one every opt-out write takes, so an
      // opt-out can't land between them and be buried under a newer "share".
      await withAttendeeConsentLock(input, async (tx) => {
        const current = currentBadgeScanSharing(await readSponsorConsentRows(tx, input));
        if (current.basis === 'default') await recordBadgeScanSharingChoice(tx, choice);
      });
      return true;
    }
    await writeTurningSharingOff(input, (db) => recordBadgeScanSharingChoice(db, choice), 'badge-scan opt-out', lockBadgeScanChoice);
    return true;
  } catch (error) {
    if (!choice.sharing) {
      // The attendee asked not to share and it couldn't be recorded under the
      // lock, so scans follow the earlier state (an earlier "share", or the
      // default) until it is. A stable code so operations can alert on it and
      // record the opt-out by hand (CodeRabbit r4683800289).
      log.error('BADGE_SCAN_OPT_OUT_LOST: a badge-scan opt-out from registration was not recorded', error, {
        code: 'BADGE_SCAN_OPT_OUT_LOST',
        eventId: input.eventId,
        attendee: redactEmail(input.attendeeEmail),
      });
    } else {
      log.error('Badge-scan choice capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
    }
    return choice.sharing;
  }
}

/** Lock bounds for a registration's consent write (as the privacy actions use). */
const REGISTRATION_CONSENT_TX = { maxWait: 10_000, timeout: 15_000 } as const;

/** Run `work` in one transaction holding the attendee's exclusive consent lock. */
async function withAttendeeConsentLock<T>(
  input: { eventId: string; attendeeEmail: string },
  work: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockBadgeScanChoice(tx, input.eventId, input.attendeeEmail);
    return work(tx);
  }, REGISTRATION_CONSENT_TX);
}

/**
 * Whether a privacy-page withdrawal still stands: a grant was withdrawn, and
 * no grant was recorded after that. Later refusals (boxes left unchecked)
 * don't lift it (CodeRabbit r4685772583). A grant recorded after the
 * withdrawal could only come from the privacy page or a matched sign-in,
 * because this check blocks every other one, so it does lift it.
 */
export function sponsorWithdrawalInForce(
  rows: ReadonlyArray<Pick<AttendeeConsentRow, 'purpose' | 'granted' | 'withdrawnAt' | 'createdAt'>>
): boolean {
  const sharing = rows.filter((row) => row.purpose === SPONSOR_DATA_SHARING_PURPOSE);
  const lastWithdrawal = Math.max(
    0,
    ...sharing.filter((row) => row.granted && row.withdrawnAt).map((row) => row.withdrawnAt!.getTime())
  );
  if (lastWithdrawal === 0) return false;
  return !sharing.some((row) => row.granted && row.createdAt.getTime() > lastWithdrawal);
}

/**
 * Record the registration form's sponsor-sharing grant, unless a privacy-page
 * withdrawal still stands (sponsorWithdrawalInForce) and this registration
 * doesn't carry a matched sign-in (an account that has verified this email).
 * The form's email is unverified, so it can't undo a deliberate withdrawal,
 * the same rule the privacy page applies. A refusal (a box left unchecked,
 * say on a checkout that was abandoned) doesn't block a later grant on its
 * own: it was never a deliberate choice to stop sharing (r4685400853). The
 * check and the grant commit under the attendee's exclusive consent lock, so
 * a withdrawal landing in between is seen. A failed sign-in check counts as
 * no match (fail closed).
 */
async function recordSponsorGrantUnlessWithdrawn(
  input: CaptureRegistrationConsentInput,
  record: Parameters<typeof recordSponsorDataSharingConsent>[1]
): Promise<void> {
  const withdrawnBefore = sponsorWithdrawalInForce;
  // The sign-in check is a provider call, so it runs before the lock, and
  // only when a withdrawal is already on record. A withdrawal that first
  // appears inside the lock counts as unmatched.
  let matchedSignIn = false;
  if (input.clerkUserId && withdrawnBefore(await readSponsorConsentRows(prisma, input))) {
    try {
      const owners = await findUserIdsWithVerifiedEmail(normalizeConsentEmail(input.attendeeEmail));
      matchedSignIn = owners.includes(input.clerkUserId);
    } catch (error) {
      log.warn('Sponsor consent grant: sign-in match check failed; treating as unmatched', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  const recorded = await withAttendeeConsentLock(input, async (tx) => {
    if (!matchedSignIn && withdrawnBefore(await readSponsorConsentRows(tx, input))) return false;
    await recordSponsorDataSharingConsent(tx, record);
    return true;
  });
  if (!recorded) {
    log.warn('Sponsor consent grant not recorded: an earlier withdrawal stands and the registration has no matched sign-in');
  }
}

/** Thrown inside a refusal's transaction when it needs the event key after all. */
class RefusalNeedsEventLock extends Error {}

/**
 * Record the registration form's sponsor-sharing refusal (the box left
 * unchecked, the default). Every refusal takes this attendee's exclusive key:
 * with no badge-scan choice a refusal turns badge scans off, and scans hold
 * that key shared. Only a refusal that ends an active grant also takes the
 * event key, because the consented-attendee export reads grants under that
 * key held exclusive (up to 30s); a first refusal changes nothing the export
 * reads, so it must not queue behind a running export (r4685400014). A grant
 * that lands between the read and the lock is seen inside the lock, and the
 * refusal is redone with both keys.
 */
async function recordRegistrationRefusal(
  input: CaptureRegistrationConsentInput,
  record: Parameters<typeof recordSponsorDataSharingConsent>[1]
): Promise<void> {
  const write = (db: Prisma.TransactionClient | typeof prisma) => recordSponsorDataSharingConsent(db, record);
  let endsGrant = true; // can't tell: take both keys
  try {
    endsGrant = currentSponsorConsentStatus(await readSponsorConsentRows(prisma, input)).active;
  } catch (error) {
    log.warn('Sponsor consent status read failed; recording the refusal under both keys', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
  if (!endsGrant) {
    try {
      await writeTurningSharingOff(
        input,
        async (db) => {
          if (currentSponsorConsentStatus(await readSponsorConsentRows(db, input)).active) {
            throw new RefusalNeedsEventLock();
          }
          await write(db);
        },
        'sponsor consent refusal',
        lockBadgeScanChoice
      );
      return;
    } catch (error) {
      if (!(error instanceof RefusalNeedsEventLock)) throw error;
    }
  }
  await writeTurningSharingOff(input, write, 'sponsor consent refusal');
}

/** Attempts at a locked write that turns sharing off, each one whole. */
const LOCKED_OFF_WRITE_ATTEMPTS = 2;

/**
 * Write a record that turns sharing off while holding `lock`, so no badge
 * scan (or export) can disclose on the old state after it commits. The lock
 * is never skipped: a write without it could commit while a scan that read
 * sharing as on is still disclosing. A failed attempt is retried whole
 * (lock and write together); after the last one this throws.
 */
async function writeTurningSharingOff(
  input: { eventId: string; attendeeEmail: string },
  write: (db: Prisma.TransactionClient | typeof prisma) => Promise<unknown>,
  what: string,
  lock: typeof lockSponsorConsentForWithdrawal = lockSponsorConsentForWithdrawal
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await prisma.$transaction(
        async (tx) => {
          await lock(tx, input.eventId, input.attendeeEmail);
          await write(tx);
        },
        // Outlasts the sponsor export's 30s hold on the event's consent lock.
        { maxWait: 10_000, timeout: 45_000 }
      );
      return;
    } catch (error) {
      // Escalating to both keys isn't a failure to retry under the same lock.
      if (attempt >= LOCKED_OFF_WRITE_ATTEMPTS || error instanceof RefusalNeedsEventLock) throw error;
      log.warn(`Locked ${what} failed; retrying it whole`, { errorName: error instanceof Error ? error.name : 'unknown' });
    }
  }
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
  // Only when the account carries exactly one registration: a buyer's
  // account can carry their own and a colleague's, and picking one would
  // act on the wrong person's choices.
  const byAccount = await prisma.registration.findMany({
    where: { eventId: input.eventId, clerkUserId: input.user.id, ...statusFilter },
    orderBy: { createdAt: 'desc' },
    take: 2,
    select: CONSENT_REGISTRATION_SELECT,
  });
  return byAccount.length === 1 ? { registration: byAccount[0], matchedByEmail: false as const } : null;
}
