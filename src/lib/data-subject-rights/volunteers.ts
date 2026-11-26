/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';

import type { DataSubjectDb, VolunteerProfilePiiSnapshot } from './subject';
import {
  anonymizeEmail,
  findSubjectRegistrations,
  isAnonymizedEmail,
  legacyAnonymizeEmail,
  legacyErasureHash,
  normalizeSubjectEmail,
  parseErasedAlias,
  subjectEmailLookupValues,
  subjectErasureHash,
} from './subject';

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
export function subjectVolunteerOwnership(subjectEmail: string): {
  where: Prisma.VolunteerProfileWhereInput;
  owns: (row: { email?: string | null; emailNormalized?: string | null }) => boolean;
} {
  const lookup = volunteerLookup(subjectEmail);
  return {
    where: volunteerProfileWhere(lookup),
    owns: (row) =>
      volunteerFieldMatches(row.emailNormalized, lookup) ||
      volunteerFieldMatches(row.email, lookup),
  };
}

async function findSubjectVolunteerProfiles(
  db: DataSubjectDb,
  subjectEmail: string
): Promise<VolunteerProfileRow[]> {
  const ownership = subjectVolunteerOwnership(subjectEmail);
  const rows = await db.volunteerProfile.findMany({
    where: ownership.where,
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

function unionById<T extends IdRow>(groups: ReadonlyArray<readonly T[]>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const group of groups) {
    for (const row of group) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

function fieldStillMatches(value: unknown, spec: unknown): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return value === spec;
  const check = spec as { equals?: unknown; in?: unknown; startsWith?: unknown; mode?: unknown };
  const insensitive = check.mode === 'insensitive';
  if ('equals' in check) {
    if (typeof value !== 'string' || typeof check.equals !== 'string') return false;
    return insensitive ? value.toLowerCase() === check.equals.toLowerCase() : value === check.equals;
  }
  if ('in' in check) {
    return typeof value === 'string' && Array.isArray(check.in) && check.in.includes(value);
  }
  if ('startsWith' in check) {
    if (typeof value !== 'string' || typeof check.startsWith !== 'string') return false;
    const hay = insensitive ? value.toLowerCase() : value;
    const needle = insensitive ? check.startsWith.toLowerCase() : check.startsWith;
    return hay.startsWith(needle);
  }
  return false;
}

/** Fail closed: an unrecognized predicate does not keep the row. */
function rowMatchesOwnership(row: object, where: object): boolean {
  const record = where as Record<string, unknown>;
  const asClause = (clause: unknown) =>
    clause !== null && typeof clause === 'object' && !Array.isArray(clause)
      ? (clause as Record<string, unknown>)
      : null;
  if (Array.isArray(record.AND)) {
    return record.AND.every((clause) => {
      const next = asClause(clause);
      return next !== null && rowMatchesOwnership(row, next);
    });
  }
  if (Array.isArray(record.OR)) {
    return record.OR.some((clause) => {
      const next = asClause(clause);
      return next !== null && rowMatchesOwnership(row, next);
    });
  }
  const keys = Object.keys(record);
  if (keys.length === 0) return false;
  const fields = row as Record<string, unknown>;
  return keys.every((key) => fieldStillMatches(fields[key], record[key]));
}

/**
 * Re-read discovered ids with the same ownership predicate used in discovery.
 * A row that no longer matches is dropped. `owns` is the stricter in-memory
 * half of that predicate when the query alone can over-match.
 */
export async function idsThen<T extends IdRow>(
  ids: readonly string[],
  findMany: (args: { where: Record<string, unknown> }) => Promise<readonly T[]>,
  ownership: Record<string, unknown>,
  owns?: (row: T) => boolean,
): Promise<T[]> {
  const stillOwns = (row: T) =>
    owns ? owns(row) : rowMatchesOwnership(row, ownership);
  const matched = (await findMany({ where: ownership })).filter(stillOwns);
  if (ids.length === 0) return unionById([matched]);
  const reread = await findMany({
    where: { AND: [{ id: { in: [...ids] } }, ownership] },
  });
  const allowed = new Set(ids);
  return unionById([
    reread.filter((row) => allowed.has(row.id) && stillOwns(row)),
    matched,
  ]);
}

/** Indexed lookup on the fixed subject set. Read-only. Stays outside the erasure write transaction. */
export async function discoverTargets(db: DataSubjectDb, subjectEmail: string) {
  const emails = subjectEmailLookupValues(subjectEmail);
  const { registrations, clerkIds } = await findSubjectRegistrations(db, subjectEmail);
  const or = emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } }));
  const profiles = await findSubjectVolunteerProfiles(db, subjectEmail);
  const evidence = await findSubjectVolunteerEvidence(db, profiles);
  const [scholarships, virtuals, orders, seats, cfps, comms] = await Promise.all([
    db.scholarshipApplication.findMany({ where: { OR: or } }),
    db.virtualRegistration.findMany({ where: { OR: or } }),
    db.ticketOrder.findMany({
      where: {
        OR: emails.flatMap((email) => [
          { purchaserEmail: { equals: email, mode: 'insensitive' as const } },
          { billingEmail: { equals: email, mode: 'insensitive' as const } },
        ]),
      },
    }),
    db.groupSeat.findMany({
      where: { OR: emails.map((email) => ({ inviteEmail: { equals: email, mode: 'insensitive' as const } })) },
    }),
    db.cfpSubmission.findMany({
      where: {
        OR: [...or, ...(clerkIds.length ? [{ clerkUserId: { in: clerkIds } }] : [])],
      },
    }),
    db.speakerComm.findMany({
      where: {
        OR: emails.map((email) => ({ recipientEmail: { equals: email, mode: 'insensitive' as const } })),
      },
    }),
  ]);
  return {
    registrations,
    profiles,
    clerkIds,
    acceptances: evidence.acceptances,
    registrationIds: registrations.map((row) => row.id),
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
