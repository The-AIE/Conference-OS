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

let speakerCaseRules: { upper: string; lower: string; sigma: string } | undefined;
/** Match runtime ECMAScript casing independently of database locale; collapse whitespace afterward. */
export function speakerSqlCaseRules() {
  if (speakerCaseRules) return speakerCaseRules;
  let upper = '', lower = ''; const cased: number[] = [], ignorable: number[] = [];
  for (let cp = 1; cp <= 0x10ffff; cp++) {
    const char = String.fromCodePoint(cp), folded = char.toLowerCase(), ignore = /\p{Case_Ignorable}/u.test(char);
    if (ignore) ignorable.push(cp); else if (/\p{Cased}/u.test(char)) cased.push(cp);
    if (char !== folded && char !== 'İ') { upper += char; lower += folded; }
  }
  const ranges = (points: number[]) => points.flatMap((cp, i) => {
    if (i && cp === points[i - 1] + 1) return [];
    let end = i; while (points[end + 1] === points[end] + 1) end++;
    const escape = (value: number) => String.fromCodePoint(value).replace(/[\\\]\-^]/g, '\\$&');
    return [escape(cp) + (end === i ? '' : '-' + escape(points[end]))];
  }).join('');
  const c = ranges(cased), i = ranges(ignorable);
  return speakerCaseRules = { upper, lower, sigma: `([${c}][${i}]*)Σ(?![${i}]*[${c}])` };
}
