/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { peopleOnSession, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, type PublicSpeakerSessionSource } from '@/lib/public-speaker-people';
import { publicSpeakerNameKey } from '@/lib/speaker-display';
import { speakerSqlRules } from '@/lib/public-speaker-sql';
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
export function publicSpeakerPeerFake(query: { sql: string; values: unknown[] }, sessions: Row[], events: Row[], speakers?: Row[]) {
  const rules = speakerSqlRules();
  const fail = () => { throw new Error('Unexpected fixture peer SQL contract'); };
  if (!query.sql.startsWith(`\nWITH rules AS (${rules.sql})\n`) ||
    !query.sql.includes('SELECT s.id FROM "Session" s') ||
    query.values.length !== rules.values.length + 2 ||
    JSON.stringify(query.values.slice(0, rules.values.length)) !== JSON.stringify(rules.values)) fail();
  const parameter = (marker: string) => {
    const parts = query.sql.split(`/* speaker:${marker} */ ?`);
    if (parts.length !== 2) return fail();
    const value = query.values[parts[0].split('?').length - 1];
    if (typeof value !== 'string') return fail();
    return value;
  };
  const eventId = parameter('event');
  const nameKey = parameter('identity');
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
    .map(({ id }) => ({ id }));
}
