/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';

import { emailMatchWhere, findIdsByLowerEmail, findIdsByLowerPrefix } from './email-lookup';
import type { DataSubjectDb, VolunteerProfilePiiSnapshot } from './subject';
import {
  anonymizeEmail,
  findSubjectRegistrations,
  erasureDataChanges, isRegistrationErased, isVolunteerProfileErased, isVolunteerGrantTextRedacted,
  isAnonymizedEmail,
  legacyAnonymizeEmail,
  legacyErasureHash,
  normalizeSubjectEmail,
  parseErasedAlias,
  subjectEmailLookupValues,
  subjectErasureHash,
} from './subject';

import { findIdsByPhone, phoneValueMatches, phoneMatchClauses } from './phone-lookup';

import { PRIMARY_ERASURE_DATA as payload } from './erasure-data';

type VolunteerLookup =
  | { kind: 'exact'; email: string }
  | {
      kind: 'subject';
      email: string;
      aliases: string[];
      hashes: string[];
      prefixes: string[];
    };

/**
 * Original-email lookup expands to the keyed alias, the unsalted alias, and
 * derived aliases for either subject hash. An already-anonymized request
 * stays on that exact mailbox: it is not hashed again, and it does not
 * expand to other aliases.
 */
function volunteerLookup(subjectEmail: string): VolunteerLookup {
  const email = normalizeSubjectEmail(subjectEmail);
  if (parseErasedAlias(email) || isAnonymizedEmail(email)) {
    return { kind: 'exact', email };
  }
  const keyed = subjectErasureHash(email);
  const legacy = legacyErasureHash(email);
  const hashes = keyed === legacy ? [keyed] : [keyed, legacy];
  return {
    kind: 'subject',
    email,
    aliases: [anonymizeEmail(email), legacyAnonymizeEmail(email)],
    hashes,
    prefixes: hashes.map((hash) => `erased+${hash}.`),
  };
}

function volunteerFieldMatches(
  value: string | null | undefined,
  lookup: VolunteerLookup
): boolean {
  if (!value) return false;
  const email = normalizeSubjectEmail(value);
  if (lookup.kind === 'exact') return email === lookup.email;
  if (email === lookup.email || lookup.aliases.includes(email)) return true;
  const parsed = parseErasedAlias(email);
  return parsed?.kind === 'derived' && lookup.hashes.includes(parsed.hash);
}

function volunteerProfileWhere(lookup: VolunteerLookup): Prisma.VolunteerProfileWhereInput {
  if (lookup.kind === 'exact') {
    return {
      OR: [
        { emailNormalized: { equals: lookup.email, mode: 'insensitive' } },
        { email: { equals: lookup.email, mode: 'insensitive' } },
      ],
    };
  }
  const exact = [lookup.email, ...lookup.aliases];
  return {
    OR: [
      ...exact.flatMap((email) => [
        { emailNormalized: { equals: email, mode: 'insensitive' as const } },
        { email: { equals: email, mode: 'insensitive' as const } },
      ]),
      ...lookup.prefixes.flatMap((prefix) => [
        {
          emailNormalized: { startsWith: prefix, mode: 'insensitive' as const },
        },
        { email: { startsWith: prefix, mode: 'insensitive' as const } },
      ]),
    ],
  };
}

export type VolunteerProfileRow = VolunteerProfilePiiSnapshot & {
  id: string;
  eventId: string;
  createdAt: Date;
  updatedAt: Date;
};

