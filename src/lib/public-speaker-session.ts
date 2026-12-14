/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';

import { cache } from 'react';
import type { NextRequest } from 'next/server';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { slugify } from '@/lib/slug';
import {
  peopleOnSession,
  PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES,
  sessionHasSpeakerRows,
  type PublicSpeakerPerson,
  type PublicSpeakerSessionSource,
} from '@/lib/public-speaker-people';
import {
  linkedSpeakerProfile,
  firstPublicSpeakerSnapshot,
  resolvePublicSpeakerDisplay as resolveSpeakerDisplay,
  soleLinkedAccount,
  speakerSnapshot,
  publicSpeakerNameKey,
  type SpeakerDisplay,
} from '@/lib/speaker-display';
import { speakerSqlRules, speakerNameKeySql, usableSpeakerNameSql, publicSpeakerEligibilitySql } from '@/lib/public-speaker-sql';
import { loadLinkedSpeakerProfiles } from '@/lib/speaker-linked-profiles';

const publicSpeakerSessionSelect = {
  id: true,
  eventId: true,
  title: true,
  description: true,
  sessionType: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerBio: true,
  speakerPhoto: true,
  speakerXHandle: true,
  speakerLinkedin: true,
  speakerClerkUserId: true,
  startTime: true,
  endTime: true,
  room: { select: { name: true } },
  event: {
    select: {
      name: true,
      status: true,
      visibility: true,
      slug: true,
      hashtag: true,
      xHandle: true,
      timezone: true,
      scheduleStatus: true,
      startDate: true,
      endDate: true,
    },
  },
  cfpSubmission: { select: { eventId: true, firstName: true, lastName: true, jobTitle: true, organization: true } },
  speakers: {
    orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
    select: {
      name: true,
      title: true,
      company: true,
      imageUrl: true,
      linkedinUrl: true,
      bio: true,
      displayOrder: true,
      clerkUserId: true,
    },
  },
} satisfies Prisma.SessionSelect;

async function findSpeakerSessionUncached(eventSlug: string, sessionId: string, authorizedEventId?: string) {
  const session = await prisma.session.findFirst({
    where: {
      id: sessionId,
      ...(authorizedEventId ? { eventId: authorizedEventId } : {}),
      isPublished: true,
      OR: [{ speakerName: { not: null } }, { speakers: { some: {} } }],
      sessionType: { notIn: [...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES] },
      event: { slug: eventSlug },
    },
    select: publicSpeakerSessionSelect,
  });

  return session &&
    (authorizedEventId
      ? session.eventId === authorizedEventId && session.event.slug === eventSlug && publishedSpeakerEvent(session.event)
      : publicSpeakerEvent(session.event)) &&
    sessionInEventWindow(session, session.event) && peopleOnSession(session).length ? session : null;
}

export async function findPublicSpeakerSessionUncached(eventSlug: string, sessionId: string) {
  return findSpeakerSessionUncached(eventSlug, sessionId);
}

export const findPublicSpeakerSession = cache(findPublicSpeakerSessionUncached);

/** Verify the credential on the server; only that event's exact eligible session may be read. */
export async function findAccessibleSpeakerSessionUncached(
  eventSlug: string,
  sessionId: string,
  cookieToken: string | undefined,
  request?: NextRequest,
) {
  const access = await resolvePublicEventAccess(eventSlug, cookieToken, { request });
  if (!access.ok) return null;
  if (access.event.visibility !== 'PRIVATE') return findPublicSpeakerSessionUncached(eventSlug, sessionId);
  return findSpeakerSessionUncached(eventSlug, sessionId, access.event.id);
}

type SpeakerSnapshotRow = PublicSpeakerSessionSource & {
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerBio: string | null;
  speakerPhoto: string | null;
  speakerXHandle: string | null;
  speakerLinkedin: string | null;
  speakerClerkUserId: string | null;
};

/**
 * Resolve a speaker header from its snapshot, then apply UserProfile fields only for an unambiguous
 * linked account. A session lookup trusts only that session's link; a name lookup requires every
 * linked appearance to use the same account.
 */
async function resolvePublicSpeakerDisplay(
  sessions: readonly SpeakerSnapshotRow[],
  ownSession?: SpeakerSnapshotRow
): Promise<SpeakerDisplay> {
  const linkedId = ownSession
    ? ownSession.speakerClerkUserId
    : soleLinkedAccount(sessions.map((session) => session.speakerClerkUserId));
  const primary = ownSession ?? sessions[0]!;
  const snapshot = firstPublicSpeakerSnapshot((ownSession ? [primary] : sessions).map((session) => {
    const person = peopleOnSession(session)[0];
    return speakerSnapshot({
      photo: person?.photo ?? null, company: person?.company ?? null,
      jobTitle: person?.jobTitle ?? null, bio: person?.bio ?? null,
      linkedinUrl: person?.linkedinUrl ?? null, xHandle: person?.xHandle ?? null,
    });
  }));
  if (!linkedId) return snapshot;
  const profiles = await loadLinkedSpeakerProfiles([linkedId]);
  return resolveSpeakerDisplay(snapshot, linkedSpeakerProfile(profiles, linkedId));
}

