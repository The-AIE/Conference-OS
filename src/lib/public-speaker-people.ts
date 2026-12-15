/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { publicSpeakerNameKey } from "@/lib/speaker-display";

/**
 * Use named speaker rows in display order, deduplicated by strict name key, and fall back to the
 * flat speaker when no named rows exist. A row may inherit flat snapshot fields when its key owns
 * those fields or they are session-level fields under an empty or unowned combined label.
 */

export type PublicSessionSpeakerRow = {
  id?: string;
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
  eventId?: string;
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
    eventId?: string;
    firstName?: string;
    lastName?: string;
    organization?: string | null;
    jobTitle?: string | null;
  } | null;
};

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

export const PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES = ["BREAK", "LUNCH", "NETWORKING"] as const;

/** Public profile slugs need an ASCII letter or digit; punctuation-only identities are unusable. */
export function usableSpeakerName(value: string | null | undefined): boolean {
  return /[A-Za-z0-9]/.test(value ?? "");
}

function ownedCfp(session: PublicSpeakerSessionSource, name: string) {
  const cfp = session.cfpSubmission;
  if (!cfp || (session.eventId && cfp.eventId !== session.eventId)) return null;
  const owner = cfp.firstName == null ? session.speakerName : `${cfp.firstName} ${cfp.lastName ?? ""}`;
  return publicSpeakerNameKey(owner) === publicSpeakerNameKey(name) ? cfp : null;
}

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function sessionHasSpeakerRows(
  session: { speakers?: readonly { name?: string | null }[] | null },
): boolean {
  return (session.speakers ?? []).some((row) => usableSpeakerName(row.name));
}

/**
 * Which rows may fall back to the session's flat speaker* fields. Null means
 * every row may: the flat name is a combined label ("A & B") or empty, so its
 * fields are session-level. Otherwise only the row with that strict key may.
 */
function flatFieldsOwnerKey(session: PublicSpeakerSessionSource): string | null {
  const key = publicSpeakerNameKey(session.speakerName);
  if (!key) return null;
  const owned = (session.speakers ?? []).some(
    (row) => publicSpeakerNameKey(row.name) === key,
  );
  return owned || !/[&,]/.test(session.speakerName ?? "") ? key : null;
}

function mayUseFlatFields(ownerKey: string | null, rowKey: string): boolean {
  return ownerKey === null || ownerKey === rowKey;
}

const encoder = new TextEncoder();
/** Missing IDs sort as empty bytes, before any present ID; ties retain input order. */
export const speakerIdBytes = (id?: string) => encoder.encode(id ?? "");
export function compareSpeakerIdBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}
const orderedLineups = new WeakMap<readonly PublicSessionSpeakerRow[], {
  source: { row: PublicSessionSpeakerRow; id?: string; name: string; displayOrder?: number | null }[];
  ordered: PublicSessionSpeakerRow[];
}>();
/** Cache the derived eligible order without changing the complete selected lineup. */
export function orderedSpeakerRows<T extends PublicSessionSpeakerRow>(rows: readonly T[] | null | undefined): T[] {
  if (!rows) return [];
  const cached = orderedLineups.get(rows);
  if (cached && cached.source.length === rows.length && cached.source.every((s, i) =>
    s.row === rows[i] && s.id === rows[i]!.id && s.name === rows[i]!.name && s.displayOrder === rows[i]!.displayOrder)) {
    return [...cached.ordered] as T[];
  }
  const ordered = rows.filter((row) => usableSpeakerName(row.name))
    .map((row) => ({ row, key: speakerIdBytes(row.id) }))
    .sort((a, b) => (a.row.displayOrder ?? 0) - (b.row.displayOrder ?? 0) || compareSpeakerIdBytes(a.key, b.key))
    .map(({ row }) => row);
  orderedLineups.set(rows, { source: rows.map((row) => ({ row, id: row.id, name: row.name, displayOrder: row.displayOrder })), ordered });
  return [...ordered];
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
    if (!name || !usableSpeakerName(name)) return [];
    return [
      {
        name,
        photo: text(session.speakerPhoto),
        company: text(session.speakerCompany) ?? text(ownedCfp(session, name)?.organization),
        jobTitle: text(session.speakerTitle) ?? text(ownedCfp(session, name)?.jobTitle),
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
    const key = publicSpeakerNameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const flat = (value: string | null | undefined) =>
      mayUseFlatFields(ownerKey, key) ? text(value) : null;
    people.push({
      name,
      photo: text(row.imageUrl) ?? flat(session.speakerPhoto),
      company: text(row.company) ?? flat(session.speakerCompany) ?? text(ownedCfp(session, name)?.organization),
      jobTitle: text(row.title) ?? flat(session.speakerTitle) ?? text(ownedCfp(session, name)?.jobTitle),
      bio: text(row.bio) ?? flat(session.speakerBio),
      linkedinUrl: text(row.linkedinUrl) ?? flat(session.speakerLinkedin),
      // SessionSpeaker has no x handle; the flat field is the only source.
      xHandle: flat(session.speakerXHandle),
      clerkUserId: row.clerkUserId ?? null,
    });
  }
  return people;
}

/** The roster and profiles use the same trimmed, owned snapshot and CFP fallback. */
export function directorySpeakerIdentities(session: PublicSpeakerSessionSource): DirectorySpeakerIdentity[] {
  return peopleOnSession(session).map((person) => ({
    name: person.name, photo: person.photo, jobTitle: person.jobTitle,
    organization: person.company, clerkUserId: person.clerkUserId,
  }));
}
