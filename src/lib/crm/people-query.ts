/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { CRM_PERSON_KINDS, type CrmPersonKind } from "@/lib/crm/local-core";

export const CRM_PEOPLE_SOURCES = [
  "contact",
  "registration",
  "speaker",
  "sponsor",
  "vendor",
  "volunteer",
] as const;

export type CrmPeopleSource = (typeof CRM_PEOPLE_SOURCES)[number];
export type CrmLegacyPeopleSource = Exclude<CrmPeopleSource, "contact">;

// The CRM cursor stores a version byte, a two-byte sort-key length, the UTF-8
// sort key, and a source key of at most 64 bytes. At 78 Unicode code points the
// worst case is 379 bytes, or 506 base64url characters, within the shared
// 512-character request-token ceiling. PostgreSQL LEFT and Array.from both
// truncate by code point, so astral characters are never split.
export const CRM_PEOPLE_SORT_NAME_MAX = 78;
const CRM_PEOPLE_SOURCE_KEY_MAX_BYTES = 64;
const CRM_PEOPLE_CURSOR_MAX_LENGTH = 512;
const CRM_PEOPLE_CURSOR_VERSION = 1;

interface CrmPeopleCursor {
  v: string;
  id: string;
}

export function encodeCrmPeopleCursor(cursor: CrmPeopleCursor): string {
  const valueBytes = Buffer.from(cursor.v, "utf8");
  const idBytes = Buffer.from(cursor.id, "utf8");
  if (
    Array.from(cursor.v).length > CRM_PEOPLE_SORT_NAME_MAX ||
    !cursor.id ||
    idBytes.length > CRM_PEOPLE_SOURCE_KEY_MAX_BYTES
  ) {
    throw new Error("CRM people cursor value exceeds its encoded bound");
  }

  const payload = Buffer.allocUnsafe(3 + valueBytes.length + idBytes.length);
  payload.writeUInt8(CRM_PEOPLE_CURSOR_VERSION, 0);
  payload.writeUInt16BE(valueBytes.length, 1);
  valueBytes.copy(payload, 3);
  idBytes.copy(payload, 3 + valueBytes.length);
  const token = payload.toString("base64url");
  if (token.length > CRM_PEOPLE_CURSOR_MAX_LENGTH) {
    throw new Error("CRM people cursor exceeds the request-token ceiling");
  }
  return token;
}

export function decodeCrmPeopleCursor(
  token: string | null | undefined,
): CrmPeopleCursor | null {
  if (!token || token.length > CRM_PEOPLE_CURSOR_MAX_LENGTH) return null;
  try {
    const payload = Buffer.from(token, "base64url");
    if (
      payload.length < 4 ||
      payload.readUInt8(0) !== CRM_PEOPLE_CURSOR_VERSION ||
      payload.toString("base64url") !== token
    ) {
      return null;
    }

    const valueLength = payload.readUInt16BE(1);
    const idOffset = 3 + valueLength;
    if (
      idOffset >= payload.length ||
      payload.length - idOffset > CRM_PEOPLE_SOURCE_KEY_MAX_BYTES
    ) {
      return null;
    }

    const valueBytes = payload.subarray(3, idOffset);
    const idBytes = payload.subarray(idOffset);
    const v = valueBytes.toString("utf8");
    const id = idBytes.toString("utf8");
    if (
      !id ||
      Array.from(v).length > CRM_PEOPLE_SORT_NAME_MAX ||
      !Buffer.from(v, "utf8").equals(valueBytes) ||
      !Buffer.from(id, "utf8").equals(idBytes)
    ) {
      return null;
    }
    return { v, id };
  } catch {
    return null;
  }
}

export interface CrmPeopleCandidate {
  source: CrmPeopleSource;
  sourceKey: string;
  contactId: string | null;
  subjectKind: CrmPersonKind | null;
  subjectId: string;
  name: string;
  email: string | null;
  organization: string | null;
  isProspect: boolean;
  sortName: string;
}

export interface CrmPeopleCandidateQueryInput {
  eventId: string;
  organizationId: string | null;
  q: string;
  kind: string | null;
  cursor: string | null;
  pageSize: number;
  /**
   * Preserve organization-wide outreach prospects by default. Event-scoped
   * MCP callers set this to false so event membership is enforced in SQL
   * before filtering and keyset pagination.
   */
  includeOrganizationProspects: boolean;
}

