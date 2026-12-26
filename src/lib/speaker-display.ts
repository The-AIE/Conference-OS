/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

/**
 * Overlay each non-empty valid linked UserProfile field on the imported Session, SessionSpeaker, or
 * CFP snapshot and fall back field-by-field when absent, without database access. Never replace the
 * display name because UserProfile has no name and public grouping remains keyed by the snapshot
 * identity.
 */

export type SpeakerDisplay = {
  photo: string | null;
  company: string | null;
  jobTitle: string | null;
  bio: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  youtubeUrl: string | null;
  websiteUrl: string | null;
};

export const LINKED_SPEAKER_PROFILE_SELECT = {
  clerkUserId: true,
  avatarUrl: true,
  workplace: true,
  jobTitle: true,
  bio: true,
  linkedinUrl: true,
  xHandle: true,
  youtubeUrl: true,
  websiteUrl: true,
} as const;

export type LinkedSpeakerProfile = {
  avatarUrl: string | null;
  workplace: string | null;
  jobTitle: string | null;
  bio: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  youtubeUrl: string | null;
  websiteUrl: string | null;
};

export type LinkedSpeakerProfiles = ReadonlyMap<string, LinkedSpeakerProfile>;

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Same rules as the /profile form (profile-validation.ts); invalid → null. */
function validUrl(
  value: string | null | undefined,
  label: string,
  maxLength: number,
  kind: "link" | "image",
): string | null {
  const trimmed = text(value);
  if (!trimmed) return null;
  try {
    return normalizeOptionalHttpUrl(trimmed, { label, maxLength, kind });
  } catch {
    return null;
  }
}

function validHandle(value: string | null | undefined): string | null {
  const handle = text(value)?.replace(/^@/, "");
  return handle && /^[A-Za-z0-9_]{1,50}$/.test(handle) ? handle : null;
}

export function resolveSpeakerDisplay(
  snapshot: SpeakerDisplay,
  profile: LinkedSpeakerProfile | null,
): SpeakerDisplay {
  if (!profile) return snapshot;
  return {
    photo:
      validUrl(profile.avatarUrl, "Profile photo", 500, "image") ??
      snapshot.photo,
    company: text(profile.workplace) ?? snapshot.company,
    jobTitle: text(profile.jobTitle) ?? snapshot.jobTitle,
    bio: text(profile.bio) ?? snapshot.bio,
    linkedinUrl:
      validUrl(profile.linkedinUrl, "LinkedIn URL", 300, "link") ??
      snapshot.linkedinUrl,
    xHandle: validHandle(profile.xHandle) ?? snapshot.xHandle,
    youtubeUrl:
      validUrl(profile.youtubeUrl, "YouTube URL", 300, "link") ??
      snapshot.youtubeUrl,
    websiteUrl:
      validUrl(profile.websiteUrl, "Website URL", 300, "link") ??
      snapshot.websiteUrl,
  };
}

/** Public event snapshots own each populated field; only absent fields use the linked account. */
export function resolvePublicSpeakerDisplay(snapshot: SpeakerDisplay, profile: LinkedSpeakerProfile | null): SpeakerDisplay {
  const fallback = resolveSpeakerDisplay(speakerSnapshot({}), profile);
  return Object.fromEntries(Object.entries(snapshot).map(([field, value]) => [
    field, text(value) ?? fallback[field as keyof SpeakerDisplay],
  ])) as SpeakerDisplay;
}

/** Earliest nonblank owned snapshot field across the person's ordered appearances. */
export function firstPublicSpeakerSnapshot(snapshots: readonly SpeakerDisplay[]): SpeakerDisplay {
  const result = speakerSnapshot({});
  for (const snapshot of snapshots) {
    for (const field of Object.keys(result) as Array<keyof SpeakerDisplay>) {
      result[field] ??= text(snapshot[field]);
    }
  }
  return result;
}

/** The profile behind a linked speaker, or null when unlinked or absent. */
export function linkedSpeakerProfile(
  profiles: LinkedSpeakerProfiles | undefined,
  clerkUserId: string | null | undefined,
): LinkedSpeakerProfile | null {
  return clerkUserId ? (profiles?.get(clerkUserId) ?? null) : null;
}

// Explicit Latin case pairs keep identity grouping independent of JS/SQL locale or Unicode versions.
// Other code points remain distinct; in particular accents are never stripped for grouping.
export const SPEAKER_KEY_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞ";
export const SPEAKER_KEY_LOWER = "abcdefghijklmnopqrstuvwxyzàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþ";
export const SPEAKER_WHITESPACE = " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

/** Trim, collapse ECMAScript whitespace, and fold only the explicit shared case pairs. */
export function publicSpeakerNameKey(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/[A-ZÀ-ÖØ-Þ]/g, (char) =>
    SPEAKER_KEY_LOWER[SPEAKER_KEY_UPPER.indexOf(char)]!,
  ).split(/\s+/u).filter(Boolean).join(" ");
}

/** Strict account-link name key: trimmed, whitespace collapsed, Unicode lowercased. */
export function strictSpeakerNameKey(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean).join(" ");
}

/**
 * Return the one account referenced by every linked record in a speaker group. Return null when
 * nothing is linked or links point to different accounts, in which case the group must show
 * stored snapshots only.
 */
export function soleLinkedAccount(
  clerkUserIds: Iterable<string | null | undefined>,
): string | null {
  const ids = new Set<string>();
  for (const id of clerkUserIds) if (id) ids.add(id);
  return ids.size === 1 ? [...ids][0]! : null;
}

/**
 * Select profile sources separately from the list of talks. When a single
 * account is known, only its own appearances may supply fields. With multiple
 * accounts, keep the first snapshot intact and never mix in another person's
 * details. Legacy groups with no account can still combine their snapshots.
 */
export function speakerProfileSources<T>(
  appearances: readonly T[],
  account: (appearance: T) => string | null | undefined,
) {
  const ids = appearances.map(account);
  const linkedId = soleLinkedAccount(ids);
  const conflict = !linkedId && ids.some(Boolean);
  const sources = linkedId
    ? appearances.filter((appearance) => account(appearance) === linkedId)
    : conflict ? appearances.slice(0, 1) : appearances;
  return { linkedId, conflict, sources };
}

/** An empty snapshot, for surfaces that only carry some of the fields. */
export function speakerSnapshot(fields: Partial<SpeakerDisplay>): SpeakerDisplay {
  return {
    photo: null,
    company: null,
    jobTitle: null,
    bio: null,
    linkedinUrl: null,
    xHandle: null,
    youtubeUrl: null,
    websiteUrl: null,
    ...fields,
  };
}
