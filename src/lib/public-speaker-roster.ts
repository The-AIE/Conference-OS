/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { PUBLIC_PREVIEW_BUDGETS } from '@/lib/public-preview-budgets';
import { peopleOnSession, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';
import { strictSpeakerNameKey } from '@/lib/speaker-display';
import { isSchedulePublished, type ScheduleVisibilityState } from '@/lib/schedule-visibility';
export type PublicSpeakerInput = { eventId: string; startDate: Date; endDate: Date; scheduleStatus: ScheduleVisibilityState };
export type FeaturedSpeakerRow = { name: string; photo: string | null; title: string | null; company: string | null };
/** Narrow candidate rows, plus one sentinel; the public result remains eight people. */
export const PUBLIC_SPEAKER_SOURCE_LIMIT = 1024;
type SourceRow = Omit<FeaturedSpeakerRow, 'name'> & { name: string | null; sessionId: string; speakerName: string | null;
  speakerPhoto: string | null; speakerTitle: string | null; speakerCompany: string | null;
  jobTitle: string | null; organization: string | null };
export async function loadPublicSpeakerPreview(input: PublicSpeakerInput): Promise<FeaturedSpeakerRow[]> {
  if (!isSchedulePublished(input.scheduleStatus)) return [];
  const sourceLimit = Math.min(PUBLIC_SPEAKER_SOURCE_LIMIT, PUBLIC_PREVIEW_BUDGETS.featuredSpeakers.fetched - 1);
  const rows = await prisma.$queryRaw<SourceRow[]>(Prisma.sql`
    SELECT s.id AS "sessionId", s."speakerName", s."speakerPhoto", s."speakerTitle", s."speakerCompany",
      p.name, p."imageUrl" AS photo, p.title, p.company, c."jobTitle", c.organization
    FROM "Session" s LEFT JOIN "SessionSpeaker" p ON p."sessionId" = s.id
    LEFT JOIN "CfpSubmission" c ON c."sessionId" = s.id AND c."eventId" = s."eventId"
    WHERE s."eventId" = ${input.eventId} AND s."isPublished" = true
      AND s."sessionType"::text NOT IN (${Prisma.join([...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES])})
      AND s."startTime" >= ${input.startDate} AND s."endTime" <= ${input.endDate} AND s."endTime" > s."startTime"
    ORDER BY s."sessionType", s."speakerName", s."startTime", s.id, p."displayOrder", p.id
    LIMIT ${sourceLimit + 1}
  `);
  // Never infer flat-field ownership from a partially fetched panel. The sentinel identifies
  // its session, which is omitted if the source bound splits that session's speaker rows.
  const incomplete = rows.length > sourceLimit ? rows[sourceLimit].sessionId : null;
  const sessions = new Map<string, SourceRow[]>();
  for (const row of rows.slice(0, sourceLimit)) {
    if (row.sessionId === incomplete) continue;
    const group = sessions.get(row.sessionId) ?? []; group.push(row); sessions.set(row.sessionId, group);
  }
  const people = new Map<string, FeaturedSpeakerRow>();
  for (const group of sessions.values()) {
    const first = group[0];
    for (const person of peopleOnSession({ ...first, cfpSubmission: first,
      speakers: group.flatMap(row => row.name === null ? [] : [{ name: row.name, imageUrl: row.photo, title: row.title, company: row.company }]) })) {
      const key = strictSpeakerNameKey(person.name);
      if (key && !people.has(key)) people.set(key, { name: person.name, photo: person.photo, title: person.jobTitle, company: person.company });
    }
  }
  return [...people.values()].slice(0, PUBLIC_PREVIEW_BUDGETS.featuredSpeakers.shown);
}