interface SourceQueryInput extends CrmPeopleCandidateQueryInput {
  after: { v: string; id: string } | null;
  limit: number;
}

export interface CrmPeopleCandidatePage {
  candidates: CrmPeopleCandidate[];
  nextCursor: string | null;
  legacyFallbackSources: CrmLegacyPeopleSource[];
}

export interface CrmPeopleHydration {
  candidateKey: string;
  kinds: CrmPersonKind[];
  roles: string[];
  contactTags: string[];
  assignedTags: string[];
  openTaskCount: number;
  primaryKind: CrmPersonKind;
  primaryId: string;
}

export type CrmPeopleSourceLoader = (
  source: CrmPeopleSource,
  input: SourceQueryInput,
) => Promise<CrmPeopleCandidate[]>;

type HydrationLoader = (
  eventId: string,
  candidates: CrmPeopleCandidate[],
) => Promise<CrmPeopleHydration[]>;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function normalizedEmailSql(expression: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`NULLIF(LOWER(TRIM(${expression})), '')`;
}

function contactDisplayNameSql(alias: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(
    NULLIF(TRIM(CONCAT_WS(
      ' ',
      NULLIF(TRIM(${alias}."firstName"), ''),
      NULLIF(TRIM(${alias}."lastName"), '')
    )), ''),
    NULLIF(TRIM(${alias}."companyName"), ''),
    NULLIF(TRIM(${alias}.email), ''),
    'Unknown'
  )`;
}

function personDisplayNameSql(
  firstName: Prisma.Sql,
  lastName: Prisma.Sql,
  email: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`COALESCE(
    NULLIF(TRIM(CONCAT_WS(
      ' ',
      NULLIF(TRIM(${firstName}), ''),
      NULLIF(TRIM(${lastName}), '')
    )), ''),
    NULLIF(TRIM(${email}), ''),
    'Unknown'
  )`;
}

function normalizedSortNameSql(name: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`LEFT(LOWER(TRIM(${name})), ${CRM_PEOPLE_SORT_NAME_MAX})`;
}

function roleLabelSql(kind: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE ${kind}::text
    WHEN 'REGISTRATION' THEN 'Attendee'
    WHEN 'SPEAKER' THEN 'Speaker'
    WHEN 'SPONSOR_CONTACT' THEN 'Sponsor contact'
    WHEN 'VENDOR' THEN 'Vendor'
    WHEN 'VOLUNTEER' THEN 'Volunteer'
    WHEN 'PARTNER' THEN 'Partner'
    ELSE ''
  END`;
}

function eligibleContactsSql(input: SourceQueryInput): Prisma.Sql {
  if (!input.organizationId) {
    return Prisma.sql`
      SELECT NULL::text AS id, NULL::text AS "normalizedEmail"
      WHERE FALSE
    `;
  }

  const prospectEligibility = !input.includeOrganizationProspects
    ? Prisma.empty
    : Prisma.sql`
        OR (
          c."isProspect" = TRUE
          AND NOT EXISTS (
            SELECT 1
            FROM "CrmContactLink" registration_link
            WHERE registration_link."contactId" = c.id
              AND registration_link."subjectKind"::text = 'REGISTRATION'
          )
        )
      `;

  return Prisma.sql`
    SELECT
      c.id,
      ${normalizedEmailSql(Prisma.sql`c.email`)} AS "normalizedEmail"
    FROM "CrmContact" c
    WHERE c."organizationId" = ${input.organizationId}
      AND (
        EXISTS (
          SELECT 1
          FROM "CrmContactLink" eligible_link
          WHERE eligible_link."contactId" = c.id
            AND eligible_link."eventId" = ${input.eventId}
        )
        ${prospectEligibility}
      )
  `;
}

