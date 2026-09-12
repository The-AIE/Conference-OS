/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

/**
 * The person's own details win (#2001 PR 2).
 *
 * Public speaker surfaces read an imported snapshot (Session.speaker*,
 * SessionSpeaker, CFP fields). When that speaker is linked to an account with
 * a UserProfile, each non-empty, valid profile field replaces the snapshot
 * field; everything else falls back to the snapshot. Pure: no database.
 *
 * The display name is not overridden: UserProfile has no name column, and the
 * surfaces group and key speakers by the snapshot name.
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

/** The profile behind a linked speaker, or null when unlinked or absent. */
export function linkedSpeakerProfile(
  profiles: LinkedSpeakerProfiles | undefined,
  clerkUserId: string | null | undefined,
): LinkedSpeakerProfile | null {
  return clerkUserId ? (profiles?.get(clerkUserId) ?? null) : null;
}

/** Strict speaker name key: trimmed, whitespace collapsed, lowercased. */
export function strictSpeakerNameKey(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean).join(" ");
}

/**
 * The one account a group of speaker records may show (#2001): every linked
 * record in the group points to it. Null when nothing is linked, or when the
 * group links two different accounts — then the group shows snapshots only.
 */
export function soleLinkedAccount(
  clerkUserIds: Iterable<string | null | undefined>,
): string | null {
  const ids = new Set<string>();
  for (const id of clerkUserIds) if (id) ids.add(id);
  return ids.size === 1 ? [...ids][0]! : null;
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
