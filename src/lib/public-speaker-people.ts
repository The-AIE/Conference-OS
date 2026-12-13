/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { strictSpeakerNameKey } from "@/lib/speaker-display";
import { isSessionWithinEventWindow } from "@/lib/schedule-editor";

export const PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES = [
  "BREAK",
  "LUNCH",
  "NETWORKING",
] as const;

/**
 * Use named speaker rows in display order, deduplicated by strict name key, and fall back to the
 * flat speaker when no named rows exist. A row may inherit flat snapshot fields when its key owns
 * those fields or no named row owns them.
 */

export type PublicSessionSpeakerRow = {
  name: string;
  title?: string | null;
  company?: string | null;
  imageUrl?: string | null;
  linkedinUrl?: string | null;
  bio?: string | null;
  displayOrder?: number | null;
  clerkUserId?: string | null;
};

export type PublicSpeakerSessionSource = {
  speakerName?: string | null;
  speakerTitle?: string | null;
  speakerCompany?: string | null;
  speakerBio?: string | null;
  speakerPhoto?: string | null;
  speakerXHandle?: string | null;
  speakerLinkedin?: string | null;
  speakerClerkUserId?: string | null;
  speakers?: readonly PublicSessionSpeakerRow[] | null;
  cfpSubmission?: {
    organization?: string | null;
    jobTitle?: string | null;
  } | null;
};

export type PublicSpeakerRosterSession = PublicSpeakerSessionSource & {
  startTime: Date;
  endTime: Date;
};

/** Shared post-query policy for sessions that can produce a public speaker-roster card. */
export function isPublicSpeakerRosterSession(
  session: PublicSpeakerRosterSession,
  eventStart: Date,
  eventEnd: Date,
): boolean {
  return (
    isSessionWithinEventWindow(
      session.startTime,
      session.endTime,
      eventStart,
      eventEnd,
    ) &&
    directorySpeakerIdentities(session).length > 0
  );
}

export type PublicSpeakerPerson = {
  name: string;
  photo: string | null;
  company: string | null;
  jobTitle: string | null;
  bio: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  /** Row clerkUserId, or the session's speakerClerkUserId when there are no rows. */
  clerkUserId: string | null;
};

export type DirectorySpeakerIdentity = {
  name: string;
  photo: string | null;
  jobTitle: string | null;
  organization: string | null;
  clerkUserId: string | null;
};

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function sessionHasSpeakerRows(
  session: { speakers?: readonly { name?: string | null }[] | null },
): boolean {
  return (session.speakers ?? []).some((row) => text(row.name));
}

/**
 * Which rows may fall back to the session's flat speaker* fields. Null means
 * every row may: the flat name is a combined label ("A & B") or empty, so its
 * fields are session-level. Otherwise only the row with that strict key may.
 */
function flatFieldsOwnerKey(session: PublicSpeakerSessionSource): string | null {
  const key = strictSpeakerNameKey(session.speakerName);
  if (!key) return null;
  const owned = (session.speakers ?? []).some(
    (row) => strictSpeakerNameKey(row.name) === key,
  );
  return owned ? key : null;
}

function mayUseFlatFields(ownerKey: string | null, rowKey: string): boolean {
  return ownerKey === null || ownerKey === rowKey;
}

/** Named rows, earliest displayOrder first. Equal orders keep input order. */
export function orderedSpeakerRows(
  rows: readonly PublicSessionSpeakerRow[] | null | undefined,
): PublicSessionSpeakerRow[] {
  return [...(rows ?? [])]
    .filter((row) => text(row.name))
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}

/**
 * People on one session. The first entry is who a Session.id resolves to
 * when the session has rows: the first named row by displayOrder.
 */
export function peopleOnSession(
  session: PublicSpeakerSessionSource,
): PublicSpeakerPerson[] {
  const rows = orderedSpeakerRows(session.speakers);
  if (rows.length === 0) {
    const name = text(session.speakerName);
    if (!name) return [];
    return [
      {
        name,
        photo: text(session.speakerPhoto),
        company: text(session.speakerCompany) ?? text(session.cfpSubmission?.organization),
        jobTitle: text(session.speakerTitle) ?? text(session.cfpSubmission?.jobTitle),
        bio: text(session.speakerBio),
        linkedinUrl: text(session.speakerLinkedin),
        xHandle: text(session.speakerXHandle),
        clerkUserId: session.speakerClerkUserId ?? null,
      },
    ];
  }

  const ownerKey = flatFieldsOwnerKey(session);
  const seen = new Set<string>();
  const people: PublicSpeakerPerson[] = [];
  for (const row of rows) {
    const name = text(row.name)!;
    const key = strictSpeakerNameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const flat = (value: string | null | undefined) =>
      mayUseFlatFields(ownerKey, key) ? text(value) : null;
    people.push({
      name,
      photo: text(row.imageUrl) ?? flat(session.speakerPhoto),
      company: text(row.company) ?? flat(session.speakerCompany),
      jobTitle: text(row.title) ?? flat(session.speakerTitle),
      bio: text(row.bio) ?? flat(session.speakerBio),
      linkedinUrl: text(row.linkedinUrl) ?? flat(session.speakerLinkedin),
      // SessionSpeaker has no x handle; the flat field is the only source.
      xHandle: flat(session.speakerXHandle),
      clerkUserId: row.clerkUserId ?? null,
    });
  }
  return people;
}

/**
 * Directory card identities. Flat sessions keep CFP title/org and the session
 * photo. Row sessions prefer the row, then flat speaker* fields, then CFP.
 */
export function directorySpeakerIdentities(
  session: PublicSpeakerSessionSource,
): DirectorySpeakerIdentity[] {
  if (!sessionHasSpeakerRows(session)) {
    const name = text(session.speakerName);
    if (!name) return [];
    return [
      {
        name,
        photo: session.speakerPhoto ?? null,
        jobTitle: session.cfpSubmission?.jobTitle ?? null,
        organization: session.cfpSubmission?.organization ?? null,
        clerkUserId: session.speakerClerkUserId ?? null,
      },
    ];
  }

  // The CFP submission belongs to the primary speaker, like the flat fields.
  const ownerKey = flatFieldsOwnerKey(session);
  return peopleOnSession(session).map((person) => {
    const inherits = mayUseFlatFields(ownerKey, strictSpeakerNameKey(person.name));
    return {
      name: person.name,
      photo: person.photo ?? (inherits ? session.speakerPhoto ?? null : null),
      jobTitle:
        person.jobTitle ?? (inherits ? session.cfpSubmission?.jobTitle ?? null : null),
      organization:
        person.company ??
        (inherits ? session.cfpSubmission?.organization ?? null : null),
      clerkUserId: person.clerkUserId,
    };
  });
}