function contactKindFilterSql(input: SourceQueryInput): Prisma.Sql {
  const kind = input.kind;
  if (!kind || kind === "all") return Prisma.empty;
  if (!(CRM_PERSON_KINDS as readonly string[]).includes(kind)) {
    return Prisma.sql`AND FALSE`;
  }

  if (kind === "PARTNER") {
    return Prisma.sql`
      AND (
        EXISTS (
          SELECT 1
          FROM "CrmContactLink" kind_link
          WHERE kind_link."contactId" = c.id
            AND (kind_link."eventId" = ${input.eventId} OR kind_link."eventId" IS NULL)
            AND kind_link."subjectKind"::text = 'PARTNER'
        )
        OR NOT EXISTS (
          SELECT 1
          FROM "CrmContactLink" person_link
          WHERE person_link."contactId" = c.id
            AND (person_link."eventId" = ${input.eventId} OR person_link."eventId" IS NULL)
            AND person_link."subjectKind"::text IN (
              'REGISTRATION', 'SPEAKER', 'SPONSOR_CONTACT', 'VENDOR',
              'VOLUNTEER', 'PARTNER'
            )
        )
      )
    `;
  }

  return Prisma.sql`
    AND EXISTS (
      SELECT 1
      FROM "CrmContactLink" kind_link
      WHERE kind_link."contactId" = c.id
        AND (kind_link."eventId" = ${input.eventId} OR kind_link."eventId" IS NULL)
        AND kind_link."subjectKind"::text = ${kind}
    )
  `;
}

function contactSearchSql(input: SourceQueryInput): Prisma.Sql {
  const q = input.q.trim();
  if (!q) return Prisma.empty;
  const pattern = `%${escapeLike(q)}%`;
  const displayName = contactDisplayNameSql(Prisma.sql`c`);
  const roleLabel = roleLabelSql(Prisma.sql`search_link."subjectKind"`);

  return Prisma.sql`
    AND (
      ${displayName} ILIKE ${pattern} ESCAPE '\\'
      OR c.email ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(c."companyName", '') ILIKE ${pattern} ESCAPE '\\'
      OR EXISTS (
        SELECT 1
        FROM UNNEST(c.tags) imported_tag(value)
        WHERE imported_tag.value ILIKE ${pattern} ESCAPE '\\'
      )
      OR EXISTS (
        SELECT 1
        FROM "CrmContactLink" search_link
        WHERE search_link."contactId" = c.id
          AND (search_link."eventId" = ${input.eventId} OR search_link."eventId" IS NULL)
          AND search_link."subjectKind"::text <> 'EVENT_SPONSOR'
          AND ${roleLabel} ILIKE ${pattern} ESCAPE '\\'
      )
      OR (
        NOT EXISTS (
          SELECT 1
          FROM "CrmContactLink" any_person_link
          WHERE any_person_link."contactId" = c.id
            AND (any_person_link."eventId" = ${input.eventId} OR any_person_link."eventId" IS NULL)
            AND any_person_link."subjectKind"::text <> 'EVENT_SPONSOR'
        )
        AND EXISTS (
          SELECT 1
          FROM UNNEST(c."roleHints") role_hint(value)
          WHERE role_hint.value ILIKE ${pattern} ESCAPE '\\'
        )
      )
      OR EXISTS (
        SELECT 1
        FROM "CrmContactLink" tag_link
        INNER JOIN "CrmTagAssignment" assignment
          ON assignment."eventId" = ${input.eventId}
          AND assignment."subjectKind"::text = tag_link."subjectKind"::text
          AND assignment."subjectId" = tag_link."subjectId"
        INNER JOIN "CrmTag" tag ON tag.id = assignment."tagId"
        WHERE tag_link."contactId" = c.id
          AND (tag_link."eventId" = ${input.eventId} OR tag_link."eventId" IS NULL)
          AND tag_link."subjectKind"::text <> 'EVENT_SPONSOR'
          AND tag.name ILIKE ${pattern} ESCAPE '\\'
      )
    )
  `;
}

function cursorSql(after: SourceQueryInput["after"]): Prisma.Sql {
  if (!after) return Prisma.empty;
  return Prisma.sql`
    AND (
      candidate."sortName" COLLATE "C" > ${after.v}::text COLLATE "C"
      OR (
        candidate."sortName" COLLATE "C" = ${after.v}::text COLLATE "C"
        AND candidate."sourceKey" COLLATE "C" > ${after.id}::text COLLATE "C"
      )
    )
  `;
}