function publishedSpeakerEvent(event: { status?: string; scheduleStatus?: string | null }): boolean {
  return (event.status == null || ['PUBLISHED', 'COMPLETED'].includes(event.status)) &&
    isSchedulePublished(event.scheduleStatus as 'PUBLISHED' | 'DRAFT' | null);
}

function publicSpeakerEvent(event: { status?: string; visibility?: string | null; scheduleStatus?: string | null }): boolean {
  return publishedSpeakerEvent(event) && (event.visibility == null || event.visibility === 'PUBLIC');
}

type WindowedEvent = {
  startDate?: Date | string | null;
  endDate?: Date | string | null;
};

/**
 * Event.startDate and Event.endDate are required in the schema. A caller that
 * did not select them (or a unit fixture that omits them) skips the window so
 * a partial event cannot hide every session.
 */
function sessionInEventWindow(
  session: { startTime: Date; endTime: Date },
  event: WindowedEvent,
): boolean {
  if (event.startDate == null || event.endDate == null) return true;
  return isSessionWithinEventWindow(
    session.startTime,
    session.endTime,
    event.startDate,
    event.endDate,
  );
}

function personOnSession(
  session: PublicSpeakerSessionSource,
  strictKey: string,
): PublicSpeakerPerson | undefined {
  return peopleOnSession(session).find(
    (person) => publicSpeakerNameKey(person.name) === strictKey,
  );
}

/**
 * Resolve linked-account precedence for one person. A session lookup uses only that session's
 * person link; a name lookup requires one account across all appearances.
 */
async function resolvePersonDisplay(
  sessions: readonly (PublicSpeakerSessionSource & { id: string })[],
  strictKey: string,
  ownSessionId?: string,
): Promise<SpeakerDisplay> {
  const appearances = sessions.flatMap((session) => {
    const person = personOnSession(session, strictKey);
    return person ? [{ ...person, sessionId: session.id }] : [];
  });
  const own = ownSessionId
    ? appearances.find((person) => person.sessionId === ownSessionId)
    : undefined;
  const linkedId = ownSessionId
    ? (own?.clerkUserId ?? null)
    : soleLinkedAccount(appearances.map((person) => person.clerkUserId));
  // For a session lookup, use the requested session as the snapshot source when it remains among the
  // visible peers; otherwise fall back to the earliest visible appearance. Only the requested
  // session’s own link may enable a profile fallback, so a missing or excluded appearance never
  // borrows another appearance’s account.
  const primary = own ?? appearances[0];
  const snapshot = firstPublicSpeakerSnapshot((ownSessionId ? (primary ? [primary] : []) : appearances).map((person) => speakerSnapshot({
    photo: person.photo, company: person.company, jobTitle: person.jobTitle,
    bio: person.bio, linkedinUrl: person.linkedinUrl, xHandle: person.xHandle,
  })));
  if (!linkedId || !primary) return snapshot;
  const profiles = await loadLinkedSpeakerProfiles([linkedId]);
  return resolveSpeakerDisplay(snapshot, linkedSpeakerProfile(profiles, linkedId));
}

/** Match PostgreSQL COLLATE "C" even for non-ASCII IDs, independent of database default collation. */
function compareSpeakerSessions(a: { startTime: Date; id: string }, b: { startTime: Date; id: string }) {
  return a.startTime.getTime() - b.startTime.getTime() || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));
}

