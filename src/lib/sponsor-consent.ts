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
      consentText,
      consentVersion,
      granted: input.granted === true,
      scope: scope as Prisma.InputJsonValue,
      sourceIp: input.sourceIp ?? null,
    },
  });

  return row as AttendeeConsentRow;
}

/** Advisory-lock key for one event's sponsor-sharing consent decisions. */
function sponsorConsentLockKey(eventId: string): string {
  return `sponsor-consent:${eventId}`;
}

/**
 * Taken by anything that reads consent and then discloses on it (a booth
 * badge capture or its replay). The lock is SHARED: disclosures in one event
 * run side by side and never wait on each other, only on a withdrawal.
 *
 * Paired with lockSponsorConsentForWithdrawal, which is EXCLUSIVE on the same
 * per-event key. A withdrawal that commits first makes the disclosure wait
 * and then read the withdrawn row; a disclosure that started first commits
 * before the withdrawal reads. PostgreSQL queues a new shared request behind
 * a waiting exclusive one, so a busy expo hall can't starve a withdrawal.
 *
 * The key is per event, not per attendee. Consent rows match by email OR
 * Clerk id, and a disclosure and a withdrawal can reach the same row through
 * different identifiers (an older registration with no Clerk id, an address
 * changed since the grant). Any per-person key set can miss that overlap; one
 * key per event can't.
 */
export async function lockSponsorConsentForDisclosure(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string
): Promise<void> {
  const key = sponsorConsentLockKey(eventId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`;
}

/**
 * Taken by a consent withdrawal before it writes. EXCLUSIVE on the per-event
 * key that disclosures share; see lockSponsorConsentForDisclosure.
 */
export async function lockSponsorConsentForWithdrawal(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  eventId: string
): Promise<void> {
  const key = sponsorConsentLockKey(eventId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/**
 * True when a grant's recorded scope covers a sponsor in `tierId` (every
 * EventSponsor has a tier). The scope lists the sponsor tiers the grant was
 * given for, or 'all'. A row with no scope, or a scope with no tier list,
 * predates tier scoping and was given for "the event's sponsors", which reads
 * as 'all'. A malformed scope covers nobody.
 */
export function consentScopeCoversTier(scope: unknown, tierId: string): boolean {
  if (scope === null || scope === undefined) return true;
  if (typeof scope !== 'object' || Array.isArray(scope)) return false;
  if (!('sponsorTierIds' in scope)) return true;
  const tiers = (scope as { sponsorTierIds?: unknown }).sponsorTierIds;
  if (tiers === 'all') return true;
  if (!Array.isArray(tiers)) return false;
  return tiers.includes(tierId);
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
  const withdrawnAt = input.withdrawnAt ?? new Date();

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
 * Consent status for disclosure to one sponsor: active only when the latest
 * grant is active AND its recorded scope covers the sponsor's tier.
 */
export async function getSponsorConsentStatusForTier(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  opts: {
    eventId: string;
    attendeeEmail: string;
    clerkUserId?: string | null;
    sponsorTierId: string;
  }
): Promise<{ active: boolean; status: 'granted' | 'refused' | 'withdrawn' | 'none' | 'out_of_scope' }> {
  const current = await getSponsorConsentStatus(db, opts);
  if (!current.active) return { active: false, status: current.status };
  const scope = (current.latest as { scope?: unknown } | null)?.scope;
  return consentScopeCoversTier(scope, opts.sponsorTierId)
    ? { active: true, status: 'granted' }
    : { active: false, status: 'out_of_scope' };
}

/**
 * Set of normalized emails that currently have active sponsor-sharing consent
 * for the event. Used to gate disclosure lists.
 */
export async function loadActiveConsentEmailSet(
  db: Pick<SponsorConsentDb, 'attendeeConsent'>,
  eventId: string,
  /**
   * Pass the receiving sponsor's tier to keep only grants whose recorded
   * scope covers it. Omit only for counts that disclose nothing.
   */
  opts?: { sponsorTierId: string }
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
      scope: true,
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
    if (!isActiveSponsorConsent(row)) continue;
    if (opts && !consentScopeCoversTier(row.scope, opts.sponsorTierId)) continue;
    active.add(email);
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
  /**
   * The receiving sponsor's tier. Only grants whose recorded scope covers it
   * are disclosed (see consentScopeCoversTier). Required so no caller can
   * skip the check by leaving it out.
   */
  sponsorTierId: string;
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
        scope: true,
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
    if (!consentScopeCoversTier(consent.scope, input.sponsorTierId)) continue;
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
        sponsorTierId: input.sponsorTierId,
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
