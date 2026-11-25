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
import { inngest } from '@/inngest/client';
import { findIdsByEmail } from '@/lib/people/email-match';
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import {
  BADGE_SCAN_SHARING_PURPOSE,
  badgeScanChoiceSource,
  latestBadgeScanChoiceTime,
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
  /**
   * The registration this consent came with. Lets a badge-scan opt-out that
   * couldn't be written be retried by a background job (see
   * recordLostBadgeScanOptOut) without putting the email in the job.
   */
  registrationId?: string | null;
  /**
   * When the attendee submitted the form: taken at the start of the action,
   * before the registration or seat claim commits. A lost opt-out's retry is
   * dated from this, so a transfer or privacy-page choice made after the
   * submit, even before consent capture runs, is never treated as older than
   * the opt-out (#329 r4689090067, r4689212152).
   */
  submittedAt: Date;
  /**
   * The attendee's latest badge-scan stamp, read when the form was submitted
   * (badgeScanReferenceAtSubmit): null when they had none, undefined when it
   * wasn't read. A choice stamped after it was made after the submit, since
   * stamps only grow per attendee. Undefined means an opt-out is always
   * recorded (#329 r4690143370).
   */
  choicesBefore?: Date | null;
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
  // When the attendee made these choices: the form submit, before the
  // registration committed and before any consent write or lock wait (see
  // submittedAt).
  const requestedAt = input.submittedAt;
  const sourceIp =
    input.sourceIp === undefined
      ? ((await resolveConsentSourceIp()) ?? null)
      : input.sourceIp;
  const optOutLost = !(await captureBadgeScanChoiceAfterRegistration(input, sourceIp, requestedAt));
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
  sourceIp: string | null,
  requestedAt: Date
): Promise<boolean> {
  if (typeof input.badgeScanOptOut !== 'boolean') return true;
  // A choice made after the submit stands over this opt-out. "After" is
  // judged against the attendee's latest badge-scan stamp read at the submit,
  // never against any instance's clock (CodeRabbit r4689992633,
  // r4690143370). With no reference, the opt-out is always recorded.
  const choicesBefore = input.choicesBefore;
  const after = choiceBound(choicesBefore);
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
        // Only where nothing has said no yet: no badge-scan choice and no
        // sponsor-sharing refusal or withdrawal.
        if (current.basis === 'not-disclosed' || current.basis === 'sponsor-sharing-granted') {
          await recordBadgeScanSharingChoice(tx, { ...choice, via: 'registration' });
        }
      });
      return true;
    }
    await writeTurningSharingOff(
      input,
      async (db) => {
        // Under the lock, the same rule as the retry: a privacy-page choice
        // saved after the submit stands (CodeRabbit r4689764380).
        if (after && badgeScanChoiceSince(await readSponsorConsentRows(db, input), after)) return;
        await recordBadgeScanSharingChoice(db, { ...choice, via: 'registration' });
      },
      'badge-scan opt-out',
      lockBadgeScanChoice
    );
    return true;
  } catch (error) {
    if (!choice.sharing) {
      // The attendee asked not to share and it couldn't be recorded under the
      // lock, so scans follow the earlier state until it is: off for a holder
      // with no earlier rows, on only after an earlier "share". A durable job
      // retries the opt-out until it lands (owner decision 2026-11-24, #329
      // r4683800289). Without one queued, the stable code is the alert to
      // record it by hand.
      const queued = input.registrationId
        ? await enqueueLostBadgeScanOptOut({
            registrationId: input.registrationId,
            eventId: input.eventId,
            requestedAt: requestedAt.toISOString(),
            ...(choicesBefore === undefined
              ? {}
              : { choicesBefore: choicesBefore ? choicesBefore.toISOString() : null }),
          })
        : false;
      if (queued) {
        log.warn('BADGE_SCAN_OPT_OUT_RETRY_QUEUED: a badge-scan opt-out from registration failed and will be retried', {
          code: 'BADGE_SCAN_OPT_OUT_RETRY_QUEUED',
          eventId: input.eventId,
          registrationId: input.registrationId,
          errorName: error instanceof Error ? error.name : 'unknown',
        });
      } else {
        log.error('BADGE_SCAN_OPT_OUT_LOST: a badge-scan opt-out from registration was not recorded', error, {
          code: 'BADGE_SCAN_OPT_OUT_LOST',
          eventId: input.eventId,
          attendee: redactEmail(input.attendeeEmail),
        });
      }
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
  // Only a grant that is still standing lifts it. A withdrawn grant never
  // does, even when skewed clocks stamped it after its own withdrawal
  // (CodeRabbit r4689764408).
  return !sharing.some(
    (row) => row.granted && !row.withdrawnAt && row.createdAt.getTime() > lastWithdrawal
  );
}

/**
 * Whether a badge-scan choice recorded after `since` stands over an opt-out
 * made at `since`. A "share" a registration form recorded (its box left
 * unchecked, the default) doesn't: a second registration must not cancel an
 * opt-out that is still waiting to be saved (CodeRabbit r4689764424). A
 * privacy-page choice does, and so does any later "Don't share".
 */
/**
 * The stamp a later choice must be after: the latest badge-scan stamp read at
 * the submit, or the epoch when the attendee had none (any row then counts as
 * later). Null when there is no reference: then nothing supersedes the
 * opt-out, the privacy-safe side, since comparing against a clock could
 * leave sharing on (r4690143370).
 */
function choiceBound(choicesBefore: Date | null | undefined): Date | null {
  if (choicesBefore === undefined) return null;
  return choicesBefore ?? new Date(0);
}

/**
 * The attendee's latest badge-scan stamp, for a registration that opts out:
 * read when the form is submitted, before anything is written, and passed to
 * consent capture as choicesBefore. Undefined when there's no opt-out, no
 * event yet, or the read fails (capture then always records the opt-out).
 */
export async function badgeScanReferenceAtSubmit(input: {
  eventId: string | null | undefined;
  attendeeEmail: string;
  badgeScanOptOut?: boolean;
}): Promise<Date | null | undefined> {
  if (input.badgeScanOptOut !== true || !input.eventId) return undefined;
  try {
    return await latestBadgeScanChoiceTime(prisma, input.eventId, input.attendeeEmail);
  } catch (error) {
    log.warn('Badge-scan reference read at submit failed; an opt-out will be recorded regardless', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return undefined;
  }
}

export function badgeScanChoiceSince(
  rows: ReadonlyArray<Pick<AttendeeConsentRow, 'purpose' | 'granted' | 'createdAt' | 'scope'>>,
  since: Date
): boolean {
  return rows.some(
    (row) =>
      row.purpose === BADGE_SCAN_SHARING_PURPOSE &&
      row.createdAt.getTime() > since.getTime() &&
      !(row.granted && badgeScanChoiceSource(row) === 'registration')
  );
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

/** Background event that retries a registration's lost badge-scan opt-out. */
export const BADGE_SCAN_OPT_OUT_RETRY_EVENT = 'consent/badge-scan-opt-out.retry' as const;

/**
 * A badge-scan opt-out to retry. No email: the job reads it from the
 * registration, so attendee contact details never leave the database.
 */
export type LostBadgeScanOptOut = {
  registrationId: string;
  eventId: string;
  /** When the opt-out was made (ISO); dates the transfer check. */
  requestedAt: string;
  /**
   * The attendee's latest badge-scan stamp at the submit (ISO), or null when
   * they had none. A badge-scan choice stamped after it stands over the
   * opt-out. Absent when it wasn't read: the retry then records the opt-out
   * regardless (r4690143370).
   */
  choicesBefore?: string | null;
};

/** Queue the retry job. Returns false when the job couldn't be queued. */
export async function enqueueLostBadgeScanOptOut(job: LostBadgeScanOptOut): Promise<boolean> {
  try {
    await inngest.send({
      name: BADGE_SCAN_OPT_OUT_RETRY_EVENT,
      data: job,
      id: `badge-scan-opt-out-${job.registrationId}-${job.requestedAt}`,
    });
    return true;
  } catch (error) {
    log.error('Badge-scan opt-out retry could not be queued', {
      registrationId: job.registrationId,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
}

export type LostBadgeScanOptOutResult =
  | 'recorded'
  | 'superseded'
  | 'holder-changed'
  | 'registration-gone';

/**
 * Record a registration's badge-scan opt-out that couldn't be written when
 * the attendee registered. The background job calls this and retries until
 * it returns: a failed write throws, so the job runs it again.
 *
 * Under the attendee's exclusive consent lock, it records "Don't share"
 * unless a badge-scan choice was recorded after the opt-out (on the privacy
 * page), which then stands. It records nothing once the badge has a new
 * holder (a transfer after the opt-out): the new holder never made that
 * choice, and with no rows of their own they share nothing until they turn
 * it on.
 */
export async function recordLostBadgeScanOptOut(
  job: LostBadgeScanOptOut
): Promise<LostBadgeScanOptOutResult> {
  const requestedAt = new Date(job.requestedAt);
  if (Number.isNaN(requestedAt.getTime())) {
    throw new Error('Badge-scan opt-out retry has an invalid requestedAt');
  }
  const registration = await prisma.registration.findUnique({
    where: { id: job.registrationId },
    select: {
      eventId: true,
      email: true,
      clerkUserId: true,
      transferredAt: true,
      event: { select: { name: true } },
    },
  });
  if (!registration || registration.eventId !== job.eventId) return 'registration-gone';
  if (registration.transferredAt && registration.transferredAt > requestedAt) {
    return 'holder-changed';
  }
  const attendee = { eventId: job.eventId, attendeeEmail: registration.email };
  let result: LostBadgeScanOptOutResult = 'recorded';
  await writeTurningSharingOff(
    attendee,
    async (db) => {
      // Re-read the holder under the attendee's lock, FOR SHARE, as a badge
      // scan does: a transfer that committed after the read above is seen,
      // and one that starts now waits until this commits (CodeRabbit
      // r4689764415).
      const [holder] = await db.$queryRaw<
        Array<{ eventId: string; email: string; transferredAt: Date | null }>
      >`SELECT "eventId", "email", "transferredAt" FROM "Registration" WHERE "id" = ${job.registrationId} FOR SHARE`;
      if (!holder || holder.eventId !== job.eventId) {
        result = 'registration-gone';
        return;
      }
      if (
        (holder.transferredAt && holder.transferredAt > requestedAt) ||
        normalizeConsentEmail(holder.email) !== normalizeConsentEmail(registration.email)
      ) {
        result = 'holder-changed';
        return;
      }
      const bound = choiceBound(
        job.choicesBefore === undefined ? undefined : job.choicesBefore === null ? null : new Date(job.choicesBefore)
      );
      if (bound && badgeScanChoiceSince(await readSponsorConsentRows(db, attendee), bound)) {
        result = 'superseded';
        return;
      }
      await recordBadgeScanSharingChoice(db, {
        ...attendee,
        clerkUserId: registration.clerkUserId,
        sharing: false,
        eventName: registration.event?.name ?? 'this event',
        sourceIp: null,
        via: 'opt-out-retry',
      });
      result = 'recorded';
    },
    'badge-scan opt-out retry',
    lockBadgeScanChoice
  );
  return result;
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
 * The signed-in person's own registration for an event, for the privacy page
 * and its actions.
 *
 * Consent belongs to the person whose email is on the registration, so the
 * only match is the signed-in email, compared literally (findIdsByEmail,
 * never ILIKE). A registration linked to the account by Clerk user id alone
 * may be one the user bought for a colleague under the colleague's email, so
 * it is never used: a buyer can't manage a colleague's choices (owner
 * decision 2026-11-24, #329 r4685401770).
 */
export async function findOwnRegistrationForConsent(input: {
  eventId: string;
  user: { id: string; email?: string | null };
}) {
  // One status rule for the page and its actions, so the page never shows a
  // registration the actions would refuse, or the reverse.
  const statusFilter = { status: { in: [...CONSENT_SUBJECT_STATUSES] } };
  const ids = input.user.email
    ? await findIdsByEmail('Registration', input.eventId, [input.user.email])
    : [];
  // The ids were matched by email in a separate read, so a transfer that
  // commits in between leaves an id whose row now holds someone else's
  // address. Take the newest eligible row still under the signed-in email,
  // skipping any that moved, so a transferred newer row doesn't hide an
  // older one that is still the attendee's (CodeRabbit r4689764435).
  const signedInEmail = normalizeConsentEmail(input.user.email ?? '');
  let remaining = ids;
  while (remaining.length > 0) {
    const newest = await prisma.registration.findFirst({
      where: { id: { in: remaining }, ...statusFilter },
      orderBy: { createdAt: 'desc' },
      select: CONSENT_REGISTRATION_SELECT,
    });
    if (!newest) return null;
    if (normalizeConsentEmail(newest.email) === signedInEmail) {
      return { registration: newest };
    }
    remaining = remaining.filter((id) => id !== newest.id);
  }
  return null;
}
