/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sponsor data-sharing consent (#200) + consent-gated disclosure (#201).
 *
 * Capture is additive and optional: every registration (or self-service)
 * choice creates an AttendeeConsent evidence row with the exact text shown,
 * version, scope, source IP, and granted true/false. Historical attendees
 * are never backfilled as opted-in.
 *
 * Active consent = granted && withdrawnAt == null for purpose
 * sponsor_data_sharing. Withdrawal sets withdrawnAt on the active row
 * (row kept as evidence). Re-grant creates a new row.
 *
 * Disclosure surfaces must call discloseConsenteeAttendees (or filter via
 * isActiveSponsorConsent / filterAttendeesByActiveConsent) so non-consented
 * PII never reaches sponsors, and every disclosure writes an AuditLog entry.
 */

import type { ActorType, Prisma, PrismaClient } from '@prisma/client';

export const SPONSOR_DATA_SHARING_PURPOSE = 'sponsor_data_sharing' as const;

/** Bump when the disclosure text or covered fields change. */
export const SPONSOR_CONSENT_VERSION = '2026-07-23.1';

/** Fields covered by the current consent text (scope evidence). */
export const SPONSOR_CONSENT_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'organization',
  'jobTitle',
] as const;

export type SponsorConsentField = (typeof SPONSOR_CONSENT_FIELDS)[number];

export type SponsorConsentScope = {
  purpose: typeof SPONSOR_DATA_SHARING_PURPOSE;
  fields: SponsorConsentField[];
  /** Who may receive data under this grant. */
  recipients: 'event_sponsors';
  /**
   * Sponsor tier ids that could receive data at consent time, or 'all'
   * for any sponsor of this event (current and future tiers).
   */
  sponsorTierIds: string[] | 'all';
  consentVersion: string;
};

export type SponsorConsentDb = Pick<
  PrismaClient,
  'attendeeConsent' | 'registration' | 'auditLog' | 'eventSponsor' | 'sponsorTier'
> &
  Partial<Pick<PrismaClient, '$transaction'>>;

