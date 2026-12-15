/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { Prisma } from '@prisma/client';
import { SPEAKER_WHITESPACE, SPEAKER_KEY_UPPER, SPEAKER_KEY_LOWER } from '@/lib/speaker-display';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';

/** Shared rules CTE: four parameters regardless of the number of name expressions or excluded types. */
export function speakerSqlRules() {
  return Prisma.sql`SELECT ${SPEAKER_WHITESPACE}::text w, ${SPEAKER_KEY_UPPER}::text upper,
 ${SPEAKER_KEY_LOWER}::text lower, ${[...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES]}::text[] excluded`;
}

/** SQL counterpart of publicSpeakerNameKey; callers CROSS JOIN the rules CTE. */
export function speakerNameKeySql(value: Prisma.Sql) {
  return Prisma.sql`translate(regexp_replace(btrim(coalesce(${value}, ''), w), '[' || w || ']+', ' ', 'g'), upper, lower) COLLATE "C"`;
}

/** SQL counterpart of usableSpeakerName, shared by row precedence and flat fallback. */
export function usableSpeakerNameSql(value: Prisma.Sql) {
  return Prisma.sql`${value} COLLATE "C" ~ '[A-Za-z0-9]'`;
}

/** Public appearance eligibility for Session s joined to Event e and the rules CTE. */
export function publicSpeakerEligibilitySql(eventId: string | Prisma.Sql) {
  return Prisma.sql`s."eventId" = ${eventId} AND s."isPublished" = true
 AND e.status IN ('PUBLISHED', 'COMPLETED') AND (e.visibility IS NULL OR e.visibility = 'PUBLIC')
 AND (e."scheduleStatus" IS NULL OR e."scheduleStatus" = 'PUBLISHED')
 AND s."sessionType"::text <> ALL(excluded)
 AND s."startTime" >= e."startDate" AND s."endTime" <= e."endDate" AND s."endTime" > s."startTime"`;
}

/** Positional wire contract: rules first, then the exact event and identity. */
export const SPEAKER_PEER_PARAMETERS = { eventId: 4, nameKey: 5 } as const;

/** One snapshot and one round trip, returning only matching public appearances in C-byte order. */
export function speakerPeerQuery(eventId: string, nameKey: string) {
  return Prisma.sql`WITH rules AS (${speakerSqlRules()}), input AS (SELECT ${eventId}::text event_id,${nameKey}::text name_key)
SELECT s.id,s."eventId",s.title,s.description,s."sessionType",s."speakerName",s."speakerTitle",s."speakerCompany",s."speakerBio",s."speakerPhoto",s."speakerXHandle",s."speakerLinkedin",s."speakerClerkUserId",s."startTime",s."endTime",p.speakers,
(SELECT to_jsonb(r) FROM (SELECT name FROM "Room" WHERE id=s."roomId") r) room,
(SELECT to_jsonb(c) FROM (SELECT "eventId","firstName","lastName","jobTitle",organization FROM "CfpSubmission" WHERE "sessionId"=s.id) c) "cfpSubmission"
FROM "Session" s JOIN "Event" e ON e.id=s."eventId" CROSS JOIN rules CROSS JOIN input
LEFT JOIN LATERAL (SELECT jsonb_agg(p ORDER BY p."displayOrder",p.id COLLATE "C") speakers,
bool_or(${speakerNameKeySql(Prisma.sql`p.name`)}=name_key) hit
FROM (SELECT id,name,title,company,"imageUrl","linkedinUrl",bio,"displayOrder","clerkUserId" FROM "SessionSpeaker" WHERE "sessionId"=s.id AND ${usableSpeakerNameSql(Prisma.sql`name`)}) p) p ON true
WHERE ${publicSpeakerEligibilitySql(Prisma.sql`event_id`)}
AND coalesce(p.hit,${usableSpeakerNameSql(Prisma.sql`s."speakerName"`)} AND ${speakerNameKeySql(Prisma.sql`s."speakerName"`)}=name_key)
ORDER BY s."startTime",s.id COLLATE "C"`;
}
