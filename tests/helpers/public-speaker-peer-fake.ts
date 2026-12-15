/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { peopleOnSession, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, type PublicSpeakerSessionSource } from '@/lib/public-speaker-people';
import { publicSpeakerNameKey } from '@/lib/speaker-display';
import { speakerPeerQuery, SPEAKER_PEER_PARAMETERS } from '@/lib/public-speaker-sql';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';

type Row = Record<string, unknown>;
/** A supplied table is authoritative, including an empty table; otherwise use embedded relations. */
export function hydratePeerSession(row: Row, speakers?: Row[]): Row {
  return { ...row, speakers: speakers === undefined ? row.speakers : speakers
    .filter((speaker) => speaker.sessionId === row.id)
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0) ||
      Buffer.compare(Buffer.from(String(a.id)), Buffer.from(String(b.id)))) };
}
/** Domain oracle for fixture delegates, not an SQL interpreter. Real SQL is covered in PostgreSQL. */
export function publicSpeakerPeerFake(query: { sql: string; values: unknown[] }, sessions: Row[], events: Row[], speakers?: Row[]): Row[] {
  const fail = () => { throw new Error('Unexpected fixture peer SQL contract'); };
  const eventId = query.values[SPEAKER_PEER_PARAMETERS.eventId];
  const nameKey = query.values[SPEAKER_PEER_PARAMETERS.nameKey];
  if (typeof eventId !== 'string' || typeof nameKey !== 'string') return fail();
  const expected = speakerPeerQuery(eventId, nameKey);
  // Preserve quoted literals and identifiers; only SQL token whitespace is immaterial.
  const tokens = (sql: string) => sql.match(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[a-zA-Z_][a-zA-Z_0-9]*|\d+|[^\s]/g)?.join(' ');
  if (tokens(query.sql) !== tokens(expected.sql) ||
    JSON.stringify(query.values) !== JSON.stringify(expected.values)) return fail();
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
    const source = hydratePeerSession(row, speakers) as PublicSpeakerSessionSource;
    return peopleOnSession(source).some((person) => publicSpeakerNameKey(person.name) === nameKey);
  }).sort((a, b) => (a.startTime as Date).getTime() - (b.startTime as Date).getTime() ||
    Buffer.compare(Buffer.from(String(a.id)), Buffer.from(String(b.id))))
    .map((row) => ({ ...hydratePeerSession(row, speakers), event: events.find((event) => event.id === row.eventId) }));
}
