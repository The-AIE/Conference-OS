/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { trustedClientAddress } from '@/lib/client-address';

/**
 * Server-only helpers for sponsor consent: request IP + best-effort capture
 * after registration so a consent write never fails the ticket purchase.
 */

import { createHash } from 'node:crypto';
import { createLogger, redactEmail } from "@/lib/logger";
import { headers } from 'next/headers';
import { prisma } from '@/lib/db';
import { inngest } from '@/inngest/client';
import { findIdsByEmail } from '@/lib/people/email-match';
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import { actorVerifiedEmails, type VerifiedEmailSource } from '@/lib/identity/verified-emails';
import { effectiveInventoryExpiresAt, INVENTORY_RESERVATION_SELECT, type InventoryReservation } from '@/lib/ticketing/inventory-policy';
import {
  BADGE_SCAN_SHARING_PURPOSE,
  badgeScanChoiceSource,
  latestBadgeScanChoiceTime,
  latestSponsorSharingTime,
  sponsorSharingAnswerSince,
  buildDefaultSponsorConsentScope,
  buildSponsorConsentText,
  currentBadgeScanSharing,
  currentSponsorConsentStatus,
  readSponsorConsentRows,
  type AttendeeConsentRow,
  lockBadgeScanChoice,
  lockSponsorConsentForDisclosure,
  lockSponsorConsentForWithdrawal,
  normalizeConsentEmail,
  recordBadgeScanSharingChoice,
  recordSponsorDataSharingConsent,
  SPONSOR_CONSENT_VERSION,
  SPONSOR_DATA_SHARING_PURPOSE,
} from '@/lib/sponsor-consent';
import type { Prisma } from '@prisma/client';

const log = createLogger("lib-sponsor-consent-server");

/** Client address from the shared trusted-proxy resolver. */
export async function resolveConsentSourceIp(): Promise<string | undefined> {
  try {
    const requestHeaders = await headers();
    return trustedClientAddress({ headers: requestHeaders }) ?? undefined;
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
   * The attendee's latest badge-scan and sponsor-sharing stamps, read when
   * the form was submitted (badgeScanReferenceAtSubmit); each null when they
   * had none, the whole reference undefined when it wasn't read. A choice
   * stamped after one was made after the submit, since stamps only grow per
   * attendee. Undefined means an opt-out is always recorded (#329
   * r4690143370), and a deferred grant yields to any sponsor-sharing answer.
   */
  choicesBefore?: SubmitConsentReference;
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
  const optOut = await captureBadgeScanChoiceAfterRegistration(input, sourceIp, requestedAt);
  await captureSponsorSharingAfterRegistration(input, sourceIp, optOut);
}

async function captureSponsorSharingAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null,
  badgeOptOut: BadgeScanCaptureOutcome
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
      // didn't land. A grant without it would leave scans sharing, so it
      // waits for the opt-out: the queued retry records the grant once the
      // opt-out has landed (#329 r4691119680). With no retry queued, neither
      // is recorded (fail closed).
      if (badgeOptOut === 'queued') {
        log.warn('Sponsor consent grant deferred: it is recorded after the queued badge-scan opt-out lands');
        return;
      }
      if (badgeOptOut === 'lost') {
        log.error('Sponsor consent grant not recorded: the badge-scan opt-out beside it was lost');
        return;
      }
      // Bounded by the submit-time reference when there is one: a
      // sponsor-sharing answer saved after it stands (r4697804096).
      await recordSponsorGrantUnlessWithdrawn(input, record, input.choicesBefore?.sponsorSharing);
      return;
    }
    await recordRegistrationRefusal(input, record);
  } catch (error) {
    log.error('Sponsor consent capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
  }
}

/** What became of the form's badge-scan choice. */
type BadgeScanCaptureOutcome = 'done' | 'queued' | 'lost';

/**
 * Record the badge-scan choice the registration form showed. Separate from
 * sponsor-sharing consent and its own failure domain: neither fails the
 * registration. 'queued' or 'lost' only when an opt-out couldn't be recorded
 * (queued: a retry job will record it).
 *
 * "Share" is recorded only for an email with no badge-scan choice or
 * sponsor-sharing refusal yet: the form's email is unverified, and the
 * privacy page requires a matched sign-in to turn sharing back on.
 */
