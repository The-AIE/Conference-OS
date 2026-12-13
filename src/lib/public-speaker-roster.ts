/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';
import { strictSpeakerNameKey } from '@/lib/speaker-display';
import { isSchedulePublished, type ScheduleVisibilityState } from '@/lib/schedule-visibility';

export type PublicSpeakerInput = { eventId: string; startDate: Date; endDate: Date; scheduleStatus: ScheduleVisibilityState };
export type FeaturedSpeakerRow = { name: string; photo: string | null; title: string | null; company: string | null };
// Use ECMAScript whitespace rather than PostgreSQL's locale-dependent whitespace class.
const whitespace = '[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+';
// Derive from the SAME ECMAScript Unicode tables as strictSpeakerNameKey, never DB lower().
// Default lowercasing has one contextual rule (Final_Sigma) and one expansion (İ).
const unicode = { upper: '', lower: '', cased: '', ignorable: '' };
for (let cp = 1; cp <= 0x10ffff; cp++) {
  const char = String.fromCodePoint(cp);
  const lower = char.toLowerCase();
  if (char !== lower && char !== 'İ') { unicode.upper += char; unicode.lower += lower; }
  if (/\p{Case_Ignorable}/u.test(char)) unicode.ignorable += char;
  else if (/\p{Cased}/u.test(char)) unicode.cased += char;
}
const escapeClass = (value: string) => value.replace(/[\\\]\[\^\-]/g, '\\$&');
const ignorable = `[${escapeClass(unicode.ignorable)}]*`;
const cased = `[${escapeClass(unicode.cased)}]`;
const finalSigma = `(${cased}${ignorable})Σ(?!${ignorable}${cased})`;
export const speakerNameNormalization = Prisma.sql`SELECT ${unicode.upper}::text AS upper, ${unicode.lower}::text AS lower, ${finalSigma}::text AS sigma`;
export const speakerNameSqlKey = (column: Prisma.Sql) => Prisma.sql`btrim(regexp_replace(replace(translate(
  regexp_replace(coalesce(${optionalText(column)}, '') COLLATE "C", n.sigma, '\\1ς', 'g'),
  n.upper, n.lower), 'İ', 'i̇'), ${whitespace}, ' ', 'g')) COLLATE "C"`;

const optionalText = (column: Prisma.Sql) => Prisma.sql`nullif(regexp_replace(${column} COLLATE "C", ${`^${whitespace}|${whitespace}$`}, '', 'g'), '')`;

/** One SQL policy for existence and the teaser. Deduplicate identities before LIMIT, not sessions.
 * PostgreSQL may scan eligible rows, but returns at most eight narrow cards and no relation arrays.
 */
export async function loadPublicSpeakerPreview(input: PublicSpeakerInput): Promise<FeaturedSpeakerRow[]> {
  if (!isSchedulePublished(input.scheduleStatus)) return [];
  const rows = await prisma.$queryRaw<FeaturedSpeakerRow[]>(Prisma.sql`
    WITH normalization AS (${speakerNameNormalization}), people AS (
      SELECT s.id, s."sessionType", s."speakerName", s."startTime", p."displayOrder", p.id AS "personId",
        coalesce(p.name, s."speakerName") AS name,
        coalesce(${optionalText(Prisma.sql`p."imageUrl"`)}, CASE WHEN owner.inherits THEN ${optionalText(Prisma.sql`s."speakerPhoto"`)} END) AS photo,
        coalesce(${optionalText(Prisma.sql`p.title`)}, CASE WHEN owner.inherits THEN coalesce(${optionalText(Prisma.sql`s."speakerTitle"`)}, ${optionalText(Prisma.sql`c."jobTitle"`)}) END) AS title,
        coalesce(${optionalText(Prisma.sql`p.company`)}, CASE WHEN owner.inherits THEN coalesce(${optionalText(Prisma.sql`s."speakerCompany"`)}, ${optionalText(Prisma.sql`c.organization`)}) END) AS company,
        ${speakerNameSqlKey(Prisma.sql`coalesce(p.name, s."speakerName")`)} AS key
      FROM "Session" s CROSS JOIN normalization n
      LEFT JOIN "SessionSpeaker" p ON p."sessionId" = s.id AND ${speakerNameSqlKey(Prisma.sql`p.name`)} <> ''
      LEFT JOIN "CfpSubmission" c ON c."sessionId" = s.id
      CROSS JOIN LATERAL (SELECT ${speakerNameSqlKey(Prisma.sql`p.name`)} = ${speakerNameSqlKey(Prisma.sql`s."speakerName"`)}
        OR NOT EXISTS (SELECT 1 FROM "SessionSpeaker" o WHERE o."sessionId" = s.id
          AND ${speakerNameSqlKey(Prisma.sql`o.name`)} <> '' AND ${speakerNameSqlKey(Prisma.sql`o.name`)} = ${speakerNameSqlKey(Prisma.sql`s."speakerName"`)}) AS inherits) owner
      WHERE s."eventId" = ${input.eventId} AND s."isPublished" = true
        AND s."sessionType"::text NOT IN (${Prisma.join([...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES])})
        AND s."startTime" >= ${input.startDate} AND s."endTime" <= ${input.endDate}
        AND s."endTime" > s."startTime"
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY key ORDER BY "sessionType", "speakerName", "startTime", id, "displayOrder", "personId") AS rank
      FROM people WHERE key <> ''
    )
    SELECT name, photo, title, company FROM ranked WHERE rank = 1
    ORDER BY "sessionType", "speakerName", "startTime", id, "displayOrder", "personId" LIMIT 8
  `);
  const people = new Map<string, FeaturedSpeakerRow>();
  for (const row of rows) {
    const key = strictSpeakerNameKey(row.name);
    if (key && !people.has(key)) people.set(key, { ...row, name: row.name.trim() });
  }
  return [...people.values()].slice(0, 8);
}

/** The same bounded contract as the landing teaser; the landing page reuses its already-loaded array. */
export async function hasEventPublicSpeakerRoster(input: PublicSpeakerInput): Promise<boolean> {
  return (await loadPublicSpeakerPreview(input)).length > 0;
}
