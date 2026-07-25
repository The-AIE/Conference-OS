/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export type OutboundLinkSource =
  | 'event.websiteUrl'
  | 'sponsor.website'
  | 'sponsor.linkedinUrl'
  | 'event_sponsor.logoUrl'
  | 'session.slidesUrl'
  | 'session.recordingUrl'
  | 'session.speakerLinkedin'
  | 'session_speaker.linkedinUrl'
  | 'cfp.websiteUrl'
  | 'cfp.slidesUrl'
  | 'cfp.linkedinUrl'
  | 'cfp.youtubeUrl'
  | 'virtual_session.recordingUrl'
  | 'virtual_session.registrationUrl'
  | 'virtual_booth_offer.url'
  | 'community_partner.website';

export type OutboundLinkRef = {
  url: string;
  source: OutboundLinkSource;
  eventId: string | null;
  eventSlug: string | null;
  /** Human label for organizer UI */
  label: string;
  /** Deep link into organizer UI for one-click edit when known */
  editHref: string | null;
  entityId: string;
};

export type LinkProbeResult = {
  url: string;
  ok: boolean;
  status: number | null;
  finalUrl: string | null;
  error: string | null;
  method: 'HEAD' | 'GET' | null;
  durationMs: number;
};

export type LinkCheckFailurePayload = {
  url: string;
  source: OutboundLinkSource;
  eventId: string | null;
  eventSlug: string | null;
  label: string;
  editHref: string | null;
  entityId: string;
  status: number | null;
  error: string | null;
  finalUrl: string | null;
  checkedAt: string;
};

export type LinkCheckRunPayload = {
  startedAt: string;
  finishedAt: string;
  total: number;
  checked: number;
  failures: number;
  skipped: number;
  eventId: string | null;
};

export const LINK_CHECK_FAILURE_EVENT = 'link.check.failure';
export const LINK_CHECK_RUN_EVENT = 'link.check.run';