export type AttendeeConsentRow = {
  id: string;
  eventId: string | null;
  clerkUserId: string | null;
  attendeeEmail: string;
  purpose: string;
  consentText: string;
  consentVersion: string | null;
  granted: boolean;
  scope: Prisma.JsonValue | null;
  sourceIp: string | null;
  grantedAt: Date;
  withdrawnAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export function normalizeConsentEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Exact disclosure text shown to the attendee. Stored verbatim as evidence.
 * Keep in sync with SPONSOR_CONSENT_VERSION when the wording changes.
 */
export function buildSponsorConsentText(eventName: string): string {
  const name = eventName.trim() || 'this event';
  return (
    `I agree that ${name} may share my registration details ` +
    `(name, email, organization, and job title) with the event's sponsors ` +
    `for networking and legitimate event-related outreach. This choice is ` +
    `optional and does not affect my ticket or event access. I can withdraw ` +
    `this consent at any time from the event privacy page.`
  );
}

export function buildDefaultSponsorConsentScope(opts?: {
  sponsorTierIds?: string[] | 'all';
  consentVersion?: string;
}): SponsorConsentScope {
  return {
    purpose: SPONSOR_DATA_SHARING_PURPOSE,
    fields: [...SPONSOR_CONSENT_FIELDS],
    recipients: 'event_sponsors',
    sponsorTierIds: opts?.sponsorTierIds ?? 'all',
    consentVersion: opts?.consentVersion ?? SPONSOR_CONSENT_VERSION,
  };
}

/** True when this consent row currently authorizes sponsor disclosure. */
export function isActiveSponsorConsent(
  row: Pick<AttendeeConsentRow, 'purpose' | 'granted' | 'withdrawnAt'>
): boolean {
  return (
    row.purpose === SPONSOR_DATA_SHARING_PURPOSE &&
    row.granted === true &&
    row.withdrawnAt == null
  );
}

/**
 * The time for a new sponsor-sharing grant or withdrawal: now, or 1 ms after
 * the latest grant, refusal or withdrawal on this attendee's sponsor-sharing
 * rows when that is later. These writes hold the attendee's exclusive consent
 * lock, so grants and withdrawals are stamped in the order they happened even
 * when app instances' clocks differ, and a later grant always reads as later
 * than the withdrawal before it (CodeRabbit r4689993570).
 */
export async function nextSponsorSharingTime(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  attendeeEmail: string
): Promise<Date> {
  const latest = (await latestSponsorSharingTime(db, eventId, attendeeEmail))?.getTime() ?? 0;
  return new Date(Math.max(Date.now(), latest + 1));
}

/**
 * The latest stamp on this attendee's sponsor-sharing rows (a grant, a
 * refusal or a withdrawal), or null when they have none. Every later
 * sponsor-sharing write is stamped after it (nextSponsorSharingTime), so it
 * is a reference a later answer can be told from without comparing clocks.
 */
export async function latestSponsorSharingTime(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  attendeeEmail: string
): Promise<Date | null> {
  const rows = (await db.attendeeConsent.findMany({
    where: {
      eventId,
      attendeeEmail: normalizeConsentEmail(attendeeEmail),
      purpose: SPONSOR_DATA_SHARING_PURPOSE,
    },
  })) as Array<Partial<Pick<AttendeeConsentRow, 'grantedAt' | 'createdAt' | 'withdrawnAt'>>>;
  const latest = Math.max(
    0,
    ...rows.flatMap((row) => [
      row.grantedAt?.getTime() ?? 0,
      row.createdAt?.getTime() ?? 0,
      row.withdrawnAt?.getTime() ?? 0,
    ])
  );
  return latest > 0 ? new Date(latest) : null;
}

/**
 * Whether this attendee gave a sponsor-sharing answer after `since`: a row
 * granted, refused or withdrawn later than it. `since` null means they had
 * none, so any row is later.
 */
export function sponsorSharingAnswerSince(
  rows: ReadonlyArray<Pick<AttendeeConsentRow, 'purpose' | 'grantedAt' | 'createdAt' | 'withdrawnAt'>>,
  since: Date | null
): boolean {
  const after = since?.getTime() ?? 0;
  return rows.some(
    (row) =>
      row.purpose === SPONSOR_DATA_SHARING_PURPOSE &&
      [row.grantedAt, row.createdAt, row.withdrawnAt].some((at) => at != null && at.getTime() > after)
  );
}

/**
 * The time stamped on a new consent row. Rows are ordered by it
 * (pickLatestConsentRow), so it is taken when the row is written, which in
 * every locked path is after the attendee's lock is held: the column default
 * would be the transaction's start, and a write that waited on the lock
 * would then look older than one written while it waited (Codex
 * r4686000825). Writers on different app instances still rely on their
 * clocks agreeing to within the time between two of one attendee's choices.
 */
async function sponsorSharingRowTime(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  email: string
): Promise<{ grantedAt: Date; createdAt: Date }> {
  const at = await nextSponsorSharingTime(db, eventId, email);
  return { grantedAt: at, createdAt: at };
}

/**
 * Among consent rows for one subject, pick the chronologically latest by
 * grantedAt then createdAt. Used to determine current state.
 */
export function pickLatestConsentRow<
  T extends { grantedAt: Date; createdAt?: Date },
>(rows: T[]): T | null {
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => {
    const aT = a.grantedAt.getTime();
    const bT = b.grantedAt.getTime();
    if (aT !== bT) return bT - aT;
    const aC = a.createdAt?.getTime() ?? aT;
    const bC = b.createdAt?.getTime() ?? bT;
    return bC - aC;
  })[0];
}

/**
 * Current status for a subject from their consent history for one event.
 * Refusal and never-asked both yield not active (no false backfill).
 */
