/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Display labels and URL-resolution helpers for virtual-session providers.
 * WEBINARJAM remains URL-based (manual link). BEEHIIV still resolves from stored
 * URLs on the public page; organizers can create/link via the Beehiiv Webinars
 * client (#468) when configured, with the same URL fields as the fallback.
 */

export const WEBINAR_PROVIDER_LABELS = {
  LIVESTORM: 'Livestorm',
  ZOOM: 'Zoom',
  YOUTUBE_LIVE: 'YouTube Live',
  STREAMYARD: 'StreamYard',
  CUSTOM_RTMP: 'Custom Stream',
  WEBINARJAM: 'WebinarJam',
  BEEHIIV: 'Beehiiv Webinars',
} as const;

export type WebinarProviderKey = keyof typeof WEBINAR_PROVIDER_LABELS;

export function getWebinarProviderLabel(provider: string): string {
  if (provider in WEBINAR_PROVIDER_LABELS) {
    return WEBINAR_PROVIDER_LABELS[provider as WebinarProviderKey];
  }
  return provider;
}

/** Providers that collect join/host/registration URLs in the organizer form. */
export const URL_BASED_WEBINAR_PROVIDERS: readonly WebinarProviderKey[] = [
  'ZOOM',
  'LIVESTORM',
  'STREAMYARD',
  'WEBINARJAM',
  'BEEHIIV',
] as const;

export interface VirtualSessionUrls {
  provider: string;
  joinUrl?: string | null;
  hostUrl?: string | null;
  registrationUrl?: string | null;
  streamUrl?: string | null;
  recordingUrl?: string | null;
  youtubeVideoId?: string | null;
}

/**
 * Resolve the best public join/watch link for a virtual session.
 * Degrades gracefully when a preferred URL is absent.
 *
 * - WebinarJam: live-room (joinUrl) first, then registration
 * - Beehiiv: webinar/registration page first, then joinUrl
 * - Others: join → registration → YouTube → stream
 */
export function resolveVirtualSessionJoinUrl(
  session: VirtualSessionUrls
): string | null {
  const join = session.joinUrl?.trim() || null;
  const registration = session.registrationUrl?.trim() || null;
  const stream = session.streamUrl?.trim() || null;
  const youtubeId = session.youtubeVideoId?.trim() || null;

  if (session.provider === 'WEBINARJAM') {
    return join || registration || null;
  }

  if (session.provider === 'BEEHIIV') {
    return registration || join || null;
  }

  if (join) return join;
  if (registration) return registration;
  if (youtubeId) return `https://www.youtube.com/watch?v=${youtubeId}`;
  if (stream) return stream;
  return null;
}

/**
 * Resolve an external registration link when the provider expects one.
 * Returns null when registration is not applicable or the URL is missing.
 */
export function resolveVirtualSessionRegistrationUrl(
  session: VirtualSessionUrls
): string | null {
  const registration = session.registrationUrl?.trim() || null;
  const join = session.joinUrl?.trim() || null;

  if (session.provider === 'BEEHIIV') {
    return registration || join || null;
  }

  if (session.provider === 'WEBINARJAM') {
    return registration || null;
  }

  return registration;
}
