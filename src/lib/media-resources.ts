/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Tokenized press-kit helpers for #793. Access is a per-registrant
 * `MediaRegistration.accessToken` (plain unique cuid, matching GroupOrder /
 * TicketInvoice). The public page is a benefit of APPROVED + un-revoked;
 * every other token state is indistinguishable not-found.
 */

import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import {
  isSchedulePublished,
  type ScheduleVisibilityState,
} from '@/lib/schedule-visibility';
import { formatEventDate } from '@/lib/speaker-share';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import type { RecordActivityInput } from '@/lib/activity-write';

export const MEDIA_RESOURCES_ROBOTS = {
  index: false,
  follow: false,
} as const;

export const MEDIA_RESOURCE_FILE_KINDS = [
  'press_release',
  'fact_sheet',
  'image',
  'other',
] as const;

export type MediaResourceFileKind = (typeof MEDIA_RESOURCE_FILE_KINDS)[number];

export const MEDIA_ASSET_KINDS = [
  'logo',
  'banner',
  'headshot',
  'file',
] as const;

export type MediaAssetKind = (typeof MEDIA_ASSET_KINDS)[number];

const ACCESS_TOKEN_MIN = 8;
const ACCESS_TOKEN_MAX = 128;

export function isMediaAccessTokenShape(token: string | null | undefined): boolean {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  return (
    trimmed.length >= ACCESS_TOKEN_MIN &&
    trimmed.length <= ACCESS_TOKEN_MAX &&
    trimmed === token
  );
}

export type MediaResourcesDenialReason =
  | 'missing_token'
  | 'not_found'
  | 'not_approved'
  | 'revoked'
  | 'event_mismatch';

export type MediaRegistrationAccessRow = {
  id: string;
  status: string;
  accessToken: string | null;
  revokedAt: Date | string | null;
  outlet: string;
  firstName: string;
  lastName: string;
  eventId: string;
  event: { id: string; slug: string; name: string };
};

export type MediaResourcesAccessResult =
  | { ok: true; registration: MediaRegistrationAccessRow }
  | { ok: false; reason: MediaResourcesDenialReason };

/**
 * Gate for the public press-kit page. Every failure is a 404 at the route
 * — reasons exist so tests can distinguish SUBMITTED vs DENIED vs revoked
 * vs missing without leaking that distinction to visitors.
 */
export function evaluateMediaResourcesAccess(input: {
  accessToken: string | null | undefined;
  eventSlug: string;
  registration: MediaRegistrationAccessRow | null;
}): MediaResourcesAccessResult {
  if (!isMediaAccessTokenShape(input.accessToken ?? null)) {
    return { ok: false, reason: 'missing_token' };
  }
  if (!input.registration) {
    return { ok: false, reason: 'not_found' };
  }
  if (input.registration.event.slug !== input.eventSlug) {
    return { ok: false, reason: 'event_mismatch' };
  }
  if (input.registration.status !== 'APPROVED') {
    return { ok: false, reason: 'not_approved' };
  }
  if (input.registration.revokedAt) {
    return { ok: false, reason: 'revoked' };
  }
  return { ok: true, registration: input.registration };
}

export function mediaResourcesPath(eventSlug: string, accessToken: string): string {
  return `/events/${eventSlug}/media/resources/${accessToken}`;
}

export function mediaAssetDownloadPath(
  eventSlug: string,
  accessToken: string,
  kind: MediaAssetKind,
  id: string
): string {
  const params = new URLSearchParams({ kind, id });
  return `/api/events/${eventSlug}/media/resources/${accessToken}/download?${params.toString()}`;
}

export function isMediaResourceFileKind(
  value: string
): value is MediaResourceFileKind {
  return (MEDIA_RESOURCE_FILE_KINDS as readonly string[]).includes(value);
}

export function parseMediaAssetKind(value: unknown): MediaAssetKind | null {
  if (typeof value !== 'string') return null;
  return (MEDIA_ASSET_KINDS as readonly string[]).includes(value)
    ? (value as MediaAssetKind)
    : null;
}

export type PressKitSpeakerInput = {
  id: string;
  title: string;
  sessionType: string;
  startTime: Date;
  endTime: Date;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerBio: string | null;
  speakerPhoto: string | null;
  speakers: Array<{
    name: string;
    title: string | null;
    company: string | null;
    imageUrl: string | null;
    bio: string | null;
  }>;
};

export type PressKitSpeaker = {
  id: string;
  name: string;
  title: string | null;
  company: string | null;
  bio: string | null;
  photoUrl: string | null;
  talks: Array<{ sessionId: string; title: string; sessionType: string }>;
};

export function speakerPressKitId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'speaker';
}

/**
 * Deduped speakers from published, in-window sessions only. Unpublished
 * sessions and DRAFT schedules contribute nothing — same gate as the
 * public speaker directory.
 */
