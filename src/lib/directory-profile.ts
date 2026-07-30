/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #442: attendee directory profile — load/update helpers and privacy projection.
 *
 * Privacy-first defaults:
 * - visible = false (not listed)
 * - every fieldVisibility key = false (hidden)
 * - contactPolicy = NOBODY
 * - email/phone are never directory fields and never appear in projections
 */

import { resolveAvatarUrl } from '@/lib/person-avatar';

// ─── Field keys & contact policy ────────────────────────────────────────────

export const DIRECTORY_FIELD_KEYS = [
  'name',
  'photo',
  'company',
  'title',
  'bio',
  'interests',
  'socials',
] as const;

export type DirectoryFieldKey = (typeof DIRECTORY_FIELD_KEYS)[number];

export const DIRECTORY_CONTACT_POLICIES = [
  'EVERYONE',
  'MUTUAL_ONLY',
  'NOBODY',
] as const;

export type DirectoryContactPolicy = (typeof DIRECTORY_CONTACT_POLICIES)[number];

export const DIRECTORY_FIELD_LABELS: Record<DirectoryFieldKey, string> = {
  name: 'Name',
  photo: 'Photo',
  company: 'Company / organization',
  title: 'Job title',
  bio: 'Bio',
  interests: 'Interests',
  socials: 'Social links',
};

export const DIRECTORY_CONTACT_POLICY_LABELS: Record<
  DirectoryContactPolicy,
  string
> = {
  EVERYONE: 'Anyone in the directory',
  MUTUAL_ONLY: 'Mutual connections only',
  NOBODY: 'Nobody (no messages)',
};

export const DIRECTORY_CONTACT_POLICY_DESCRIPTIONS: Record<
  DirectoryContactPolicy,
  string
> = {
  EVERYONE:
    'Other opted-in attendees may send you a platform-relayed message. Your email and phone stay private.',
  MUTUAL_ONLY:
    'Only people you have mutually connected with may message you. Conservative until both sides connect.',
  NOBODY:
    'You appear (if opted in) but no one can start a conversation. Default and most private.',
};

// ─── Types ──────────────────────────────────────────────────────────────────

export type DirectoryFieldVisibility = Record<DirectoryFieldKey, boolean>;

/** Owner-facing settings shape (includes private/default-off values). */
export type DirectoryProfileOwnerView = {
  registrationId: string;
  eventId: string;
  visible: boolean;
  fieldVisibility: DirectoryFieldVisibility;
  contactPolicy: DirectoryContactPolicy;
  bio: string | null;
  interests: string[];
  photoUrl: string | null;
  xHandle: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  githubUrl: string | null;
  /** Registration-sourced display fields for the settings form. */
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  /** Resolved avatar for preview: profile photo → registration avatar → clerk. */
  resolvedPhotoUrl: string | null;
};

/**
 * Public directory card projection. Only fields the attendee opted to show.
 * Email/phone are intentionally absent forever.
 * Internal Registration.id is never exposed — use profileId (DirectoryProfile.id).
 */
export type DirectoryPublicCard = {
  /** Public directory profile id (not Registration.id). */
  profileId: string;
  /** Present only when name visibility is on. */
  displayName: string | null;
  photoUrl: string | null;
  company: string | null;
  title: string | null;
  bio: string | null;
  interests: string[] | null;
  socials: {
    xHandle: string | null;
    linkedinUrl: string | null;
    websiteUrl: string | null;
    githubUrl: string | null;
  } | null;
  /** Whether the viewer may initiate contact (policy check; not PII). */
  contactAllowed: boolean;
};

export type DirectoryProfileRecord = {
  id?: string;
  registrationId: string;
  eventId: string;
  visible: boolean;
  fieldVisibility: unknown;
  contactPolicy: string;
  bio: string | null;
  interests: string[];
  photoUrl: string | null;
  xHandle: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  githubUrl: string | null;
};

export type RegistrationDirectorySource = {
  id: string;
  eventId: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  avatarUrl: string | null;
  xHandle?: string | null;
  linkedinUrl?: string | null;
};

export type DirectoryProfileUpdateInput = {
  visible?: boolean;
  fieldVisibility?: Partial<DirectoryFieldVisibility>;
  contactPolicy?: DirectoryContactPolicy;
  bio?: string | null;
  interests?: string[];
  photoUrl?: string | null;
  xHandle?: string | null;
  linkedinUrl?: string | null;
  websiteUrl?: string | null;
  githubUrl?: string | null;
};