export function currentSponsorConsentStatus(
  rows: ReadonlyArray<
    Pick<
      AttendeeConsentRow,
      'purpose' | 'granted' | 'withdrawnAt' | 'grantedAt' | 'createdAt' | 'id'
    >
  >
): {
  active: boolean;
  latest: (typeof rows)[number] | null;
  status: 'granted' | 'refused' | 'withdrawn' | 'none';
} {
  const relevant = rows.filter(
    (r) => r.purpose === SPONSOR_DATA_SHARING_PURPOSE
  );
  const latest = pickLatestConsentRow(relevant);
  if (!latest) return { active: false, latest: null, status: 'none' };
  if (isActiveSponsorConsent(latest)) {
    return { active: true, latest, status: 'granted' };
  }
  if (latest.granted && latest.withdrawnAt) {
    return { active: false, latest, status: 'withdrawn' };
  }
  return { active: false, latest, status: 'refused' };
}

/**
 * Badge-scan sharing: what a sponsor receives when it scans an attendee's
 * badge. Letting a sponsor scan your badge is consent to share these details
 * with that sponsor (owner decision 2026-09-30, BACKLOG), disclosed at
 * registration, so it is on unless the attendee turns it off. A holder who
 * was never shown the disclosure (a transfer recipient, an Eventbrite import,
 * a registration made outside the registration forms) is off until they turn
 * it on (owner decision 2026-11-24, #329). It is a separate choice from
 * SPONSOR_DATA_SHARING_PURPOSE, the opt-in that lets every sponsor receive
 * the attendee's details without a scan.
 */
export const BADGE_SCAN_SHARING_PURPOSE = 'sponsor_badge_scan' as const;

/** Version of the badge-scan disclosure text. Bump when the wording changes. */
export const BADGE_SCAN_DISCLOSURE_VERSION = '2026-11-24.1';

/** Exact badge-scan disclosure shown at registration. Stored verbatim as evidence. */
export function buildBadgeScanDisclosureText(eventName: string): string {
  const name = eventName.trim() || 'this event';
  return (
    `When you let a sponsor scan your badge at ${name}, that sponsor ` +
    `receives your name, email, organization, and job title. You can turn ` +
    `this off now or at any time from the event privacy page; after that, ` +
    `badge scans share nothing about you.`
  );
}

export type BadgeScanSharing = {
  sharing: boolean;
  /**
   * What decided it: the attendee's own badge-scan choice; with none, their
   * sponsor-sharing answer (declined or granted); with neither, they were
   * never shown the disclosure.
   */
  basis: 'choice' | 'sponsor-sharing-declined' | 'sponsor-sharing-granted' | 'not-disclosed';
  /** The badge-scan choice row, when there is one. */
  choice: { granted: boolean; grantedAt: Date } | null;
};

/**
 * Whether a sponsor's badge scan may share this attendee's details, from the
 * attendee's consent history for one event (both purposes):
 * - their latest badge-scan choice, when they have made one, decides;
 * - with none, a refusal or withdrawal of sponsor sharing counts as no. That
 *   keeps off everyone who said no before scans shared by default, when the
 *   sponsor-sharing box was the only choice they were offered;
 * - with none, a standing sponsor-sharing grant counts as yes: they agreed to
 *   share these details with every sponsor;
 * - with no rows at all, no. Every registration form writes a row, so an
 *   email with none was never shown the badge-scan disclosure (owner decision
 *   2026-11-24, #329 r4683956811, r4685397998, r4685402554).
 */
export function currentBadgeScanSharing(
  rows: ReadonlyArray<
    Pick<
      AttendeeConsentRow,
      'purpose' | 'granted' | 'withdrawnAt' | 'grantedAt' | 'createdAt' | 'id'
    >
  >
): BadgeScanSharing {
  const choice = pickLatestConsentRow(
    rows.filter((r) => r.purpose === BADGE_SCAN_SHARING_PURPOSE)
  );
  if (choice) {
    const on = choice.granted === true && choice.withdrawnAt == null;
    return {
      sharing: on,
      basis: 'choice',
      choice: { granted: on, grantedAt: choice.grantedAt },
    };
  }
  const sponsorSharing = currentSponsorConsentStatus(rows);
  if (sponsorSharing.status === 'refused' || sponsorSharing.status === 'withdrawn') {
    return { sharing: false, basis: 'sponsor-sharing-declined', choice: null };
  }
  if (sponsorSharing.status === 'granted') {
    return { sharing: true, basis: 'sponsor-sharing-granted', choice: null };
  }
  return { sharing: false, basis: 'not-disclosed', choice: null };
}