function buildContactQuery(input: SourceQueryInput): Prisma.Sql {
  if (!input.organizationId) {
    throw new Error("contact source requires organizationId");
  }
  const displayName = contactDisplayNameSql(Prisma.sql`c`);
  const sortName = normalizedSortNameSql(displayName);

  return Prisma.sql`
    WITH "EligibleContacts" AS (${eligibleContactsSql(input)}),
    candidate AS (
      SELECT
        'contact'::text AS source,
        ('contact:' || c.id)::text AS "sourceKey",
        c.id::text AS "contactId",
        NULL::text AS "subjectKind",
        c.id::text AS "subjectId",
        ${displayName}::text AS name,
        c.email::text AS email,
        c."companyName"::text AS organization,
        c."isProspect"::boolean AS "isProspect",
        ${sortName}::text AS "sortName"
      FROM "CrmContact" c
      INNER JOIN "EligibleContacts" eligible ON eligible.id = c.id
      WHERE TRUE
        ${contactKindFilterSql(input)}
        ${contactSearchSql(input)}
    )
    SELECT *
    FROM candidate
    WHERE TRUE
      ${cursorSql(input.after)}
    ORDER BY candidate."sortName" COLLATE "C", candidate."sourceKey" COLLATE "C"
    LIMIT ${input.limit}
  `;
}

function higherEmailsSql(
  source: CrmLegacyPeopleSource,
  input: SourceQueryInput,
): Prisma.Sql {
  const selects: Prisma.Sql[] = [];

  if (source !== "registration") {
    selects.push(Prisma.sql`
      SELECT ${normalizedEmailSql(Prisma.sql`registration.email`)} AS email
      FROM "Registration" registration
      WHERE registration."eventId" = ${input.eventId}
        AND ${normalizedEmailSql(Prisma.sql`registration.email`)} IS NOT NULL
    `);
  }

  if (["sponsor", "vendor", "volunteer"].includes(source)) {
    selects.push(Prisma.sql`
      SELECT ${normalizedEmailSql(Prisma.sql`speaker.email`)} AS email
      FROM "CfpSubmission" speaker
      WHERE speaker."eventId" = ${input.eventId}
        AND speaker.status::text IN ('ACCEPTED', 'CONFIRMED')
        AND ${normalizedEmailSql(Prisma.sql`speaker.email`)} IS NOT NULL
    `);
  }

  if (["vendor", "volunteer"].includes(source)) {
    selects.push(Prisma.sql`
      SELECT ${normalizedEmailSql(Prisma.sql`COALESCE(primary_contact.email, sponsor."contactEmail")`)} AS email
      FROM (
        SELECT DISTINCT event_sponsor."sponsorId"
        FROM "EventSponsor" event_sponsor
        WHERE event_sponsor."eventId" = ${input.eventId}
      ) event_sponsors
      INNER JOIN "Sponsor" sponsor ON sponsor.id = event_sponsors."sponsorId"
      LEFT JOIN LATERAL (
        SELECT contact.email
        FROM "OrgPartnerContact" contact
        WHERE contact."sponsorId" = sponsor.id AND contact."isPrimary" = TRUE
        ORDER BY contact."createdAt" ASC
        LIMIT 1
      ) primary_contact ON TRUE
      WHERE ${normalizedEmailSql(Prisma.sql`COALESCE(primary_contact.email, sponsor."contactEmail")`)} IS NOT NULL
    `);
  }

  if (source === "volunteer") {
    selects.push(Prisma.sql`
      SELECT ${normalizedEmailSql(Prisma.sql`vendor."contactEmail"`)} AS email
      FROM "Vendor" vendor
      WHERE vendor."eventId" = ${input.eventId}
        AND ${normalizedEmailSql(Prisma.sql`vendor."contactEmail"`)} IS NOT NULL
    `);
  }

  if (selects.length === 0) {
    return Prisma.sql`SELECT NULL::text AS email WHERE FALSE`;
  }
  return Prisma.join(selects, " UNION ");
}