/** Match a flat entry's identity against named rows or the flat fallback; hydrate at most 100 peers per read. */
async function findFlatSpeakerPeers(eventId: string, name: string | null) {
  const batchSize = 100;
  const nameKey = publicSpeakerNameKey(name);
  const sessions: Array<Prisma.SessionGetPayload<{ select: typeof publicSpeakerSessionSelect }>> = [];
  let cursor: string | undefined;
  for (;;) {
    const ids = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
WITH rules AS (${speakerSqlRules()})
SELECT s.id FROM "Session" s JOIN "Event" e ON e.id = s."eventId" CROSS JOIN rules
WHERE ${publicSpeakerEligibilitySql(eventId)}
 AND EXISTS (SELECT 1 FROM (SELECT 1) seed
   LEFT JOIN "SessionSpeaker" p ON p."sessionId" = s.id AND ${usableSpeakerNameSql(Prisma.sql`p.name`)}
   WHERE ${usableSpeakerNameSql(Prisma.sql`coalesce(p.name, s."speakerName")`)}
   AND ${speakerNameKeySql(Prisma.sql`coalesce(p.name, s."speakerName")`)} = ${nameKey})
 ${cursor === undefined ? Prisma.empty : Prisma.sql`AND s.id COLLATE "C" > ${cursor}`}
ORDER BY s.id COLLATE "C" LIMIT ${batchSize}`);
    if (!ids.length) break;
    const peers = await prisma.session.findMany({
      where: { eventId, id: { in: ids.map(({ id }) => id) }, isPublished: true,
        sessionType: { notIn: [...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES] } },
      select: publicSpeakerSessionSelect,
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
      take: batchSize,
    });
    // Recheck after hydration: publication or speaker rows may have changed since the ID read.
    sessions.push(...peers.filter((session) => publicSpeakerEvent(session.event) &&
      sessionInEventWindow(session, session.event) && personOnSession(session, nameKey)));
    if (ids.length < batchSize) break;
    cursor = ids[ids.length - 1]!.id;
  }
  return sessions.sort(compareSpeakerSessions);
}

/**
 * Resolve a public speaker profile by Session.id or by slugify(name).
 *
 * Session.id on a multi-row session is the first named SessionSpeaker by
 * displayOrder (ascending; ties keep query order). The joined flat
 * speakerName ("A & B") does not resolve when the session has rows: the URL
 * key is slugify of each row's name. A session with zero rows still resolves
 * by slugify(speakerName).
 *
 * Sessions are startTime ascending. Unpublished sessions, draft schedules,
 * and sessions outside the event window are omitted.
 */
async function findPublicEventSpeakerUncached(
  eventSlug: string,
  speakerKey: string
) {
  const bySession = await findPublicSpeakerSessionUncached(eventSlug, speakerKey);
  if (bySession) {
    if (!sessionHasSpeakerRows(bySession)) {
      const published = await findFlatSpeakerPeers(bySession.eventId, bySession.speakerName);
      const name = personOnSession(published[0] ?? bySession, publicSpeakerNameKey(bySession.speakerName))!.name;
      return published.length > 0
        ? {
            speakerName: name,
            speakerSlug: slugify(name),
            sessions: published,
            event: bySession.event,
            display: await resolvePublicSpeakerDisplay(published, bySession),
          }
        : null;
    }

    const anchor = peopleOnSession(bySession)[0];
    if (!anchor) return null;
    const strictKey = publicSpeakerNameKey(anchor.name);
    const peers = await prisma.session.findMany({
      where: {
        event: { slug: eventSlug },
        isPublished: true,
        sessionType: { notIn: [...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES] },
        OR: [{ speakerName: { not: null } }, { speakers: { some: {} } }],
      },
      select: publicSpeakerSessionSelect,
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    });
    const published = peers.filter(
      (session) =>
        publicSpeakerEvent(session.event) &&
        sessionInEventWindow(session, bySession.event) &&
        personOnSession(session, strictKey),
    ).sort(compareSpeakerSessions);
    if (published.length === 0) return null;
    return {
      speakerName: personOnSession(published[0]!, strictKey)!.name,
      speakerSlug: slugify(personOnSession(published[0]!, strictKey)!.name),
      sessions: published,
      event: bySession.event,
      display: await resolvePersonDisplay(published, strictKey, bySession.id),
    };
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      status: true,
      visibility: true,
      slug: true,
      hashtag: true,
      xHandle: true,
      timezone: true,
      scheduleStatus: true,
      startDate: true,
      endDate: true,
    },
  });
  if (!event || !publicSpeakerEvent(event)) return null;

  const candidates = await prisma.session.findMany({
    where: {
      event: { slug: eventSlug },
      isPublished: true,
      sessionType: { notIn: [...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES] },
      OR: [{ speakerName: { not: null } }, { speakers: { some: {} } }],
    },
    select: publicSpeakerSessionSelect,
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
  });

  const visible = candidates.filter(
    (session) =>
      publicSpeakerEvent(session.event) &&
      sessionInEventWindow(session, event),
  ).sort(compareSpeakerSessions);
  const slugHit = visible.find((session) =>
    peopleOnSession(session).some((person) => slugify(person.name) === speakerKey),
  );
  if (!slugHit) return null;
  const anchor = peopleOnSession(slugHit).find(
    (person) => slugify(person.name) === speakerKey,
  );
  if (!anchor) return null;
  const strictKey = publicSpeakerNameKey(anchor.name);
  const matched = visible.filter((session) => personOnSession(session, strictKey));
  if (matched.length === 0) return null;

  if (matched.every((session) => !sessionHasSpeakerRows(session))) {
    return {
      speakerName: personOnSession(matched[0]!, strictKey)!.name,
      speakerSlug: speakerKey,
      sessions: matched,
      event,
      display: await resolvePublicSpeakerDisplay(matched),
    };
  }

  const displayPerson = personOnSession(matched[0]!, strictKey) ?? anchor;
  return {
    speakerName: displayPerson.name,
    speakerSlug: speakerKey,
    sessions: matched,
    event,
    display: await resolvePersonDisplay(matched, strictKey),
  };
}

export const findPublicEventSpeaker = cache(findPublicEventSpeakerUncached);
