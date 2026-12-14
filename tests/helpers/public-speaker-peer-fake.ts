/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { peopleOnSession, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, type PublicSpeakerSessionSource } from '@/lib/public-speaker-people';
import { publicSpeakerNameKey } from '@/lib/speaker-display';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';

type Row = Record<string, unknown>;
/** Domain oracle for fixture delegates, not an SQL interpreter. Real SQL is covered in PostgreSQL. */
export function publicSpeakerPeerFake(query: { sql: string; values: unknown[] }, sessions: Row[], events: Row[], speakers: Row[] = []) {
  if (!query.sql.includes('SELECT s.id FROM "Session" s') || ![7, 8].includes(query.values.length)) {
    throw new Error('Unexpected fixture peer query');
  }
  const eventId = query.values[4];
  const nameKey = query.values[5];
  const cursor = query.values.length === 8 ? String(query.values[6]) : undefined;
  const limit = Number(query.values.at(-1));
  return sessions.filter((row) => {
    const event = events.find((event) => event.id === row.eventId);
    if (!event || row.eventId !== eventId || row.isPublished !== true ||
      !['PUBLISHED', 'COMPLETED'].includes(String(event.status)) ||
      (event.visibility != null && event.visibility !== 'PUBLIC') ||
      (event.scheduleStatus != null && event.scheduleStatus !== 'PUBLISHED') ||
      PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES.some((type) => type === row.sessionType)) return false;
    if (event.startDate != null && event.endDate != null && !isSessionWithinEventWindow(
      row.startTime as Date, row.endTime as Date, event.startDate as Date, event.endDate as Date,
    )) return false;
    const named = speakers.filter((speaker) => speaker.sessionId === row.id);
    const source = { ...row, speakers: named.length ? named : row.speakers } as PublicSpeakerSessionSource;
    return peopleOnSession(source).some((person) => publicSpeakerNameKey(person.name) === nameKey) &&
      (cursor === undefined || Buffer.compare(Buffer.from(String(row.id)), Buffer.from(cursor)) > 0);
  }).sort((a, b) => Buffer.compare(Buffer.from(String(a.id)), Buffer.from(String(b.id))))
    .slice(0, limit).map(({ id }) => ({ id }));
}