/** Badge-scan sharing for one attendee (matched by email only) on one event. */
export async function getBadgeScanSharing(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  opts: { eventId: string; attendeeEmail: string }
): Promise<BadgeScanSharing> {
  return currentBadgeScanSharing(await readSponsorConsentRows(db, opts));
}

/** The attendee's sponsor-sharing and badge-scan rows for one event, newest first. */
export async function readSponsorConsentRows(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  opts: { eventId: string; attendeeEmail: string }
): Promise<AttendeeConsentRow[]> {
  const rows = await db.attendeeConsent.findMany({
    where: {
      eventId: opts.eventId,
      attendeeEmail: normalizeConsentEmail(opts.attendeeEmail),
      purpose: { in: [SPONSOR_DATA_SHARING_PURPOSE, BADGE_SCAN_SHARING_PURPOSE] },
    },
    orderBy: { grantedAt: 'desc' },
  });
  return rows as AttendeeConsentRow[];
}

/** Where a badge-scan choice was made, kept in the row's scope as evidence. */
export type BadgeScanChoiceSource = 'registration' | 'privacy-page' | 'opt-out-retry';

export type RecordBadgeScanChoiceInput = {
  eventId: string;
  attendeeEmail: string;
  clerkUserId?: string | null;
  sharing: boolean;
  eventName: string;
  sourceIp?: string | null;
  /** Where the choice was made (stored as scope.collectedVia). */
  via?: BadgeScanChoiceSource;
};

/** Where a badge-scan row says its choice was made, if it recorded that. */
export function badgeScanChoiceSource(
  row: Pick<AttendeeConsentRow, 'scope'>
): BadgeScanChoiceSource | null {
  const scope = row.scope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  const via = (scope as Record<string, unknown>).collectedVia;
  return via === 'registration' || via === 'privacy-page' || via === 'opt-out-retry' ? via : null;
}

/**
 * The attendee's latest badge-scan stamp, or null when they have no
 * badge-scan row. Stamps only grow per attendee (nextBadgeScanChoiceTime), so
 * a row stamped after a value read here was written after the read, whatever
 * the clocks of the instances involved say.
 */
export async function latestBadgeScanChoiceTime(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  attendeeEmail: string
): Promise<Date | null> {
  const rows = (await db.attendeeConsent.findMany({
    where: { eventId, attendeeEmail: normalizeConsentEmail(attendeeEmail), purpose: BADGE_SCAN_SHARING_PURPOSE },
    orderBy: { grantedAt: 'desc' },
    take: 1,
  })) as Array<Partial<Pick<AttendeeConsentRow, 'grantedAt' | 'createdAt'>>>;
  const latest = Math.max(
    0,
    ...rows.flatMap((row) => [row.grantedAt?.getTime() ?? 0, row.createdAt?.getTime() ?? 0])
  );
  return latest > 0 ? new Date(latest) : null;
}

/**
 * A new badge-scan row's time: now, or 1 ms after this attendee's latest
 * badge-scan row when that is later. Every badge-scan write holds the
 * attendee's exclusive consent lock, so these stamps strictly increase per
 * attendee even when app instances' clocks differ or two writes land in the
 * same millisecond, and the newest row is always the latest choice
 * (CodeRabbit r4689764374).
 */
async function nextBadgeScanChoiceTime(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  email: string
): Promise<{ grantedAt: Date; createdAt: Date }> {
  const latest = (await latestBadgeScanChoiceTime(db, eventId, email))?.getTime() ?? 0;
  const at = new Date(Math.max(Date.now(), latest + 1));
  return { grantedAt: at, createdAt: at };
}