async function captureBadgeScanChoiceAfterRegistration(
  input: CaptureRegistrationConsentInput,
  sourceIp: string | null,
  requestedAt: Date
): Promise<BadgeScanCaptureOutcome> {
  if (typeof input.badgeScanOptOut !== 'boolean') return 'done';
  // A choice made after the submit stands over this opt-out. "After" is
  // judged against the attendee's latest badge-scan stamp read at the submit,
  // never against any instance's clock. With no reference, the opt-out is
  // always recorded.
  const choicesBefore = input.choicesBefore;
  const after = choiceBound(choicesBefore?.badgeScan);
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
      // A holder who was never shown the disclosure (another registration
      // here under this email: a transfer, an import, an unpaid or reserved
      // seat) stays off until they turn it on, and this form's email is
      // unverified, so its default "share" counts for them only with a
      // matched sign-in (#329 r4691118447). The sign-in check is a provider
      // call, so it runs before the lock and only when it can matter.
      let matchedSignIn = false;
      if (input.clerkUserId && (await otherConsentHolder(prisma, input))) {
        matchedSignIn = await signInVerifiedEmail(input.clerkUserId, input.attendeeEmail);
      }
      // The state check and the "share" row commit under the attendee's
      // exclusive consent lock, the one every opt-out write takes, so an
      // opt-out can't land between them and be buried under a newer "share".
      await withAttendeeConsentLock(input, async (tx) => {
        const current = currentBadgeScanSharing(await readSponsorConsentRows(tx, input));
        // Only where nothing has said no yet: no badge-scan choice and no
        // sponsor-sharing refusal or withdrawal. A sponsor-sharing grant may
        // be another holder's, so it gets the same holder check: without a
        // matched sign-in, this form must not turn their grant into an
        // explicit badge-scan choice.
        if (current.basis !== 'sponsor-sharing-granted' && current.basis !== 'not-disclosed') return;
        if (!matchedSignIn && (await otherConsentHolder(tx, input))) {
          log.warn('Badge-scan "share" not recorded: another registration here holds this email and the form has no matched sign-in');
          return;
        }
        await recordBadgeScanSharingChoice(tx, { ...choice, via: 'registration' });
      });
      return 'done';
    }
    await writeTurningSharingOff(
      input,
      async (db) => {
        // Under the lock, the same rule as the retry: a privacy-page choice
        // saved after the submit stands.
        if (after && badgeScanChoiceSince(await readSponsorConsentRows(db, input), after)) return;
        await recordBadgeScanSharingChoice(db, { ...choice, via: 'registration' });
      },
      'badge-scan opt-out',
      lockBadgeScanChoice
    );
    return 'done';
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
            holderDigest: badgeScanOptOutHolderDigest(input.registrationId, input.attendeeEmail),
            ...(choicesBefore === undefined
              ? {}
              : { choicesBefore: choicesBefore.badgeScan ? choicesBefore.badgeScan.toISOString() : null }),
            // A grant made beside this opt-out waits for it: the retry
            // records the grant once the opt-out lands, unless
            // a sponsor-sharing answer stamped after the submit is on record
            // by then. The reference is the one read at the submit, before
            // any write was tried.
            ...(input.sponsorDataSharingConsent === true
              ? {
                  grantSponsorSharing: {
                    sponsorTierIds: input.sponsorTierIds ?? 'all',
                    ...(choicesBefore === undefined
                      ? {}
                      : {
                          sharingBefore: choicesBefore.sponsorSharing
                            ? choicesBefore.sponsorSharing.toISOString()
                            : null,
                        }),
                  },
                }
              : {}),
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
        log.error('BADGE_SCAN_OPT_OUT_LOST: a badge-scan opt-out from registration was not recorded', {
          code: 'BADGE_SCAN_OPT_OUT_LOST',
          eventId: input.eventId,
          registrationId: input.registrationId ?? null,
          attendee: redactEmail(input.attendeeEmail),
          errorName: error instanceof Error ? error.name : 'unknown',
        });
      }
      return queued ? 'queued' : 'lost';
    }
    log.error('Badge-scan choice capture failed (registration still complete):', error instanceof Error ? error.name : 'unknown');
    return 'done';
  }
}