/** Minimal Prisma surface used by this module (injectable in tests). */
export type DirectoryProfileDb = {
  directoryProfile: {
    findUnique: (args: {
      where: { registrationId: string };
    }) => Promise<DirectoryProfileRecord | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      include?: Record<string, unknown>;
      take?: number;
      orderBy?: Record<string, unknown>;
    }) => Promise<
      Array<
        DirectoryProfileRecord & {
          registration?: RegistrationDirectorySource;
        }
      >
    >;
    upsert: (args: {
      where: { registrationId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) => Promise<DirectoryProfileRecord>;
  };
  registration: {
    findFirst: (args: {
      where: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => Promise<RegistrationDirectorySource | null>;
  };
};

// ─── Defaults & parsing ─────────────────────────────────────────────────────

/** All fields hidden — privacy-first default. */
export function defaultFieldVisibility(): DirectoryFieldVisibility {
  return {
    name: false,
    photo: false,
    company: false,
    title: false,
    bio: false,
    interests: false,
    socials: false,
  };
}

export function isDirectoryFieldKey(value: unknown): value is DirectoryFieldKey {
  return (
    typeof value === 'string' &&
    (DIRECTORY_FIELD_KEYS as readonly string[]).includes(value)
  );
}

export function isDirectoryContactPolicy(
  value: unknown
): value is DirectoryContactPolicy {
  return (
    typeof value === 'string' &&
    (DIRECTORY_CONTACT_POLICIES as readonly string[]).includes(value)
  );
}

/**
 * Parse stored JSON into a full visibility map. Unknown keys ignored;
 * missing keys default to **false** (hidden).
 */
export function parseFieldVisibility(raw: unknown): DirectoryFieldVisibility {
  const base = defaultFieldVisibility();
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  for (const key of DIRECTORY_FIELD_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'boolean') {
      base[key] = value;
    }
  }
  return base;
}

export function mergeFieldVisibility(
  existing: unknown,
  patch: Partial<DirectoryFieldVisibility>
): DirectoryFieldVisibility {
  const base = parseFieldVisibility(existing);
  for (const key of DIRECTORY_FIELD_KEYS) {
    if (typeof patch[key] === 'boolean') {
      base[key] = patch[key]!;
    }
  }
  return base;
}

// ─── Contact policy enforcement ─────────────────────────────────────────────

export type ContactDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Decide whether a sender may create a peer message to this recipient.
 * Call before any AttendeeMessage create (#444 and messaging follow-ups).
 *
 * - Non-visible profiles: never contactable via directory
 * - NOBODY: always deny
 * - EVERYONE: allow (caller still must enforce rate limits / blocks)
 * - MUTUAL_ONLY: allow only when `areMutual === true`
 *
 * Email/phone are never consulted or returned.
 */
export function evaluateContactPolicy(
  profile: {
    visible: boolean;
    contactPolicy: string | DirectoryContactPolicy;
  } | null | undefined,
  options: { areMutual?: boolean } = {}
): ContactDecision {
  if (!profile) {
    return { allowed: false, reason: 'No directory profile' };
  }
  if (!profile.visible) {
    return {
      allowed: false,
      reason: 'Recipient is not listed in the directory',
    };
  }
  const policy = isDirectoryContactPolicy(profile.contactPolicy)
    ? profile.contactPolicy
    : 'NOBODY';

  if (policy === 'NOBODY') {
    return {
      allowed: false,
      reason: 'Recipient does not accept directory messages',
    };
  }
  if (policy === 'EVERYONE') {
    return { allowed: true };
  }
  // MUTUAL_ONLY
  if (options.areMutual === true) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: 'Recipient only accepts messages from mutual connections',
  };
}

export function canContactDirectoryProfile(
  profile: {
    visible: boolean;
    contactPolicy: string | DirectoryContactPolicy;
  } | null | undefined,
  options: { areMutual?: boolean } = {}
): boolean {
  return evaluateContactPolicy(profile, options).allowed;
}

// ─── Projection (public API surface) ────────────────────────────────────────

function nonBlank(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t ? t : null;
}

function normalizeInterests(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const t = item.trim().slice(0, 64);
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Project a stored profile + registration into a public directory card.
 * Returns null when the profile is not visible (must never appear in listings).
 * Unpublished fields are omitted (null), never leaked.
 */
export function projectPublicDirectoryCard(
  profile: DirectoryProfileRecord,
  registration: RegistrationDirectorySource,
  options: {
    oauthAvatarUrl?: string | null;
    viewerAreMutual?: boolean;
  } = {}
): DirectoryPublicCard | null {
  if (!profile.visible) return null;

  const vis = parseFieldVisibility(profile.fieldVisibility);
  const contactAllowed = canContactDirectoryProfile(profile, {
    areMutual: options.viewerAreMutual,
  });

  const fullName =
    [registration.firstName, registration.lastName]
      .map((p) => p?.trim())
      .filter(Boolean)
      .join(' ') || null;

  const photo =
    resolveAvatarUrl(profile.photoUrl, registration.avatarUrl) ??
    nonBlank(options.oauthAvatarUrl);

  const socials = {
    xHandle: nonBlank(profile.xHandle) ?? nonBlank(registration.xHandle),
    linkedinUrl:
      nonBlank(profile.linkedinUrl) ?? nonBlank(registration.linkedinUrl),
    websiteUrl: nonBlank(profile.websiteUrl),
    githubUrl: nonBlank(profile.githubUrl),
  };

  // Prefer DirectoryProfile.id; never emit Registration.id to public clients.
  const profileId =
    (typeof profile.id === 'string' && profile.id.trim()) ||
    // Fail closed: without a public profile id, omit the card.
    '';
  if (!profileId) return null;

  return {
    profileId,
    displayName: vis.name ? fullName : null,
    photoUrl: vis.photo ? photo : null,
    company: vis.company ? nonBlank(registration.organization) : null,
    title: vis.title ? nonBlank(registration.jobTitle) : null,
    bio: vis.bio ? nonBlank(profile.bio) : null,
    interests: vis.interests
      ? normalizeInterests(profile.interests)
      : null,
    socials: vis.socials ? socials : null,
    contactAllowed,
  };
}

/**
 * Directory listing query filter: only opted-in visible profiles for an event.
 * Compose into Prisma `where` for directory browse (#453).
 */
export function directoryListingWhere(eventId: string) {
  return {
    eventId,
    visible: true,
  } as const;
}

// ─── Owner view & upsert ────────────────────────────────────────────────────

export function toOwnerView(
  profile: DirectoryProfileRecord | null,
  registration: RegistrationDirectorySource,
  options: { oauthAvatarUrl?: string | null } = {}
): DirectoryProfileOwnerView {
  const fieldVisibility = parseFieldVisibility(profile?.fieldVisibility);
  const contactPolicy = isDirectoryContactPolicy(profile?.contactPolicy)
    ? profile!.contactPolicy
    : 'NOBODY';
  const photoUrl = profile?.photoUrl ?? null;
  const resolvedPhotoUrl =
    resolveAvatarUrl(photoUrl, registration.avatarUrl) ??
    nonBlank(options.oauthAvatarUrl);

  return {
    registrationId: registration.id,
    eventId: registration.eventId,
    visible: profile?.visible === true,
    fieldVisibility,
    contactPolicy,
    bio: profile?.bio ?? null,
    interests: normalizeInterests(profile?.interests ?? []),
    photoUrl,
    xHandle: profile?.xHandle ?? null,
    linkedinUrl: profile?.linkedinUrl ?? null,
    websiteUrl: profile?.websiteUrl ?? null,
    githubUrl: profile?.githubUrl ?? null,
    firstName: registration.firstName,
    lastName: registration.lastName,
    organization: registration.organization,
    jobTitle: registration.jobTitle,
    resolvedPhotoUrl,
  };
}

export function sanitizeDirectoryUpdate(
  input: DirectoryProfileUpdateInput
): {
  data: {
    visible?: boolean;
    fieldVisibility?: DirectoryFieldVisibility;
    contactPolicy?: DirectoryContactPolicy;
    bio?: string | null;
    interests?: string[];
    photoUrl?: string | null;
    xHandle?: string | null;
    linkedinUrl?: string | null;
    websiteUrl?: string | null;
    githubUrl?: string | null;
  };
  error?: string;
} {
  const data: ReturnType<typeof sanitizeDirectoryUpdate>['data'] = {};

  if (input.visible !== undefined) {
    if (typeof input.visible !== 'boolean') {
      return { data: {}, error: 'visible must be a boolean' };
    }
    data.visible = input.visible;
  }

  if (input.fieldVisibility !== undefined) {
    if (
      input.fieldVisibility == null ||
      typeof input.fieldVisibility !== 'object' ||
      Array.isArray(input.fieldVisibility)
    ) {
      return { data: {}, error: 'fieldVisibility must be an object' };
    }
    // Start from defaults so partial patches still produce a full map.
    data.fieldVisibility = mergeFieldVisibility(
      defaultFieldVisibility(),
      input.fieldVisibility
    );
  }

  if (input.contactPolicy !== undefined) {
    if (!isDirectoryContactPolicy(input.contactPolicy)) {
      return { data: {}, error: 'Invalid contact policy' };
    }
    data.contactPolicy = input.contactPolicy;
  }

  if (input.bio !== undefined) {
    if (input.bio != null && typeof input.bio !== 'string') {
      return { data: {}, error: 'bio must be a string' };
    }
    const bio = input.bio?.trim() ?? null;
    if (bio && bio.length > 2000) {
      return { data: {}, error: 'bio is too long (max 2000 characters)' };
    }
    data.bio = bio || null;
  }

  if (input.interests !== undefined) {
    if (!Array.isArray(input.interests)) {
      return { data: {}, error: 'interests must be an array of strings' };
    }
    data.interests = normalizeInterests(input.interests);
  }

  for (const key of [
    'photoUrl',
    'xHandle',
    'linkedinUrl',
    'websiteUrl',
    'githubUrl',
  ] as const) {
    if (input[key] !== undefined) {
      const raw = input[key];
      if (raw != null && typeof raw !== 'string') {
        return { data: {}, error: `${key} must be a string` };
      }
      let value = raw?.trim() || null;
      if (key === 'xHandle' && value) {
        value = value.replace(/^@/, '').slice(0, 50);
      }
      if (value && value.length > 500) {
        return { data: {}, error: `${key} is too long` };
      }
      data[key] = value;
    }
  }

  return { data };
}

export async function getOrCreateDirectoryOwnerView(
  registrationId: string,
  db: DirectoryProfileDb,
  options: { oauthAvatarUrl?: string | null } = {}
): Promise<DirectoryProfileOwnerView | null> {
  const registration = await db.registration.findFirst({
    where: { id: registrationId },
    select: {
      id: true,
      eventId: true,
      firstName: true,
      lastName: true,
      organization: true,
      jobTitle: true,
      avatarUrl: true,
      xHandle: true,
      linkedinUrl: true,
    },
  });
  if (!registration) return null;

  const profile = await db.directoryProfile.findUnique({
    where: { registrationId },
  });

  return toOwnerView(profile, registration, options);
}

/**
 * Upsert the attendee's directory profile. Does not create a row until
 * the first save (caller may also upsert empty defaults). Never stores email/phone.
 */
export async function upsertDirectoryProfile(
  registration: RegistrationDirectorySource,
  input: DirectoryProfileUpdateInput,
  db: DirectoryProfileDb
): Promise<
  | { ok: true; profile: DirectoryProfileRecord }
  | { ok: false; error: string }
> {
  const sanitized = sanitizeDirectoryUpdate(input);
  if (sanitized.error) {
    return { ok: false, error: sanitized.error };
  }

  const existing = await db.directoryProfile.findUnique({
    where: { registrationId: registration.id },
  });

  const fieldVisibility =
    sanitized.data.fieldVisibility ??
    parseFieldVisibility(existing?.fieldVisibility);

  const create = {
    registrationId: registration.id,
    eventId: registration.eventId,
    visible: sanitized.data.visible ?? false,
    fieldVisibility,
    contactPolicy: sanitized.data.contactPolicy ?? 'NOBODY',
    bio: sanitized.data.bio !== undefined ? sanitized.data.bio : null,
    interests:
      sanitized.data.interests !== undefined ? sanitized.data.interests : [],
    photoUrl:
      sanitized.data.photoUrl !== undefined ? sanitized.data.photoUrl : null,
    xHandle:
      sanitized.data.xHandle !== undefined ? sanitized.data.xHandle : null,
    linkedinUrl:
      sanitized.data.linkedinUrl !== undefined
        ? sanitized.data.linkedinUrl
        : null,
    websiteUrl:
      sanitized.data.websiteUrl !== undefined
        ? sanitized.data.websiteUrl
        : null,
    githubUrl:
      sanitized.data.githubUrl !== undefined ? sanitized.data.githubUrl : null,
  };

  const update: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(sanitized.data)) {
    if (value !== undefined) update[key] = value;
  }
  // Always persist a full fieldVisibility map when any field patch was sent.
  if (sanitized.data.fieldVisibility) {
    update.fieldVisibility = sanitized.data.fieldVisibility;
  }

  const profile = await db.directoryProfile.upsert({
    where: { registrationId: registration.id },
    create,
    update: Object.keys(update).length > 0 ? update : { updatedAt: new Date() },
  });

  return { ok: true, profile };
}

/**
 * List public cards for an event. Non-visible rows never appear.
 * Does not include email/phone. Feature-flag gating is the caller's job.
 */
export async function listPublicDirectoryCards(
  eventId: string,
  db: DirectoryProfileDb,
  options: {
    take?: number;
    viewerMutualRegistrationIds?: Set<string>;
  } = {}
): Promise<DirectoryPublicCard[]> {
  const rows = await db.directoryProfile.findMany({
    where: directoryListingWhere(eventId),
    include: {
      registration: {
        select: {
          id: true,
          eventId: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
          xHandle: true,
          linkedinUrl: true,
        },
      },
    },
    take: options.take ?? 100,
    orderBy: { updatedAt: 'desc' },
  });

  const cards: DirectoryPublicCard[] = [];
  for (const row of rows) {
    if (!row.registration) continue;
    // Defense in depth: never project non-visible even if query drifts.
    if (!row.visible) continue;
    const card = projectPublicDirectoryCard(row, row.registration, {
      viewerAreMutual: options.viewerMutualRegistrationIds?.has(
        row.registrationId
      ),
    });
    if (card) cards.push(card);
  }
  return cards;
}