/**
 * Write one badge-scan choice row (append-only, like sponsor-sharing
 * evidence). Run it in the caller's transaction under the attendee's
 * exclusive key (lockBadgeScanChoice, which every caller takes;
 * lockSponsorConsentForWithdrawal takes it too): its stamp
 * (nextBadgeScanChoiceTime) is ordered by that key, and a booth scan holds it
 * shared while it decides.
 */
export async function recordBadgeScanSharingChoice(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  input: RecordBadgeScanChoiceInput
): Promise<AttendeeConsentRow> {
  const email = normalizeConsentEmail(input.attendeeEmail);
  if (!email || !email.includes('@')) {
    throw new Error('Valid attendee email is required for consent evidence');
  }
  const row = await db.attendeeConsent.create({
    data: {
      eventId: input.eventId,
      clerkUserId: input.clerkUserId ?? null,
      attendeeEmail: email,
      purpose: BADGE_SCAN_SHARING_PURPOSE,
      ...(await nextBadgeScanChoiceTime(db, input.eventId, email)),
      consentText: buildBadgeScanDisclosureText(input.eventName),
      consentVersion: BADGE_SCAN_DISCLOSURE_VERSION,
      granted: input.sharing === true,
      scope: {
        purpose: BADGE_SCAN_SHARING_PURPOSE,
        fields: [...SPONSOR_CONSENT_FIELDS],
        recipients: 'scanning_sponsor',
        consentVersion: BADGE_SCAN_DISCLOSURE_VERSION,
        ...(input.via ? { collectedVia: input.via } : {}),
      } as Prisma.InputJsonValue,
      sourceIp: input.sourceIp ?? null,
    },
  });
  return row as AttendeeConsentRow;
}

export type RecordSponsorConsentInput = {
  eventId: string;
  attendeeEmail: string;
  clerkUserId?: string | null;
  granted: boolean;
  /** Exact text shown; defaults to buildSponsorConsentText(eventName). */
  consentText?: string;
  consentVersion?: string;
  eventName?: string;
  scope?: SponsorConsentScope | Prisma.InputJsonValue;
  sourceIp?: string | null;
};

/**
 * Write one evidence row. Always creates a new row (history is append-only).
 * Call for both opt-in and opt-out so refusal is also evidenced.
 * Does not affect registration success when consent is refused.
 */
export async function recordSponsorDataSharingConsent(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  input: RecordSponsorConsentInput
): Promise<AttendeeConsentRow> {
  const email = normalizeConsentEmail(input.attendeeEmail);
  if (!email || !email.includes('@')) {
    throw new Error('Valid attendee email is required for consent evidence');
  }

  const consentVersion = input.consentVersion ?? SPONSOR_CONSENT_VERSION;
  const consentText =
    input.consentText ??
    buildSponsorConsentText(input.eventName ?? 'this event');
  const scope =
    input.scope ??
    buildDefaultSponsorConsentScope({ consentVersion });

  const row = await db.attendeeConsent.create({
    data: {
      eventId: input.eventId,
      clerkUserId: input.clerkUserId ?? null,
      attendeeEmail: email,
      purpose: SPONSOR_DATA_SHARING_PURPOSE,
      ...(await sponsorSharingRowTime(db, input.eventId, email)),
      consentText,
      consentVersion,
      granted: input.granted === true,
      scope: scope as Prisma.InputJsonValue,
      sourceIp: input.sourceIp ?? null,
    },
  });

  return row as AttendeeConsentRow;
}

/**
 * Advisory-lock keys for sponsor-sharing consent. Consent identity is the
 * event plus the attendee's normalized email (disclosure, withdrawal and
 * refusal all match by email only), so that is the per-attendee key. The
 * event key coordinates the bulk export with changes.
 */
function attendeeConsentLockKey(eventId: string, attendeeEmail: string): string {
  return `sponsor-consent:${eventId}:${normalizeConsentEmail(attendeeEmail)}`;
}
function eventConsentLockKey(eventId: string): string {
  return `sponsor-consent:${eventId}`;
}