function legacyBaseSql(
  source: CrmLegacyPeopleSource,
  input: SourceQueryInput,
): Prisma.Sql {
  switch (source) {
    case "registration": {
      const name = personDisplayNameSql(
        Prisma.sql`registration."firstName"`,
        Prisma.sql`registration."lastName"`,
        Prisma.sql`registration.email`,
      );
      return Prisma.sql`
        SELECT
          'registration'::text AS source,
          ('registration:' || registration.id)::text AS "sourceKey",
          NULL::text AS "contactId",
          'REGISTRATION'::text AS "subjectKind",
          registration.id::text AS "subjectId",
          ${name}::text AS name,
          registration.email::text AS email,
          registration.organization::text AS organization,
          FALSE AS "isProspect",
          ${normalizedSortNameSql(name)}::text AS "sortName",
          ${normalizedEmailSql(Prisma.sql`registration.email`)} AS "normalizedEmail"
        FROM "Registration" registration
        WHERE registration."eventId" = ${input.eventId}
      `;
    }
    case "speaker": {
      const name = personDisplayNameSql(
        Prisma.sql`speaker."firstName"`,
        Prisma.sql`speaker."lastName"`,
        Prisma.sql`speaker.email`,
      );
      return Prisma.sql`
        SELECT
          'speaker'::text AS source,
          ('speaker:' || speaker.id)::text AS "sourceKey",
          NULL::text AS "contactId",
          'SPEAKER'::text AS "subjectKind",
          speaker.id::text AS "subjectId",
          ${name}::text AS name,
          speaker.email::text AS email,
          speaker.organization::text AS organization,
          FALSE AS "isProspect",
          ${normalizedSortNameSql(name)}::text AS "sortName",
          ${normalizedEmailSql(Prisma.sql`speaker.email`)} AS "normalizedEmail"
        FROM "CfpSubmission" speaker
        WHERE speaker."eventId" = ${input.eventId}
          AND speaker.status::text IN ('ACCEPTED', 'CONFIRMED')
      `;
    }
    case "sponsor": {
      const email = Prisma.sql`COALESCE(primary_contact.email, sponsor."contactEmail")`;
      const name = Prisma.sql`COALESCE(
        NULLIF(TRIM(COALESCE(primary_contact.name, sponsor."contactName")), ''),
        NULLIF(TRIM(sponsor."companyName"), ''),
        NULLIF(TRIM(${email}), ''),
        'Unknown'
      )`;
      return Prisma.sql`
        SELECT
          'sponsor'::text AS source,
          ('sponsor:' || sponsor.id)::text AS "sourceKey",
          NULL::text AS "contactId",
          'SPONSOR_CONTACT'::text AS "subjectKind",
          sponsor.id::text AS "subjectId",
          ${name}::text AS name,
          ${email}::text AS email,
          sponsor."companyName"::text AS organization,
          FALSE AS "isProspect",
          ${normalizedSortNameSql(name)}::text AS "sortName",
          ${normalizedEmailSql(email)} AS "normalizedEmail"
        FROM (
          SELECT DISTINCT event_sponsor."sponsorId"
          FROM "EventSponsor" event_sponsor
          WHERE event_sponsor."eventId" = ${input.eventId}
        ) event_sponsors
        INNER JOIN "Sponsor" sponsor ON sponsor.id = event_sponsors."sponsorId"
        LEFT JOIN LATERAL (
          SELECT contact.name, contact.email
          FROM "OrgPartnerContact" contact
          WHERE contact."sponsorId" = sponsor.id AND contact."isPrimary" = TRUE
          ORDER BY contact."createdAt" ASC
          LIMIT 1
        ) primary_contact ON TRUE
      `;
    }
    case "vendor": {
      const name = Prisma.sql`COALESCE(
        NULLIF(TRIM(vendor."contactName"), ''),
        NULLIF(TRIM(vendor.name), ''),
        NULLIF(TRIM(vendor."contactEmail"), ''),
        'Unknown'
      )`;
      return Prisma.sql`
        SELECT
          'vendor'::text AS source,
          ('vendor:' || vendor.id)::text AS "sourceKey",
          NULL::text AS "contactId",
          'VENDOR'::text AS "subjectKind",
          vendor.id::text AS "subjectId",
          ${name}::text AS name,
          vendor."contactEmail"::text AS email,
          vendor.name::text AS organization,
          FALSE AS "isProspect",
          ${normalizedSortNameSql(name)}::text AS "sortName",
          ${normalizedEmailSql(Prisma.sql`vendor."contactEmail"`)} AS "normalizedEmail"
        FROM "Vendor" vendor
        WHERE vendor."eventId" = ${input.eventId}
      `;
    }
    case "volunteer": {
      const name = Prisma.sql`COALESCE(
        NULLIF(TRIM(volunteer.name), ''),
        NULLIF(TRIM(volunteer.email), ''),
        'Unknown'
      )`;
      return Prisma.sql`
        SELECT
          'volunteer'::text AS source,
          ('volunteer:' || volunteer.id)::text AS "sourceKey",
          NULL::text AS "contactId",
          'VOLUNTEER'::text AS "subjectKind",
          volunteer.id::text AS "subjectId",
          ${name}::text AS name,
          volunteer.email::text AS email,
          NULL::text AS organization,
          FALSE AS "isProspect",
          ${normalizedSortNameSql(name)}::text AS "sortName",
          ${normalizedEmailSql(Prisma.sql`volunteer.email`)} AS "normalizedEmail"
        FROM "VolunteerSignup" volunteer
        WHERE volunteer."eventId" = ${input.eventId}
      `;
    }
  }
}