export function buildPressKitSpeakers(input: {
  sessions: PressKitSpeakerInput[];
  scheduleStatus: ScheduleVisibilityState;
  eventStart: Date;
  eventEnd: Date;
}): PressKitSpeaker[] {
  if (!isSchedulePublished(input.scheduleStatus)) return [];

  const byId = new Map<string, PressKitSpeaker>();

  for (const session of input.sessions) {
    if (
      !isSessionWithinEventWindow(
        session.startTime,
        session.endTime,
        input.eventStart,
        input.eventEnd
      )
    ) {
      continue;
    }

    const entries =
      session.speakers.length > 0
        ? session.speakers.map((s) => ({
            name: s.name,
            title: s.title,
            company: s.company,
            bio: s.bio,
            photoUrl: s.imageUrl,
          }))
        : session.speakerName
          ? [
              {
                name: session.speakerName,
                title: session.speakerTitle,
                company: session.speakerCompany,
                bio: session.speakerBio,
                photoUrl: session.speakerPhoto,
              },
            ]
          : [];

    for (const entry of entries) {
      const name = entry.name.trim();
      if (!name) continue;
      const id = speakerPressKitId(name);
      const talk = {
        sessionId: session.id,
        title: session.title,
        sessionType: session.sessionType,
      };
      const existing = byId.get(id);
      if (existing) {
        existing.talks.push(talk);
        if (!existing.photoUrl && entry.photoUrl) {
          existing.photoUrl = entry.photoUrl;
        }
        if (!existing.bio && entry.bio) existing.bio = entry.bio;
        if (!existing.title && entry.title) existing.title = entry.title;
        if (!existing.company && entry.company) existing.company = entry.company;
      } else {
        byId.set(id, {
          id,
          name,
          title: entry.title,
          company: entry.company,
          bio: entry.bio,
          photoUrl: entry.photoUrl,
          talks: [talk],
        });
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export type PressKitVenue = {
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string | null;
  country: string;
};

export type PressKitFile = {
  id: string;
  url: string;
  filename: string;
  kind: string;
};

export type PressKitBrand = {
  logoUrl: string | null;
  bannerUrl: string | null;
  websiteUrl: string | null;
  xHandle: string | null;
  linkedinUrl: string | null;
  hashtag: string | null;
};

export type AssembledPressKit = {
  eventName: string;
  eventSlug: string;
  datesLabel: string | null;
  timezone: string;
  venue: PressKitVenue | null;
  brand: PressKitBrand;
  description: string | null;
  boilerplate: string | null;
  speakers: PressKitSpeaker[];
  files: PressKitFile[];
};

export function formatPressKitDates(
  startDate: Date,
  endDate: Date,
  timezone: string
): string | null {
  const start = formatEventDate(startDate, timezone);
  const end = formatEventDate(endDate, timezone);
  if (!start) return null;
  if (!end || start === end) return start;
  return `${start} – ${end}`;
}

export type DownloadTarget = {
  kind: MediaAssetKind;
  id: string;
  url: string;
  filename: string;
};

export function resolvePressKitDownloadTarget(
  kit: AssembledPressKit,
  kind: MediaAssetKind,
  id: string
): DownloadTarget | null {
  if (kind === 'logo') {
    if (!kit.brand.logoUrl) return null;
    return {
      kind,
      id: 'logo',
      url: kit.brand.logoUrl,
      filename: fileNameFromUrl(kit.brand.logoUrl, `${kit.eventSlug}-logo`),
    };
  }
  if (kind === 'banner') {
    if (!kit.brand.bannerUrl) return null;
    return {
      kind,
      id: 'banner',
      url: kit.brand.bannerUrl,
      filename: fileNameFromUrl(kit.brand.bannerUrl, `${kit.eventSlug}-banner`),
    };
  }
  if (kind === 'headshot') {
    const speaker = kit.speakers.find((s) => s.id === id);
    if (!speaker?.photoUrl) return null;
    return {
      kind,
      id: speaker.id,
      url: speaker.photoUrl,
      filename: fileNameFromUrl(speaker.photoUrl, `${speaker.id}-headshot`),
    };
  }
  const file = kit.files.find((f) => f.id === id);
  if (!file) return null;
  return {
    kind: 'file',
    id: file.id,
    url: file.url,
    filename: file.filename,
  };
}

function fileNameFromUrl(url: string, fallback: string): string {
  try {
    const path = new URL(url).pathname;
    const last = path.split('/').filter(Boolean).pop();
    if (last && /\.[a-z0-9]{2,8}$/i.test(last)) return last;
  } catch {
    // fall through
  }
  return fallback;
}

export function mediaAssetDownloadActivity(input: {
  eventId: string;
  registration: Pick<
    MediaRegistrationAccessRow,
    'id' | 'outlet' | 'firstName' | 'lastName'
  >;
  target: DownloadTarget;
}): RecordActivityInput {
  const { registration, target } = input;
  return {
    eventId: input.eventId,
    name: ACTIVITY_EVENT_NAMES.mediaAssetDownloaded,
    summary: `${registration.outlet} downloaded ${target.filename}`,
    subject: { kind: 'media_application', id: registration.id },
    fields: {
      firstName: registration.firstName,
      lastName: registration.lastName,
      outlet: registration.outlet,
      mediaRegistrationId: registration.id,
      assetKind: target.kind,
      mediaAssetId: target.id,
      filename: target.filename,
    },
    actorType: 'SYSTEM',
    actorId: null,
  };
}

export const MEDIA_RESOURCE_FILE_KIND_LABELS: Record<
  MediaResourceFileKind,
  string
> = {
  press_release: 'Press release',
  fact_sheet: 'Fact sheet',
  image: 'Imagery',
  other: 'File',
};

export function mediaResourceFileKindLabel(kind: string): string {
  return isMediaResourceFileKind(kind)
    ? MEDIA_RESOURCE_FILE_KIND_LABELS[kind]
    : MEDIA_RESOURCE_FILE_KIND_LABELS.other;
}