/**
 * Locks that keep a disclosure from using consent that has been turned off.
 * Every path that discloses or turns consent off takes them, in a transaction:
 *
 * - A badge capture or replay (lockSponsorConsentForDisclosure): the
 *   attendee's key, SHARED. Scans of different attendees never touch the
 *   same key, and scans of the same attendee run side by side.
 * - The sponsor portal's consented-attendee export (lockSponsorConsentForExport):
 *   the event key, EXCLUSIVE. It reads every attendee's consent at once, so it
 *   must exclude every change in the event; it never blocks a scan.
 * - Anything that turns sharing off (lockSponsorConsentForWithdrawal): a
 *   withdrawal, turning badge-scan sharing off, or a refusal at
 *   re-registration that turns a grant off. The event key SHARED (so it waits for
 *   an export, and an export waits for it), then the attendee's key EXCLUSIVE
 *   (so it waits for that attendee's scans in flight, and their new scans
 *   wait for it).
 *
 * Whichever commits first is seen by the other. Lock order is always event
 * key before attendee key, and no path holds an attendee key while waiting
 * for the event key, so these can't deadlock. PostgreSQL queues a new shared
 * request behind a waiting exclusive one, so a stream of scans can't starve a
 * withdrawal; a pending withdrawal holds up only that attendee's scans.
 */
export async function lockSponsorConsentForDisclosure(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string,
  attendeeEmail: string
): Promise<void> {
  const key = attendeeConsentLockKey(eventId, attendeeEmail);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`;
}

/** See lockSponsorConsentForDisclosure: the event key, EXCLUSIVE. */
export async function lockSponsorConsentForExport(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string
): Promise<void> {
  const key = eventConsentLockKey(eventId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/**
 * See lockSponsorConsentForDisclosure: the event key SHARED, then the
 * attendee's key EXCLUSIVE. Taken before anything that turns consent off.
 */
export async function lockSponsorConsentForWithdrawal(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string,
  attendeeEmail: string
): Promise<void> {
  const eventKey = eventConsentLockKey(eventId);
  const attendeeKey = attendeeConsentLockKey(eventId, attendeeEmail);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${eventKey}, 0))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${attendeeKey}, 0))`;
}

/**
 * The attendee's key EXCLUSIVE only, taken before a badge-scan opt-out. A
 * booth scan holds this key shared while it decides and discloses, so the
 * opt-out waits for scans in flight and later scans see it. The sponsor
 * export never reads the badge-scan choice, so the event key isn't needed
 * and an opt-out never waits behind an export.
 */
