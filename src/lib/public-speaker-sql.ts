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
export function publicSpeakerEligibilitySql(eventId: string) {
  return Prisma.sql`s."eventId" = /* speaker:event */ ${eventId} AND s."isPublished" = true
 AND e.status IN ('PUBLISHED', 'COMPLETED') AND (e.visibility IS NULL OR e.visibility = 'PUBLIC')
 AND (e."scheduleStatus" IS NULL OR e."scheduleStatus" = 'PUBLISHED')
 AND s."sessionType"::text <> ALL(excluded)
 AND s."startTime" >= e."startDate" AND s."endTime" <= e."endDate" AND s."endTime" > s."startTime"`;
}