/**
 * Whether another registration for this event, one a holder can manage
 * consent for, already carries this email: a holder this form's disclosure
 * never reached. An active one would have blocked the registration
 * (assertNoActiveRegistration), so this is mostly an unpaid seat, or a holder
 * from a transfer or an import. An unclaimed group seat is not a holder: it
 * carries the buyer's email only until someone claims it.
 */
async function otherConsentHolder(
  db: Prisma.TransactionClient | typeof prisma,
  input: { eventId: string; attendeeEmail: string; registrationId?: string | null }
): Promise<boolean> {
  const ids = await findIdsByEmail('Registration', input.eventId, [input.attendeeEmail], db);
  const others = ids.filter((id) => id !== input.registrationId);
  if (others.length === 0) return false;
  const count = await db.registration.count({
    where: { id: { in: others }, status: { in: [...CONSENT_SUBJECT_STATUSES] }, ...NOT_UNCLAIMED_GROUP_SEAT },
  });
  return count > 0;
}

/** Whether `clerkUserId` has verified `email`. A failed check counts as no (fail closed). */
async function signInVerifiedEmail(clerkUserId: string, email: string): Promise<boolean> {
  try {
    return (await findUserIdsWithVerifiedEmail(normalizeConsentEmail(email))).includes(clerkUserId);
  } catch (error) {
    log.warn('Consent: sign-in match check failed; treating as unmatched', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return false;
  }
}

/** Lock bounds for a registration's consent write (as the privacy actions use). */
const REGISTRATION_CONSENT_TX = { maxWait: 10_000, timeout: 15_000 } as const;

/** Bounds for a write that also takes the event key: outlasts the sponsor export's 30s hold on it. */
const EVENT_KEY_CONSENT_TX = { maxWait: 10_000, timeout: 45_000 } as const;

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
 * don't lift it. A grant recorded after the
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
  // does, even when skewed clocks stamped it after its own withdrawal.
  return !sharing.some(
    (row) => row.granted && !row.withdrawnAt && row.createdAt.getTime() > lastWithdrawal
  );
}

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

/** The registration actions' email check, so a submit they would refuse never takes a lock. */
const SUBMIT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The attendee's latest consent stamps at the submit; see badgeScanReferenceAtSubmit. */
export type SubmitConsentReference = {
  /** Latest badge-scan stamp, or null when they had none. */
  badgeScan: Date | null;
  /** Latest sponsor-sharing stamp (grant, refusal or withdrawal), or null. */
  sponsorSharing: Date | null;
};

/**
 * The attendee's latest badge-scan and sponsor-sharing stamps, for a
 * registration that opts out: read when the form is submitted, before
 * anything is written, and passed to consent capture as choicesBefore. A
 * deferred sponsor-sharing grant is judged against the second, so an answer
 * on another form made while this one's writes were failing still stands.
 * Undefined when there's no opt-out, no event yet, or
 * the read fails (capture then always records the opt-out, and a deferred
 * grant yields to any sponsor-sharing answer).
 *
 * Read under the attendee's key SHARED (as a booth scan holds it). Every
 * badge-scan choice is stamped and written under that key exclusive, so a
 * privacy-page "share" still in flight commits before the read and counts as
 * earlier than this opt-out, and one that starts later waits for this brief
 * read and is stamped after it (#329). The actions call it only
 * after their bot check, and it refuses a missing event or a malformed email
 * before opening a transaction. Shared, not exclusive: it still runs before
 * the registration is validated, and an exclusive hold would let a script
 * posting someone's email stall that attendee's booth scans; shared holds
 * never block a scan, and PostgreSQL queues them behind a waiting writer so
 * they can't starve one. Short waits: a lock that can't be had
 * in time means no reference, which records the opt-out regardless.
 */