export async function lockBadgeScanChoice(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string,
  attendeeEmail: string
): Promise<void> {
  const attendeeKey = attendeeConsentLockKey(eventId, attendeeEmail);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${attendeeKey}, 0))`;
}

export type WithdrawSponsorConsentInput = {
  eventId: string;
  attendeeEmail: string;
  clerkUserId?: string | null;
  /** When set, only withdraw this specific consent row if still active. */
  consentId?: string;
  withdrawnAt?: Date;
};

/**
 * Honor withdrawal immediately: set withdrawnAt on every currently active
 * granted row for this (event, email/clerk, purpose). Rows stay as evidence.
 * Returns how many rows were updated.
 */
export async function withdrawSponsorDataSharingConsent(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  input: WithdrawSponsorConsentInput
): Promise<{ withdrawnCount: number; consentIds: string[] }> {
  const email = normalizeConsentEmail(input.attendeeEmail);

  const or: Prisma.AttendeeConsentWhereInput[] = [{ attendeeEmail: email }];
  if (input.clerkUserId) {
    or.push({ clerkUserId: input.clerkUserId });
  }

  const where: Prisma.AttendeeConsentWhereInput = {
    eventId: input.eventId,
    purpose: SPONSOR_DATA_SHARING_PURPOSE,
    granted: true,
    withdrawnAt: null,
    OR: or,
  };
  if (input.consentId) {
    where.id = input.consentId;
  }

  const active = await db.attendeeConsent.findMany({
    where,
    select: { id: true },
  });

  if (active.length === 0) {
    return { withdrawnCount: 0, consentIds: [] };
  }

  const consentIds = active.map((r) => r.id);
  // Stamped after every grant it withdraws (nextSponsorSharingTime), so a
  // grant written later still reads as later whatever the clocks say.
  const withdrawnAt = input.withdrawnAt ?? (await nextSponsorSharingTime(db, input.eventId, email));
  await db.attendeeConsent.updateMany({
    where: { id: { in: consentIds } },
    data: { withdrawnAt },
  });

  return { withdrawnCount: consentIds.length, consentIds };
}

/**
 * Load consent history for one attendee on one event and return current status.
 */
export async function getSponsorConsentStatus(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  opts: { eventId: string; attendeeEmail: string; clerkUserId?: string | null }
): Promise<ReturnType<typeof currentSponsorConsentStatus>> {
  const email = normalizeConsentEmail(opts.attendeeEmail);
  const or: Prisma.AttendeeConsentWhereInput[] = [{ attendeeEmail: email }];
  if (opts.clerkUserId) {
    or.push({ clerkUserId: opts.clerkUserId });
  }

  const rows = await db.attendeeConsent.findMany({
    where: {
      eventId: opts.eventId,
      purpose: SPONSOR_DATA_SHARING_PURPOSE,
      OR: or,
    },
    orderBy: { grantedAt: 'desc' },
  });

  return currentSponsorConsentStatus(rows as AttendeeConsentRow[]);
}

/**
 * Set of normalized emails that currently have active sponsor-sharing consent
 * for the event. Used to gate disclosure lists.
 */
export async function loadActiveConsentEmailSet(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string
): Promise<Set<string>> {
  const rows = await db.attendeeConsent.findMany({
    where: {
      eventId,
      purpose: SPONSOR_DATA_SHARING_PURPOSE,
    },
    select: {
      attendeeEmail: true,
      granted: true,
      withdrawnAt: true,
      grantedAt: true,
      createdAt: true,
      purpose: true,
    },
    orderBy: { grantedAt: 'desc' },
  });

  // Latest row per email wins (explicit compare — do not rely on query order alone).
  const byEmail = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = normalizeConsentEmail(row.attendeeEmail);
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, row);
      continue;
    }
    const winner = pickLatestConsentRow([existing, row]);
    if (winner) byEmail.set(key, winner);
  }

  const active = new Set<string>();
  for (const [email, row] of byEmail) {
    if (isActiveSponsorConsent(row)) active.add(email);
  }
  return active;
}

export type DisclosableAttendee = {
  registrationId: string;
  firstName: string;
  lastName: string;
  email: string;
  organization: string | null;
  jobTitle: string | null;
  consentId: string | null;
};

/**
 * Pure filter: keep only attendees whose email is in the active-consent set.
 */
export function filterAttendeesByActiveConsent<
  T extends { email: string },
>(attendees: T[], activeConsentEmails: ReadonlySet<string>): T[] {
  return attendees.filter((a) =>
    activeConsentEmails.has(normalizeConsentEmail(a.email))
  );
}

export type DiscloseSponsorAttendeesInput = {
  eventId: string;
  /** Who is performing the disclosure (Clerk id, system, etc.). */
  actorId: string;
  actorType?: ActorType;
  /** Optional sponsor context for the audit trail. */
  eventSponsorId?: string | null;
  sponsorId?: string | null;
  sourceIp?: string | null;
  /**
   * When provided, only these registration statuses are eligible
   * (default: CONFIRMED).
   */
  registrationStatuses?: string[];
};

export type DiscloseSponsorAttendeesResult = {
  attendees: DisclosableAttendee[];
  excludedCount: number;
  totalRegistrations: number;
  auditLogId: string;
  disclosedAt: string;
};

/**
 * Consent-gated disclosure (#201): load confirmed registrations for the
 * event, include ONLY attendees with current (not withdrawn) sponsor
 * data-sharing consent, and write an AuditLog entry recording who accessed
 * which attendee emails and when.
 *
 * Callers must authorize (requireAdmin or owning sponsor) before invoking.
 */
export async function discloseConsenteeAttendees(
  db: SponsorConsentDb,
  input: DiscloseSponsorAttendeesInput
): Promise<DiscloseSponsorAttendeesResult> {
  const statuses = input.registrationStatuses ?? ['CONFIRMED'];
  const disclosedAt = new Date();

  const [registrations, consents] = await Promise.all([
    db.registration.findMany({
      where: {
        eventId: input.eventId,
        status: { in: statuses as never[] },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
        jobTitle: true,
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    db.attendeeConsent.findMany({
      where: {
        eventId: input.eventId,
        purpose: SPONSOR_DATA_SHARING_PURPOSE,
      },
      select: {
        id: true,
        attendeeEmail: true,
        granted: true,
        withdrawnAt: true,
        grantedAt: true,
        createdAt: true,
        purpose: true,
      },
      orderBy: { grantedAt: 'desc' },
    }),
  ]);

  // Latest consent per email (explicit compare — do not rely on query order alone).
  const latestByEmail = new Map<string, (typeof consents)[number]>();
  for (const c of consents) {
    const key = normalizeConsentEmail(c.attendeeEmail);
    const existing = latestByEmail.get(key);
    if (!existing) {
      latestByEmail.set(key, c);
      continue;
    }
    const winner = pickLatestConsentRow([existing, c]);
    if (winner) latestByEmail.set(key, winner);
  }

  const attendees: DisclosableAttendee[] = [];
  for (const reg of registrations) {
    const email = normalizeConsentEmail(reg.email);
    const consent = latestByEmail.get(email);
    if (!consent || !isActiveSponsorConsent(consent)) continue;
    attendees.push({
      registrationId: reg.id,
      firstName: reg.firstName,
      lastName: reg.lastName,
      email: reg.email,
      organization: reg.organization,
      jobTitle: reg.jobTitle,
      consentId: consent.id,
    });
  }

  const excludedCount = registrations.length - attendees.length;
  const audit = await db.auditLog.create({
    data: {
      actorType: input.actorType ?? 'HUMAN',
      actorId: input.actorId,
      action: 'sponsor_attendee.disclose',
      entityType: 'Event',
      entityId: input.eventId,
      ip: input.sourceIp ?? null,
      diff: {
        purpose: SPONSOR_DATA_SHARING_PURPOSE,
        eventSponsorId: input.eventSponsorId ?? null,
        sponsorId: input.sponsorId ?? null,
        disclosedAt: disclosedAt.toISOString(),
        attendeeCount: attendees.length,
        excludedCount,
        totalRegistrations: registrations.length,
        registrationIds: attendees.map((a) => a.registrationId),
        attendeeEmails: attendees.map((a) =>
          normalizeConsentEmail(a.email)
        ),
        consentIds: attendees
          .map((a) => a.consentId)
          .filter((id): id is string => Boolean(id)),
        fields: [...SPONSOR_CONSENT_FIELDS],
      },
    },
  });

  return {
    attendees,
    excludedCount,
    totalRegistrations: registrations.length,
    auditLogId: audit.id,
    disclosedAt: disclosedAt.toISOString(),
  };
}

/** CSV for sponsor download of consented attendees only. */
export function consentedAttendeesToCsv(
  attendees: ReadonlyArray<DisclosableAttendee>
): string {
  const header = [
    'firstName',
    'lastName',
    'email',
    'organization',
    'jobTitle',
  ];
  const escape = (value: string | null | undefined) => {
    const s = value ?? '';
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [header.join(',')];
  for (const a of attendees) {
    lines.push(
      [
        escape(a.firstName),
        escape(a.lastName),
        escape(a.email),
        escape(a.organization),
        escape(a.jobTitle),
      ].join(',')
    );
  }
  return lines.join('\n') + '\n';
}
