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

type VolunteerProfileRow = VolunteerProfilePiiSnapshot & {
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
async function findSubjectVolunteerProfiles(
  db: DataSubjectDb,
  subjectEmail: string
): Promise<VolunteerProfileRow[]> {
  const lookup = volunteerLookup(subjectEmail);
  const rows = await db.volunteerProfile.findMany({
    where: volunteerProfileWhere(lookup),
  });
  return rows.filter(
    (row) =>
      volunteerFieldMatches(row.emailNormalized, lookup) ||
      volunteerFieldMatches(row.email, lookup)
  );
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

async function readByIds<T extends IdRow>(
  ids: readonly string[],
  findMany: (args: { where: { id: { in: string[] } } }) => Promise<readonly T[]>,
): Promise<T[]> {
  if (ids.length === 0) return [];
  return [...(await findMany({ where: { id: { in: [...ids] } } }))];
}

/** Discovered ids, plus rows the indexed lookup still matches. */
export async function idsThen<T extends IdRow>(
  ids: readonly string[],
  findMany: (args: { where: { id: { in: string[] } } }) => Promise<readonly T[]>,
  matched: readonly T[],
): Promise<T[]> {
  return unionById([await readByIds(ids, findMany), matched]);
}

/** Indexed id harvest. Read-only. Stays outside the erasure write transaction. */
export async function discoverTargets(db: DataSubjectDb, subjectEmail: string) {
  const emails = subjectEmailLookupValues(subjectEmail);
  const { registrations, clerkUserIds } = await findSubjectRegistrations(db, subjectEmail);
  const registrationIds = registrations.map((row) => row.id);
  const or = emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } }));
  const profiles = await findSubjectVolunteerProfiles(db, subjectEmail);
  const evidence = await findSubjectVolunteerEvidence(db, profiles);
  const [scholarships, virtuals, orders, seats, cfps, comms] = await Promise.all([
    db.scholarshipApplication.findMany({ where: { OR: or } }),
    db.virtualRegistration.findMany({
      where: {
        OR: [...or, ...(registrationIds.length ? [{ registrationId: { in: registrationIds } }] : [])],
      },
    }),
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
      where: { OR: [...or, ...(clerkUserIds.length ? [{ clerkUserId: { in: clerkUserIds } }] : [])] },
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
    clerkIds: clerkUserIds,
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
