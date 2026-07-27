/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

const HANDLE_PATTERN = /^[A-Za-z0-9_]{1,50}$/;
const HASHTAG_PATTERN = /^[\p{L}\p{N}_]+$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type SpeakerShareChannel = 'x' | 'linkedin' | 'direct' | 'embed';

export interface SpeakerShareUrls {
  cardImage: string;
  canonicalSession: string;
  x: string;
  linkedin: string;
  direct: string;
  embed: string;
}

export function isPublicShareIdentifier(value: string | null): value is string {
  return value !== null && IDENTIFIER_PATTERN.test(value);
}

/**
 * Accept only an explicit HTTP(S) application origin. Paths, credentials,
 * query strings, and fragments are rejected instead of being silently
 * discarded, so a self-hosted deployment cannot accidentally publish links
 * for a different site.
 */
export function configuredPublicOrigin(raw: string | null | undefined): string | null {
  const candidate = raw?.trim();
  if (!candidate) return null;

  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function encodePathSegment(value: string) {
  return encodeURIComponent(value);
}

function withOrigin(path: string, origin: string | null): string {
  return origin ? new URL(path, `${origin}/`).toString() : path;
}

function withUtm(path: string, channel: SpeakerShareChannel): string {
  const separator = path.includes('?') ? '&' : '?';
  const medium = channel === 'embed' || channel === 'direct' ? 'referral' : 'social';
  const params = new URLSearchParams({
    utm_source: channel === 'direct' ? 'speaker_kit' : channel === 'embed' ? 'speaker_embed' : channel,
    utm_medium: medium,
    utm_campaign: 'speaker_share',
  });
  return `${path}${separator}${params.toString()}`;
}

export function buildSpeakerShareUrls(
  origin: string | null,
  eventSlug: string,
  sessionId: string,
): SpeakerShareUrls {
  const encodedEvent = encodePathSegment(eventSlug);
  const encodedSession = encodePathSegment(sessionId);
  const sessionPath = `/events/${encodedEvent}/schedule/${encodedSession}`;
  const cardPath = `/api/og/speaker-card?eventSlug=${encodedEvent}&sessionId=${encodedSession}`;

  return {
    cardImage: withOrigin(cardPath, origin),
    canonicalSession: withOrigin(sessionPath, origin),
    x: withOrigin(withUtm(sessionPath, 'x'), origin),
    linkedin: withOrigin(withUtm(sessionPath, 'linkedin'), origin),
    direct: withOrigin(withUtm(sessionPath, 'direct'), origin),
    embed: withOrigin(withUtm(sessionPath, 'embed'), origin),
  };
}

export function normalizeXHandle(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;

  const withoutProfileUrl = trimmed.replace(
    /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i,
    '',
  );
  const handle = withoutProfileUrl.replace(/^@+/, '').split(/[/?#]/, 1)[0];
  return handle && HANDLE_PATTERN.test(handle) ? `@${handle}` : null;
}

export function normalizeHashtag(value: string | null | undefined): string | null {
  const hashtag = value?.trim().replace(/^#+/, '');
  return hashtag && HASHTAG_PATTERN.test(hashtag) ? `#${hashtag}` : null;
}

export function formatEventDate(
  value: string | Date | null | undefined,
  timeZone: string | null | undefined,
): string | null {
  if (!value || !timeZone) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone,
    }).format(date);
  } catch {
    return null;
  }
}

export function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSpeakerEmbedCode(input: {
  href: string;
  imageSrc: string;
  speakerName: string;
  eventName: string;
}): string {
  const href = escapeHtmlAttribute(input.href);
  const imageSrc = escapeHtmlAttribute(input.imageSrc);
  const alt = escapeHtmlAttribute(`${input.speakerName} speaking at ${input.eventName}`);
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">\n  <img src="${imageSrc}" alt="${alt}" width="600" height="315" />\n</a>`;
}

export function speakerInitials(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase())
    .join('');
  return initials || 'S';
}

/**
 * Resolve a speaker photo for OG card compositing.
 *
 * Only same-origin site assets are accepted so the edge OG route never SSRFs
 * to untrusted hosts:
 *   - relative paths like `/avatars/space-jam/dr-nebula-vex.webp` (Space Jam
 *     painted portraits and other public assets)
 *   - absolute http(s) URLs whose origin matches the configured app origin
 *
 * External placeholders (DiceBear, remote CDNs) return null — the card falls
 * back to initials. Rejects protocol-relative (`//…`), path traversal, and
 * credentialed URLs.
 */
export function resolveSpeakerCardPhotoUrl(
  origin: string,
  photo: string | null | undefined,
): string | null {
  const candidate = photo?.trim();
  if (!candidate) return null;

  let configured: URL;
  try {
    configured = new URL(origin);
  } catch {
    return null;
  }
  if (configured.protocol !== 'https:' && configured.protocol !== 'http:') return null;

  try {
    let resolved: URL;
    if (candidate.startsWith('/') && !candidate.startsWith('//')) {
      // Site-relative only — no backslashes, no null bytes, no `..` segments.
      if (candidate.includes('\\') || candidate.includes('\0')) return null;
      const segments = candidate.split('/').filter(Boolean);
      if (segments.some((s) => s === '..')) return null;
      resolved = new URL(candidate, configured);
    } else {
      resolved = new URL(candidate);
    }

    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    if (resolved.username || resolved.password) return null;
    if (resolved.origin !== configured.origin) return null;
    // After URL normalization, reject any remaining traversal residue.
    if (resolved.pathname.split('/').some((s) => s === '..' || s === '.')) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Talk-title font size on the 1200×630 night-sky speaker card. Long Space Jam
 * titles step down so the composite stays inside the text column.
 */
export function speakerCardTalkTitleFontSize(title: string): number {
  const len = title.trim().length;
  if (len > 90) return 26;
  if (len > 60) return 30;
  return 38;
}

/**
 * Speaker-name font size on the night-sky card. Cast names like
 * "Cmdr. Quasar Lune" / "Prof. Comet Ashford" need a modest step-down.
 */
export function speakerCardNameFontSize(name: string): number {
  const len = name.trim().length;
  if (len > 28) return 26;
  if (len > 22) return 28;
  return 32;
}