function legacySearchSql(input: SourceQueryInput): Prisma.Sql {
  const q = input.q.trim();
  if (!q) return Prisma.empty;
  const pattern = `%${escapeLike(q)}%`;
  const role = roleLabelSql(Prisma.sql`base."subjectKind"`);
  return Prisma.sql`
    AND (
      base.name ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(base.email, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(base.organization, '') ILIKE ${pattern} ESCAPE '\\'
      OR ${role} ILIKE ${pattern} ESCAPE '\\'
      OR EXISTS (
        SELECT 1
        FROM "CrmTagAssignment" assignment
        INNER JOIN "CrmTag" tag ON tag.id = assignment."tagId"
        WHERE assignment."eventId" = ${input.eventId}
          AND assignment."subjectKind"::text = base."subjectKind"
          AND assignment."subjectId" = base."subjectId"
          AND tag.name ILIKE ${pattern} ESCAPE '\\'
      )
    )
  `;
}

function buildLegacyQuery(
  source: CrmLegacyPeopleSource,
  input: SourceQueryInput,
): Prisma.Sql {
  return Prisma.sql`
    WITH "EligibleContacts" AS (${eligibleContactsSql(input)}),
    "HigherEmails" AS (${higherEmailsSql(source, input)}),
    base AS (${legacyBaseSql(source, input)}),
    deduped AS (
      SELECT
        base.*,
        ROW_NUMBER() OVER (
          PARTITION BY COALESCE(base."normalizedEmail", base."sourceKey")
          ORDER BY base."sortName" COLLATE "C", base."sourceKey" COLLATE "C"
        ) AS source_rank
      FROM base
      WHERE NOT EXISTS (
        SELECT 1
        FROM "EligibleContacts" eligible
        WHERE (
          base."normalizedEmail" IS NOT NULL
          AND eligible."normalizedEmail" = base."normalizedEmail"
        )
        OR EXISTS (
          SELECT 1
          FROM "CrmContactLink" actual_link
          WHERE actual_link."contactId" = eligible.id
            AND (actual_link."eventId" = ${input.eventId} OR actual_link."eventId" IS NULL)
            AND actual_link."subjectKind"::text = base."subjectKind"
            AND actual_link."subjectId" = base."subjectId"
        )
      )
      AND (
        base."normalizedEmail" IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM "HigherEmails" higher
          WHERE higher.email = base."normalizedEmail"
        )
      )
      ${legacySearchSql(input)}
    ),
    candidate AS (
      SELECT
        source,
        "sourceKey",
        "contactId",
        "subjectKind",
        "subjectId",
        name,
        email,
        organization,
        "isProspect",
        "sortName"
      FROM deduped
      WHERE source_rank = 1
    )
    SELECT *
    FROM candidate
    WHERE TRUE
      ${cursorSql(input.after)}
    ORDER BY candidate."sortName" COLLATE "C", candidate."sourceKey" COLLATE "C"
    LIMIT ${input.limit}
  `;
}

export function buildCrmPeopleSourceQuery(
  source: CrmPeopleSource,
  input: SourceQueryInput,
): Prisma.Sql {
  return source === "contact"
    ? buildContactQuery(input)
    : buildLegacyQuery(source, input);
}

function sourceMatchesKind(source: CrmLegacyPeopleSource, kind: string | null) {
  if (!kind || kind === "all") return true;
  const bySource: Record<CrmLegacyPeopleSource, CrmPersonKind> = {
    registration: "REGISTRATION",
    speaker: "SPEAKER",
    sponsor: "SPONSOR_CONTACT",
    vendor: "VENDOR",
    volunteer: "VOLUNTEER",
  };
  return bySource[source] === kind;
}

