/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';

import type { DataSubjectDb, VolunteerProfilePiiSnapshot } from './subject';
import {
  legacyErasureHash,
  subjectEmailLookupValues,
  isAnonymizedEmail,
  normalizeSubjectEmail,
  parseErasedAlias,
  subjectErasureHash,
} from './alias';

type VolunteerLookup =
  | { kind: 'exact'; email: string }
  | { kind: 'subject'; email: string; emails: string[]; hashes: string[]; prefixes: string[] };

/**
 * Original-email lookup expands to both keyed and legacy canonical aliases
 * and derived aliases with either exact subject hash. An already-anonymized
 * request stays on that exact mailbox: it is not hashed again, and it does
 * not expand to other aliases.
 */
function volunteerLookup(subjectEmail: string): VolunteerLookup {
  const email = normalizeSubjectEmail(subjectEmail);
  if (parseErasedAlias(email) || isAnonymizedEmail(email)) {
    return { kind: 'exact', email };
  }
  const hash = subjectErasureHash(email);
  return {
    kind: 'subject',
    email,
    emails: subjectEmailLookupValues(email),
    hashes: [hash, legacyErasureHash(email)],
    prefixes: [hash, legacyErasureHash(email)].map(value => `erased+${value}.`),
  };
}

function volunteerFieldMatches(
  value: string | null | undefined,
  lookup: VolunteerLookup
): boolean {
  if (!value) return false;
  const email = normalizeSubjectEmail(value);
  if (lookup.kind === 'exact') return email === lookup.email;
  if (lookup.emails.includes(email)) return true;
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
  const exact = lookup.emails;
  return {
    OR: [
      ...exact.flatMap((email) => [
        { emailNormalized: { equals: email, mode: 'insensitive' as const } },
        { email: { equals: email, mode: 'insensitive' as const } },
      ]),
      ...lookup.prefixes.flatMap(prefix => [
        { emailNormalized: { startsWith: prefix, mode: 'insensitive' as const } },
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
 * mailbox, both keyed and legacy canonical aliases, and derived aliases
 * whose full subject hash and suffix shape match. An already-anonymized request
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

export {
  findSubjectVolunteerEvidence,
  findSubjectVolunteerProfiles,
};