export async function badgeScanReferenceAtSubmit(input: {
  eventId: string | null | undefined;
  attendeeEmail: string;
  badgeScanOptOut?: boolean;
}): Promise<SubmitConsentReference | undefined> {
  if (input.badgeScanOptOut !== true) return undefined;
  const eventId = typeof input.eventId === 'string' ? input.eventId : '';
  const email = typeof input.attendeeEmail === 'string' ? normalizeConsentEmail(input.attendeeEmail) : '';
  // A submit the action will refuse opens no transaction and takes no lock.
  if (!eventId.trim() || !SUBMIT_EMAIL.test(email)) return undefined;
  try {
    return await prisma.$transaction(
      async (tx) => {
        await lockSponsorConsentForDisclosure(tx, eventId, input.attendeeEmail);
        return {
          badgeScan: await latestBadgeScanChoiceTime(tx, eventId, input.attendeeEmail),
          sponsorSharing: await latestSponsorSharingTime(tx, eventId, input.attendeeEmail),
        };
      },
      { maxWait: 5_000, timeout: 10_000 }
    );
  } catch (error) {
    log.warn('Badge-scan reference read at submit failed; an opt-out will be recorded regardless', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return undefined;
  }
}

/**
 * Whether a badge-scan choice recorded after `since` stands over an opt-out
 * made at `since`. A "share" a registration form recorded (its box left
 * unchecked, the default) doesn't: a second registration must not cancel an
 * opt-out that is still waiting to be saved. A
 * privacy-page choice does, and so does any later "Don't share".
 */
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
  input: Pick<CaptureRegistrationConsentInput, 'eventId' | 'attendeeEmail' | 'clerkUserId'>,
  record: Parameters<typeof recordSponsorDataSharingConsent>[1],
  /**
   * The submit-time reference the grant must be newer than: any
   * sponsor-sharing answer stamped after it stands, checked under the lock.
   * Null means none was on record at the submit. Undefined when no reference
   * was read (r4697804096).
   */
  answersAfter?: Date | null,
  /** For a retry: why the badge's holder no longer allows the grant, read under the lock. */
  holderUnderLock?: (
    tx: Prisma.TransactionClient
  ) => Promise<'registration-gone' | 'holder-changed' | 'registration-inactive' | null>
): Promise<'recorded' | 'withdrawn' | 'superseded' | 'registration-gone' | 'holder-changed' | 'registration-inactive'> {
  // The sign-in check is a provider call, so it runs before the lock, and
  // only when a withdrawal is already on record. A withdrawal that first
  // appears inside the lock counts as unmatched.
  const matchedSignIn =
    input.clerkUserId && sponsorWithdrawalInForce(await readSponsorConsentRows(prisma, input))
      ? await signInVerifiedEmail(input.clerkUserId, input.attendeeEmail)
      : false;
  const result = await withAttendeeConsentLock(input, async (tx) => {
    const changed = holderUnderLock ? await holderUnderLock(tx) : null;
    if (changed) return changed;
    const rows = await readSponsorConsentRows(tx, input);
    if (answersAfter !== undefined && sponsorSharingAnswerSince(rows, answersAfter)) return 'superseded' as const;
    if (!matchedSignIn && sponsorWithdrawalInForce(rows)) return 'withdrawn' as const;
    await recordSponsorDataSharingConsent(tx, record);
    return 'recorded' as const;
  });
  if (result === 'withdrawn') {
    log.warn('Sponsor consent grant not recorded: an earlier withdrawal stands and the registration has no matched sign-in');
  } else if (result === 'superseded') {
    log.warn('Sponsor consent grant not recorded: a newer sponsor-sharing answer is on record');
  }
  return result;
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
  // Only the event key can be held long: the sponsor export holds it up to
  // 30s, so a write that takes it waits that out. A write under the
  // attendee's key alone (lockBadgeScanChoice) waits only for that
  // attendee's scans and choices, so it gets the registration bounds and
  // can't hold a registration's response for the export's sake (#329
  // r4691120033).
  const bounds = lock === lockBadgeScanChoice ? REGISTRATION_CONSENT_TX : EVENT_KEY_CONSENT_TX;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await prisma.$transaction(
        async (tx) => {
          await lock(tx, input.eventId, input.attendeeEmail);
          await write(tx);
        },
        bounds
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
   * badgeScanOptOutHolderDigest of the registration's email at the submit.
   * The retry records nothing once the registration's email no longer
   * matches it, whether it changed by transfer or by an edit (#329
   * r4691120633). Without it, the retry falls back to the transfer check.
   */
  holderDigest?: string;
  /**
   * The sponsor-sharing grant the same form made, recorded by the retry once
   * the opt-out has landed (#329 r4691119680). `sharingBefore` is the
   * attendee's latest sponsor-sharing stamp at the submit (ISO), or
   * null when they had none; any sponsor-sharing answer stamped after it is
   * newer than this grant and stands over it (r4695585866). Absent when it
   * couldn't be read: then any sponsor-sharing row stands over the grant.
   */
  grantSponsorSharing?: { sponsorTierIds: string[] | 'all'; sharingBefore?: string | null };
  /**
   * The attendee's latest badge-scan stamp at the submit (ISO), or null when
   * they had none. A badge-scan choice stamped after it stands over the
   * opt-out. Absent when it wasn't read: the retry then records the opt-out
   * regardless (r4690143370).
   */
  choicesBefore?: string | null;
};

/**
 * A per-registration digest of the attendee's normalized email, so a retry
 * can tell its badge still has the same holder without the job carrying the
 * address.
 */
export function badgeScanOptOutHolderDigest(registrationId: string, attendeeEmail: string): string {
  return createHash('sha256')
    .update(`badge-scan-opt-out:${registrationId}:${normalizeConsentEmail(attendeeEmail)}`)
    .digest('hex');
}

/** Whether a retry's registration still has the holder who opted out. */
function sameOptOutHolder(
  job: LostBadgeScanOptOut,
  requestedAt: Date,
  holder: { email: string; transferredAt: Date | null }
): boolean {
  if (job.holderDigest) return badgeScanOptOutHolderDigest(job.registrationId, holder.email) === job.holderDigest;
  return !(holder.transferredAt && holder.transferredAt > requestedAt);
}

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
  const loaded = await loadRetryHolder(job);
  if (typeof loaded === 'string') return loaded;
  const { registration, requestedAt } = loaded;
  const attendee = { eventId: job.eventId, attendeeEmail: registration.email };
  let result: LostBadgeScanOptOutResult = 'recorded';
  await writeTurningSharingOff(
    attendee,
    async (db) => {
      const changed = await retryHolderChangedUnderLock(db, job, requestedAt, registration);
      if (changed) {
        result = changed;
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

export type LostSponsorGrantResult =
  | 'recorded'
  | 'withdrawn'
  | 'superseded'
  | 'holder-changed'
  | 'registration-gone'
  | 'registration-inactive'
  | 'none';

/** The registration fields that say whether it still holds a ticket. */
type RetryRegistrationState = InventoryReservation & { status: string };

/**
 * Whether a deferred sponsor grant may still be written for this
 * registration: a confirmed or checked-in ticket, or a PENDING one whose
 * unpaid hold hasn't run out (effectiveInventoryExpiresAt, so a legacy row
 * with no inventoryExpiresAt gets its 45-minute ceiling, not an open hold).
 * Cancelled, disputed, reserved or expired registrations get no grant.
 */
function registrationActiveForGrant(registration: RetryRegistrationState, now = new Date()): boolean {
  if (registration.status === 'CONFIRMED' || registration.status === 'CHECKED_IN') return true;
  if (registration.status !== 'PENDING') return false;
  return effectiveInventoryExpiresAt(registration).getTime() > now.getTime();
}

/**
 * The registration a retry acts for, or why it can't: gone or in another
 * event, or its badge has another holder. Shared by the opt-out and the
 * deferred grant so the two checks can't drift (r4695588286). Throws on an
 * unreadable requestedAt, which the job's parser already rejects.
 */
async function loadRetryHolder(job: LostBadgeScanOptOut) {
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
      ...INVENTORY_RESERVATION_SELECT,
      event: { select: { name: true } },
    },
  });
  if (!registration || registration.eventId !== job.eventId) return 'registration-gone' as const;
  if (!sameOptOutHolder(job, requestedAt, registration)) return 'holder-changed' as const;
  return { registration, requestedAt };
}

/**
 * The retry's holder, re-read under the attendee's lock FOR SHARE, as a badge
 * scan does: a transfer that committed after loadRetryHolder's read is seen,
 * and one that starts now waits until this commits. Null while the badge
 * still has the holder the job was queued
 * for. With `requireActive` (the deferred grant), also 'registration-inactive'
 * once the registration no longer holds a ticket; the FOR SHARE row lock
 * keeps a cancellation or expiry sweep from committing until this does. An
 * opt-out doesn't pass it: turning sharing off is recorded either way.
 */
async function retryHolderChangedUnderLock(
  db: Prisma.TransactionClient | typeof prisma,
  job: LostBadgeScanOptOut,
  requestedAt: Date,
  registration: { email: string }
): Promise<'registration-gone' | 'holder-changed' | null>;
async function retryHolderChangedUnderLock(
  db: Prisma.TransactionClient | typeof prisma,
  job: LostBadgeScanOptOut,
  requestedAt: Date,
  registration: { email: string },
  requireActive: true
): Promise<'registration-gone' | 'holder-changed' | 'registration-inactive' | null>;
async function retryHolderChangedUnderLock(
  db: Prisma.TransactionClient | typeof prisma,
  job: LostBadgeScanOptOut,
  requestedAt: Date,
  registration: { email: string },
  requireActive = false
): Promise<'registration-gone' | 'holder-changed' | 'registration-inactive' | null> {
  const [holder] = await db.$queryRaw<Array<{ eventId: string; email: string; transferredAt: Date | null } & RetryRegistrationState>>
  `SELECT (SELECT jsonb_build_object('stripeInvoiceId', o."stripeInvoiceId", 'paymentMethod', o."paymentMethod", 'invoice',
      (SELECT jsonb_build_object('status', i."status") FROM "TicketInvoice" i WHERE i."ticketOrderId" = o."id" FOR SHARE))
      FROM "TicketOrder" o WHERE o."id" = "Registration"."ticketOrderId" FOR SHARE) AS "ticketOrder",
    "eventId", "email", "transferredAt", "status", "inventoryExpiresAt", "createdAt" FROM "Registration" WHERE "id" = ${job.registrationId} FOR SHARE`;
  if (!holder || holder.eventId !== job.eventId) return 'registration-gone';
  if (
    !sameOptOutHolder(job, requestedAt, holder) ||
    normalizeConsentEmail(holder.email) !== normalizeConsentEmail(registration.email)
  ) {
    return 'holder-changed';
  }
  if (requireActive && !registrationActiveForGrant(holder)) return 'registration-inactive';
  return null;
}

/**
 * Record the sponsor-sharing grant a registration made beside a badge-scan
 * opt-out that couldn't be written at the time. The retry job runs this
 * after the opt-out has landed, so the grant never leaves scans sharing
 * without the opt-out (#329 r4691119680). Any withdrawal in force when the
 * job runs stands, even with a matched sign-in: the registration's choice is
 * from the submit, and a withdrawal that came after it must not be undone by
 * a retry. Telling the two apart would mean comparing the job's request time
 * with the withdrawal's stamp across instance clocks, so the retry takes the
 * privacy-safe side for both (#329 r4691956936); the attendee can still turn
 * sharing on from the privacy page. Nothing is recorded once the badge has
 * another holder, or once the registration no longer holds a ticket
 * (registrationActiveForGrant), checked before the lock and again under it;
 * that outcome is final, and the attendee can still opt in from the privacy
 * page. A failed write throws, so the job retries it.
 */
export async function recordLostSponsorGrant(job: LostBadgeScanOptOut): Promise<LostSponsorGrantResult> {
  if (!job.grantSponsorSharing) return 'none';
  const loaded = await loadRetryHolder(job);
  if (typeof loaded === 'string') return loaded;
  const { registration, requestedAt } = loaded;
  if (!registrationActiveForGrant(registration)) return grantDroppedForInactiveRegistration(job);
  const { sharingBefore } = job.grantSponsorSharing;
  const result = await recordSponsorGrantUnlessWithdrawn(
    // No account for the sign-in override: a withdrawal in force stands.
    { eventId: job.eventId, attendeeEmail: registration.email, clerkUserId: null },
    {
      eventId: job.eventId,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId,
      granted: true,
      consentText: buildSponsorConsentText(registration.event?.name ?? 'this event'),
      consentVersion: SPONSOR_CONSENT_VERSION,
      scope: buildDefaultSponsorConsentScope({
        sponsorTierIds: job.grantSponsorSharing.sponsorTierIds,
        consentVersion: SPONSOR_CONSENT_VERSION,
      }),
      sourceIp: null,
    },
    // A sponsor-sharing answer after the reference is newer than this grant;
    // with no reference, any one is (r4695585866).
    typeof sharingBefore === 'string' ? new Date(sharingBefore) : null,
    // The badge may have changed hands, or the registration been cancelled or
    // let expire, since loadRetryHolder read it.
    (tx) => retryHolderChangedUnderLock(tx, job, requestedAt, registration, true)
  );
  return result === 'registration-inactive' ? grantDroppedForInactiveRegistration(job) : result;
}

function grantDroppedForInactiveRegistration(job: LostBadgeScanOptOut): 'registration-inactive' {
  log.warn('Sponsor consent grant not recorded: the registration no longer holds a ticket', {
    code: 'SPONSOR_GRANT_REGISTRATION_INACTIVE',
    registrationId: job.registrationId,
    eventId: job.eventId,
  });
  return 'registration-inactive';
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

/**
 * Leaves out unclaimed group-seat placeholders. One is created under the
 * buyer's email as "Unclaimed Seat N" and takes the claimant's email only when
 * claimed, so until then it is nobody's badge: not a holder the disclosure
 * missed, and not the buyer's own registration to manage.
 */
const NOT_UNCLAIMED_GROUP_SEAT = {
  NOT: { groupSeat: { is: { claimedAt: null } } },
} satisfies Prisma.RegistrationWhereInput;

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
 * only match is an email the signed-in account has verified (its primary or
 * any other verified address, so a ticket under a secondary address can still
 * be managed: #329 r4691119003), compared literally (findIdsByEmail, never
 * ILIKE). A registration linked to the account by Clerk user id alone may be
 * one the user bought for a colleague under the colleague's email, so it is
 * never used: a buyer can't manage a colleague's choices (owner decision
 * 2026-11-24, #329 r4685401770).
 */
export async function findOwnRegistrationForConsent(input: {
  eventId: string;
  user: { id: string } & VerifiedEmailSource;
}) {
  // One status rule for the page and its actions, so the page never shows a
  // registration the actions would refuse, or the reverse.
  const statusFilter = { status: { in: [...CONSENT_SUBJECT_STATUSES] }, ...NOT_UNCLAIMED_GROUP_SEAT };
  const verified = actorVerifiedEmails(input.user);
  const ids = verified.length > 0 ? await findIdsByEmail('Registration', input.eventId, verified) : [];
  // The ids were matched by email in a separate read, so a transfer that
  // commits in between leaves an id whose row now holds someone else's
  // address. Take the newest eligible row still under one of the account's
  // verified emails, skipping any that moved, so a transferred newer row
  // doesn't hide an older one that is still the attendee's.
  const ownEmails = new Set(verified.map(normalizeConsentEmail));
  let remaining = ids;
  while (remaining.length > 0) {
    const newest = await prisma.registration.findFirst({
      where: { id: { in: remaining }, ...statusFilter },
      orderBy: { createdAt: 'desc' },
      select: CONSENT_REGISTRATION_SELECT,
    });
    if (!newest) return null;
    if (ownEmails.has(normalizeConsentEmail(newest.email))) {
      return { registration: newest };
    }
    remaining = remaining.filter((id) => id !== newest.id);
  }
  return null;
}