const defaultSourceLoader: CrmPeopleSourceLoader = async (source, input) => {
  return prisma.$queryRaw<CrmPeopleCandidate[]>(
    buildCrmPeopleSourceQuery(source, input),
  );
};

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function compareCandidates(
  left: CrmPeopleCandidate,
  right: CrmPeopleCandidate,
): number {
  const byName = compareUtf8(left.sortName, right.sortName);
  if (byName !== 0) return byName;
  return compareUtf8(left.sourceKey, right.sourceKey);
}

export async function queryCrmPeopleCandidates(
  input: CrmPeopleCandidateQueryInput,
  loadSource: CrmPeopleSourceLoader = defaultSourceLoader,
): Promise<CrmPeopleCandidatePage> {
  const after = decodeCrmPeopleCursor(input.cursor);
  const sourceInput: SourceQueryInput = {
    ...input,
    after,
    limit: input.pageSize + 1,
  };

  const sources = CRM_PEOPLE_SOURCES.filter((source) => {
    if (source === "contact") return Boolean(input.organizationId);
    return sourceMatchesKind(source, input.kind);
  });
  const batches = await Promise.all(
    sources.map(async (source) => {
      const rows = await loadSource(source, sourceInput);
      if (rows.length > sourceInput.limit) {
        throw new Error(
          `CRM people source ${source} exceeded its ${sourceInput.limit}-row query bound`,
        );
      }
      return rows;
    }),
  );

  const merged = batches.flat().sort(compareCandidates);
  const hasMore = merged.length > input.pageSize;
  const candidates = hasMore ? merged.slice(0, input.pageSize) : merged;
  const last = candidates[candidates.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCrmPeopleCursor({ v: last.sortName, id: last.sourceKey })
      : null;
  const legacyFallbackSources = Array.from(
    new Set(
      candidates
        .map((candidate) => candidate.source)
        .filter(
          (source): source is CrmLegacyPeopleSource => source !== "contact",
        ),
    ),
  );

  return { candidates, nextCursor, legacyFallbackSources };
}

interface RawHydrationRow {
  candidateKey: string;
  kinds: string[];
  roles: string[];
  contactTags: string[];
  assignedTags: string[];
  openTaskCount: number | bigint;
  primaryKind: string;
  primaryId: string;
}

export function buildCrmPeopleHydrationQuery(
  eventId: string,
  candidates: CrmPeopleCandidate[],
): Prisma.Sql {
  const values = candidates.map(
    (candidate) =>
      Prisma.sql`(
      ${candidate.sourceKey}::text,
      ${candidate.contactId}::text,
      ${candidate.subjectKind}::text,
      ${candidate.subjectId}::text
    )`,
  );

  return Prisma.sql`
    WITH selected("candidateKey", "contactId", "subjectKind", "subjectId") AS (
      VALUES ${Prisma.join(values)}
    ),
    links AS (
      SELECT
        selected."candidateKey",
        contact_link."subjectKind"::text AS kind,
        contact_link."subjectId"::text AS "subjectId"
      FROM selected
      INNER JOIN "CrmContactLink" contact_link
        ON contact_link."contactId" = selected."contactId"
      WHERE selected."contactId" IS NOT NULL
        AND (contact_link."eventId" = ${eventId} OR contact_link."eventId" IS NULL)
        AND contact_link."subjectKind"::text <> 'EVENT_SPONSOR'

      UNION ALL

      SELECT
        selected."candidateKey",
        selected."subjectKind" AS kind,
        selected."subjectId"
      FROM selected
      WHERE selected."contactId" IS NULL
    ),
    link_data AS (
      SELECT
        links.*,
        CASE links.kind
          WHEN 'REGISTRATION' THEN 0
          WHEN 'SPEAKER' THEN 1
          WHEN 'SPONSOR_CONTACT' THEN 2
          WHEN 'VENDOR' THEN 3
          WHEN 'VOLUNTEER' THEN 4
          WHEN 'PARTNER' THEN 5
          ELSE 99
        END AS priority,
        ${roleLabelSql(Prisma.sql`links.kind`)} AS role
      FROM links
      WHERE links.kind IN (
        'REGISTRATION', 'SPEAKER', 'SPONSOR_CONTACT',
        'VENDOR', 'VOLUNTEER', 'PARTNER'
      )
    ),
    rollup AS (
      SELECT
        link_data."candidateKey",
        ARRAY_AGG(DISTINCT link_data.kind ORDER BY link_data.kind) AS kinds,
        ARRAY_AGG(DISTINCT link_data.role ORDER BY link_data.role) AS roles,
        (ARRAY_AGG(link_data.kind ORDER BY link_data.priority, link_data."subjectId"))[1]
          AS "primaryKind",
        (ARRAY_AGG(link_data."subjectId" ORDER BY link_data.priority, link_data."subjectId"))[1]
          AS "primaryId"
      FROM link_data
      GROUP BY link_data."candidateKey"
    ),
    assigned_tags AS (
      SELECT
        link_data."candidateKey",
        ARRAY_AGG(DISTINCT tag.name ORDER BY tag.name) AS tags
      FROM link_data
      INNER JOIN "CrmTagAssignment" assignment
        ON assignment."eventId" = ${eventId}
        AND assignment."subjectKind"::text = link_data.kind
        AND assignment."subjectId" = link_data."subjectId"
      INNER JOIN "CrmTag" tag ON tag.id = assignment."tagId"
      GROUP BY link_data."candidateKey"
    ),
    open_tasks AS (
      SELECT
        link_data."candidateKey",
        COUNT(DISTINCT task.id)::integer AS count
      FROM link_data
      INNER JOIN "CrmTask" task
        ON task."eventId" = ${eventId}
        AND task."subjectKind"::text = link_data.kind
        AND task."subjectId" = link_data."subjectId"
        AND task."completedAt" IS NULL
      GROUP BY link_data."candidateKey"
    )
    SELECT
      selected."candidateKey",
      COALESCE(rollup.kinds, ARRAY['PARTNER']::text[]) AS kinds,
      COALESCE(
        rollup.roles,
        CASE
          WHEN CARDINALITY(contact."roleHints") > 0 THEN contact."roleHints"
          ELSE ARRAY['Partner']::text[]
        END
      ) AS roles,
      COALESCE(contact.tags, ARRAY[]::text[]) AS "contactTags",
      COALESCE(assigned_tags.tags, ARRAY[]::text[]) AS "assignedTags",
      COALESCE(open_tasks.count, 0)::integer AS "openTaskCount",
      COALESCE(rollup."primaryKind", 'PARTNER')::text AS "primaryKind",
      COALESCE(rollup."primaryId", selected."contactId", selected."subjectId")::text
        AS "primaryId"
    FROM selected
    LEFT JOIN "CrmContact" contact ON contact.id = selected."contactId"
    LEFT JOIN rollup ON rollup."candidateKey" = selected."candidateKey"
    LEFT JOIN assigned_tags
      ON assigned_tags."candidateKey" = selected."candidateKey"
    LEFT JOIN open_tasks ON open_tasks."candidateKey" = selected."candidateKey"
  `;
}

const defaultHydrationLoader: HydrationLoader = async (eventId, candidates) => {
  if (candidates.length === 0) return [];
  const rows = await prisma.$queryRaw<RawHydrationRow[]>(
    buildCrmPeopleHydrationQuery(eventId, candidates),
  );
  return rows.map((row) => {
    const kinds = row.kinds.filter((kind): kind is CrmPersonKind =>
      (CRM_PERSON_KINDS as readonly string[]).includes(kind),
    );
    const primaryKind = (
      (CRM_PERSON_KINDS as readonly string[]).includes(row.primaryKind)
        ? row.primaryKind
        : "PARTNER"
    ) as CrmPersonKind;
    return {
      ...row,
      kinds: kinds.length > 0 ? kinds : ["PARTNER"],
      roles: row.roles.filter(Boolean),
      contactTags: row.contactTags.filter(Boolean),
      assignedTags: row.assignedTags.filter(Boolean),
      openTaskCount: Number(row.openTaskCount),
      primaryKind,
    };
  });
};

export async function hydrateCrmPeopleCandidates(
  eventId: string,
  candidates: CrmPeopleCandidate[],
  loadHydration: HydrationLoader = defaultHydrationLoader,
): Promise<Map<string, CrmPeopleHydration>> {
  if (candidates.length === 0) return new Map();
  const rows = await loadHydration(eventId, candidates);
  const byCandidate = new Map(rows.map((row) => [row.candidateKey, row]));
  for (const candidate of candidates) {
    if (!byCandidate.has(candidate.sourceKey)) {
      throw new Error(
        `Missing CRM people hydration for ${candidate.sourceKey}`,
      );
    }
  }
  return byCandidate;
}
