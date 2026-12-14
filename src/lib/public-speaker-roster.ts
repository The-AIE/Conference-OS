/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { SPEAKER_KEY_UPPER, SPEAKER_KEY_LOWER, SPEAKER_WHITESPACE, resolvePublicSpeakerDisplay, speakerSnapshot, type LinkedSpeakerProfile } from "@/lib/speaker-display";
import type { FeaturedSpeakerRow } from "@/lib/public-preview-queries";

/** One statement, at most eight rows; no session collection crosses the database boundary. */
export async function loadPublicSpeakerRoster(eventId: string): Promise<FeaturedSpeakerRow[]> {
  const key = (value: Prisma.Sql) => Prisma.sql`translate(regexp_replace(btrim(coalesce(${value}, ''), w), spaces, ' ', 'g'), upper, lower) COLLATE "C"`;
  const rows = await prisma.$queryRaw<Array<FeaturedSpeakerRow & { profile: LinkedSpeakerProfile | null }>>(Prisma.sql`
WITH rules AS (SELECT ${SPEAKER_WHITESPACE}::text w, ${`[${SPEAKER_WHITESPACE}]+`}::text spaces,
 ${SPEAKER_KEY_UPPER}::text upper, ${SPEAKER_KEY_LOWER}::text lower), source AS (
 SELECT s.id, s."startTime", p.id pid, p."displayOrder",
 CASE WHEN p.id IS NULL THEN s."speakerClerkUserId" ELSE p."clerkUserId" END COLLATE "C" account,
 btrim(coalesce(p.name, s."speakerName"), w) name,
 ${key(Prisma.sql`coalesce(p.name, s."speakerName")`)} person_key,
 ${key(Prisma.sql`s."speakerName"`)} flat_key,
 ${key(Prisma.sql`c."firstName" || ' ' || c."lastName"`)} cfp_key,
 nullif(btrim(p."imageUrl", w), '') photo, nullif(btrim(p.title, w), '') title,
 nullif(btrim(p.company, w), '') company,
 nullif(btrim(s."speakerPhoto", w), '') flat_photo,
 nullif(btrim(s."speakerTitle", w), '') flat_title,
 nullif(btrim(s."speakerCompany", w), '') flat_company,
 nullif(btrim(c."jobTitle", w), '') cfp_title, nullif(btrim(c.organization, w), '') cfp_company
 FROM "Session" s JOIN "Event" e ON e.id = s."eventId" CROSS JOIN rules
 LEFT JOIN "SessionSpeaker" p ON p."sessionId" = s.id AND p.name COLLATE "C" ~ '[A-Za-z0-9]'
 LEFT JOIN "CfpSubmission" c ON c."sessionId" = s.id AND c."eventId" = s."eventId"
 WHERE s."eventId" = ${eventId} AND s."isPublished" = true
 AND e.status IN ('PUBLISHED', 'COMPLETED') AND (e.visibility IS NULL OR e.visibility = 'PUBLIC')
 AND (e."scheduleStatus" IS NULL OR e."scheduleStatus" = 'PUBLISHED')
 AND s."sessionType" NOT IN ('BREAK', 'LUNCH', 'NETWORKING')
 AND s."startTime" >= e."startDate" AND s."endTime" <= e."endDate" AND s."endTime" > s."startTime"
 AND coalesce(p.name, s."speakerName") COLLATE "C" ~ '[A-Za-z0-9]'
), owned AS (
 SELECT *, person_key = flat_key OR flat_key = '' OR (flat_key ~ '[&,]' AND NOT bool_or(person_key = flat_key) OVER (PARTITION BY id)) inherits FROM source
), resolved AS (
 SELECT *, row_number() OVER (PARTITION BY id, person_key ORDER BY "displayOrder", pid COLLATE "C") appearance,
 coalesce(photo, CASE WHEN inherits THEN flat_photo END) resolved_photo,
 coalesce(title, CASE WHEN inherits THEN flat_title END,
   CASE WHEN person_key = cfp_key THEN cfp_title END) resolved_title,
 coalesce(company, CASE WHEN inherits THEN flat_company END,
   CASE WHEN person_key = cfp_key THEN cfp_company END) resolved_company FROM owned
), people AS (
 SELECT DISTINCT ON (person_key) name,
 (array_agg(resolved_photo) FILTER (WHERE resolved_photo IS NOT NULL) OVER names)[1] photo,
 (array_agg(resolved_title) FILTER (WHERE resolved_title IS NOT NULL) OVER names)[1] title,
 (array_agg(resolved_company) FILTER (WHERE resolved_company IS NOT NULL) OVER names)[1] company,
 CASE WHEN min(account) OVER names = max(account) OVER names THEN min(account) OVER names END COLLATE "C" account,
 "startTime", id, "displayOrder", pid
 FROM resolved WHERE appearance = 1
 WINDOW names AS (PARTITION BY person_key ORDER BY "startTime", id COLLATE "C", "displayOrder", pid COLLATE "C"
 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
 ORDER BY person_key, "startTime", id COLLATE "C", "displayOrder", pid COLLATE "C"
), chosen AS (
 SELECT * FROM people ORDER BY "startTime", id COLLATE "C", "displayOrder", pid COLLATE "C" LIMIT ${8}
)
SELECT name, photo, title, company,
 jsonb_build_object('avatarUrl', u."avatarUrl", 'jobTitle', u."jobTitle", 'workplace', u.workplace) profile
FROM chosen LEFT JOIN "UserProfile" u ON u."clerkUserId" = chosen.account
ORDER BY "startTime", chosen.id COLLATE "C", "displayOrder", pid COLLATE "C"
`);
  return rows.map(({ name, photo, title, company, profile }) => {
    const display = resolvePublicSpeakerDisplay(speakerSnapshot({ photo, jobTitle: title, company }), profile);
    return { name, photo: display.photo, title: display.jobTitle, company: display.company };
  });
}