type VolunteerGrantRow = {
  id: string;
  profileId: string;
  benefitKey: string;
  labelSnapshot: string;
  conditionsSnapshot: string;
  status: string;
  fulfilledAt: Date | null;
  fulfilledById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type VolunteerAcceptanceRow = {
  id: string;
  eventId: string;
  profileId: string;
  waiverVersionId: string;
  textSnapshot: string;
  textSha256: string;
  typedName: string;
  acceptedAt: Date;
  waiverVersion?: {
    id: string;
    eventId: string;
    version: number;
  } | null;
};

/**
 * Volunteer profiles for this subject. An original email matches that
 * mailbox, the legacy canonical alias, and derived aliases whose full
 * subject hash and suffix shape match. An already-anonymized request
 * matches that exact mailbox only. Organizer actor ids are never subject
 * identities. `eventId` on the request is a label only; it does not narrow
 * this query.
 */
/** Same predicate discovery uses for volunteer profiles. */
export function subjectVolunteerOwnership(subjectEmail: string, phones: readonly string[] = []): {
  where: Prisma.VolunteerProfileWhereInput;
  owns: (row: { email?: string | null; emailNormalized?: string | null; phone?: string | null }) => boolean;
} {
  const lookup = volunteerLookup(subjectEmail);
  return {
    where: volunteerProfileWhere(lookup),
    owns: (row) =>
      volunteerFieldMatches(row.emailNormalized, lookup) ||
      volunteerFieldMatches(row.email, lookup) || phoneValueMatches(row.phone, phones),
  };
}

async function volunteerIdsForLookup(
  db: DataSubjectDb,
  lookup: VolunteerLookup,
): Promise<string[] | null> {
  if (lookup.kind === 'exact') {
    const email = await findIdsByLowerEmail(db, 'VolunteerProfile', 'email', [lookup.email]);
    if (email === null) return null;
    const normalized = await findIdsByLowerEmail(db, 'VolunteerProfile', 'emailNormalized', [lookup.email]);
    return [...new Set([...email, ...(normalized ?? [])])];
  }
  const values = [lookup.email, ...lookup.aliases];
  const email = await findIdsByLowerEmail(db, 'VolunteerProfile', 'email', values);
  if (email === null) return null;
  const ids = new Set(email);
  for (const id of (await findIdsByLowerEmail(db, 'VolunteerProfile', 'emailNormalized', values)) ?? []) {
    ids.add(id);
  }
  for (const column of ['email', 'emailNormalized'] as const) {
    for (const id of (await findIdsByLowerPrefix(db, 'VolunteerProfile', column, lookup.prefixes)) ?? []) {
      ids.add(id);
    }
  }
  return [...ids];
}

async function findSubjectVolunteerProfiles(
  db: DataSubjectDb,
  subjectEmail: string,
  phones: readonly string[] = [],
): Promise<VolunteerProfileRow[]> {
  const ownership = subjectVolunteerOwnership(subjectEmail, phones);
  const emailIds = await volunteerIdsForLookup(db, volunteerLookup(subjectEmail));
  const phoneIds = await findIdsByPhone(db, 'VolunteerProfile', 'phone', phones);
  const rawIds = emailIds === null || phoneIds === null ? null : [...new Set([...emailIds, ...phoneIds])];
  if (rawIds && rawIds.length === 0) return [];
  const rows = await db.volunteerProfile.findMany({
    where: rawIds ? { id: { in: rawIds } } : { OR: [...(ownership.where.OR ?? [ownership.where]), ...phones.map((phone) => ({ phone }))] },
  });
  return rows.filter(ownership.owns);
}

async function findSubjectVolunteerEvidence(
  db: DataSubjectDb,
  profiles: readonly VolunteerProfileRow[]
): Promise<{
  grants: VolunteerGrantRow[];
  acceptances: VolunteerAcceptanceRow[];
}> {
  if (profiles.length === 0) {
    return { grants: [], acceptances: [] };
  }
  const profileIds = profiles.map((profile) => profile.id);
  const eventByProfile = new Map(
    profiles.map((profile) => [profile.id, profile.eventId])
  );
  const [grants, acceptances] = await Promise.all([
    db.volunteerBenefitGrant.findMany({
      where: { profileId: { in: profileIds } },
    }),
    db.volunteerWaiverAcceptance.findMany({
      where: { profileId: { in: profileIds } },
      include: {
        waiverVersion: {
          select: { id: true, eventId: true, version: true },
        },
      },
    }),
  ]);
  const idSet = new Set(profileIds);
  return {
    grants: grants.filter((grant) => idSet.has(grant.profileId)),
    acceptances: acceptances.filter((acceptance) => {
      const profileEventId = eventByProfile.get(acceptance.profileId);
      return (
        idSet.has(acceptance.profileId) &&
        profileEventId != null &&
        acceptance.eventId === profileEventId
      );
    }),
  };
}

function serializeVolunteerProfile(profile: VolunteerProfileRow) {
  return {
    id: profile.id,
    eventId: profile.eventId,
    email: profile.email,
    emailNormalized: profile.emailNormalized,
    name: profile.name,
    phone: profile.phone,
    interests: profile.interests,
    availability: profile.availability,
    skills: profile.skills,
    otherHelp: profile.otherHelp,
    internalNotes: profile.internalNotes,
    status: profile.status,
    statusUpdatedAt: profile.statusUpdatedAt,
    statusUpdatedById: profile.statusUpdatedById,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function serializeVolunteerGrant(grant: VolunteerGrantRow) {
  return {
    id: grant.id,
    profileId: grant.profileId,
    benefitKey: grant.benefitKey,
    labelSnapshot: grant.labelSnapshot,
    conditionsSnapshot: grant.conditionsSnapshot,
    status: grant.status,
    fulfilledAt: grant.fulfilledAt,
    fulfilledById: grant.fulfilledById,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
  };
}

/**
 * Subject-owned acceptance fields only. Waiver-version catalog text is not
 * copied, and a version from another event contributes no version number.
 */
function serializeVolunteerAcceptance(
  acceptance: VolunteerAcceptanceRow,
  profileEventId: string | undefined
) {
  const versionRow = acceptance.waiverVersion;
  const version =
    versionRow &&
    profileEventId != null &&
    acceptance.eventId === profileEventId &&
    versionRow.eventId === acceptance.eventId
      ? versionRow.version
      : null;
  return {
    id: acceptance.id,
    eventId: acceptance.eventId,
    profileId: acceptance.profileId,
    waiverVersionId: acceptance.waiverVersionId,
    version,
    textSnapshot: acceptance.textSnapshot,
    textSha256: acceptance.textSha256,
    typedName: acceptance.typedName,
    acceptedAt: acceptance.acceptedAt,
  };
}

type IdRow = { id: string };

/**
 * Re-read discovered ids by primary key. `owns` is the in-memory check against
 * the fixed identifier set. A row that no longer matches is dropped. This does
 * not discover new rows.
 */
export async function idsThen<T extends IdRow>(
  ids: readonly string[],
  findMany: (args: { where: { id: { in: string[] } } }) => Promise<readonly T[]>,
  owns: (row: T) => boolean,
): Promise<T[]> {
  if (ids.length === 0) return [];
  const allowed = new Set(ids);
  const reread = await findMany({ where: { id: { in: [...allowed] } } });
  return reread.filter((row) => allowed.has(row.id) && owns(row));
}

/** Indexed lookup on the fixed subject set. Read-only. Stays outside the erasure write transaction. */
async function findWhere<T>(
  where: Record<string, unknown> | null,
  findMany: (args: { where: Record<string, unknown> }) => Promise<T[]>,
): Promise<T[]> {
  return where ? findMany({ where }) : [];
}

export async function discoverTargets(db: DataSubjectDb, subjectEmail: string, fixedClerkIds?: readonly string[], retainedRegistrationIds: readonly string[] = [], phones: readonly string[] = []) {
  const emails = subjectEmailLookupValues(subjectEmail);
  const { registrations, clerkIds } = await findSubjectRegistrations(db, subjectEmail, fixedClerkIds, phones);
  const registrationIds = [...new Set([...retainedRegistrationIds, ...registrations.map((row) => row.id)])];
  // Retain own registration ids after their identifying fields have been erased.
  const answers = registrationIds.length > 0
    ? await db.registrationAnswer.findMany({ where: { registrationId: { in: registrationIds } } })
    : [];
  const regExtra = registrationIds.length ? [{ registrationId: { in: registrationIds } }] : [];
  const profiles = await findSubjectVolunteerProfiles(db, subjectEmail, phones);
  const evidence = await findSubjectVolunteerEvidence(db, profiles);
  const [scholarshipWhere, virtualWhere, orderWhere, seatWhere, cfpWhere, commWhere] = await Promise.all([
    emailMatchWhere(db, 'ScholarshipApplication', ['email'], emails, await phoneMatchClauses(db, 'ScholarshipApplication', phones)),
    emailMatchWhere(db, 'VirtualRegistration', ['email'], emails, regExtra),
    emailMatchWhere(db, 'TicketOrder', ['purchaserEmail', 'billingEmail'], emails),
    emailMatchWhere(db, 'GroupSeat', ['inviteEmail'], emails, regExtra),
    emailMatchWhere(db, 'CfpSubmission', ['email'], emails, clerkIds.length ? [{ clerkUserId: { in: clerkIds } }] : []),
    emailMatchWhere(db, 'SpeakerComm', ['recipientEmail'], emails),
  ]);
  const [scholarships, virtuals, orders, seats, cfps, comms] = await Promise.all([
    findWhere(scholarshipWhere, (args) => db.scholarshipApplication.findMany(args)),
    findWhere(virtualWhere, (args) => db.virtualRegistration.findMany(args)),
    findWhere(orderWhere, (args) => db.ticketOrder.findMany(args)),
    findWhere(seatWhere, (args) => db.groupSeat.findMany(args)),
    findWhere(cfpWhere, (args) => db.cfpSubmission.findMany(args)),
    findWhere(commWhere, (args) => db.speakerComm.findMany(args)),
  ]);
  return {
    registrations,
    answers,
    profiles,
    scholarships, virtuals, orders, seats, cfps, comms, grants: evidence.grants,
    clerkIds,
    acceptances: evidence.acceptances,
    registrationIds,
    scholarshipIds: scholarships.map((row) => row.id),
    virtualIds: virtuals.map((row) => row.id),
    orderIds: orders.map((row) => row.id),
    seatIds: seats.map((row) => row.id),
    cfpIds: cfps.map((row) => row.id),
    commIds: comms.map((row) => row.id),
    volunteerIds: profiles.map((row) => row.id),
    grantIds: evidence.grants.map((row) => row.id),
  };
}

export {
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
  serializeVolunteerAcceptance,
  serializeVolunteerGrant,
  serializeVolunteerProfile,
};

/** Shared by order writes and verification so another party never keeps an order pending. */
export function hasPendingOrderErasure(row: {
  purchaserFirstName: string; purchaserLastName: string; purchaserEmail: string;
  billingContactName: string; billingEmail: string; billingCompany: string | null;
  billingAddress: string; taxId: string | null;
}, emails: readonly string[]): boolean {
  return erasureDataChanges(row, payload.TicketOrder(row, emails));
}
/** Keep exactly the primary rows that still require the existing erasure writes. */
export function pendingTargets(targets: Awaited<ReturnType<typeof discoverTargets>>, emails: readonly string[]) {
  return {
    RegistrationAnswer: targets.answers.filter((row) => erasureDataChanges(row, payload.RegistrationAnswer())).map((row) => row.id),
    Registration: targets.registrations.filter((row) => !isRegistrationErased(row)).map((row) => row.id),
    ScholarshipApplication: targets.scholarships.filter((row) => erasureDataChanges(row, payload.ScholarshipApplication(row))).map((row) => row.id),
    VirtualRegistration: targets.virtuals.filter((row) => erasureDataChanges(row, payload.VirtualRegistration(row))).map((row) => row.id),
    TicketOrder: targets.orders.filter((row) => hasPendingOrderErasure(row, emails)).map((row) => row.id),
    GroupSeat: targets.seats.filter((row) => erasureDataChanges(row, payload.GroupSeat(row, emails))).map((row) => row.id),
    CfpSubmission: targets.cfps.filter((row) => erasureDataChanges(row, payload.CfpSubmission(row))).map((row) => row.id),
    SpeakerComm: targets.comms.filter((row) => erasureDataChanges(row, payload.SpeakerComm(row))).map((row) => row.id),
    VolunteerProfile: targets.profiles.filter((row) => !isVolunteerProfileErased(row)).map((row) => row.id),
    VolunteerBenefitGrant: targets.grants.filter((row) =>
      !isVolunteerGrantTextRedacted(row)).map((row) => row.id),
  };
}
