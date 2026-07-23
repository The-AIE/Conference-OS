/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv Community per-event settings (#21).
 *
 * Stored on EventIntegration (integrationId = beehiiv_community), NOT a new
 * schema model. Config is non-secret only — BEEHIIV_API_KEY stays in env.
 */

import {
  parseStoredIntegrationConfig,
  sanitizeIntegrationConfig,
} from "@/lib/integrations/config-fields";

export const BEEHIIV_COMMUNITY_INTEGRATION_ID = "beehiiv_community" as const;

/** Product feature flag key for public community surface (#21). */
export const COMMUNITY_FEATURE_FLAG = "community" as const;

export type CommunityEventsTabMode = "deep_link" | "luma";

export interface BeehiivCommunityConfig {
  /** Beehiiv publication id (pub_…). Falls back to BEEHIIV_PUBLICATION_ID env. */
  publicationId: string | null;
  /** Public community URL (e.g. https://news.example.com/community). */
  communityUrl: string | null;
  /** When true, confirmed registrations enqueue a community invite. */
  inviteOnRegistration: boolean;
  /** Optional Beehiiv segment id for invite source. */
  segmentId: string | null;
  /** Default / announcements channel id for broadcast posts. */
  channelId: string | null;
  /** Base URL or path for per-session discuss threads. */
  sessionDiscussBaseUrl: string | null;
  /**
   * Events tab strategy for the Beehiiv Community Events embed.
   * deep_link (default): our site stays canonical; community links back here.
   * luma: organizer supplies a Luma calendar URL for the community Events tab.
   */
  eventsTabMode: CommunityEventsTabMode;
  /** Luma calendar URL when eventsTabMode is luma. */
  lumaCalendarUrl: string | null;
  /** Code of Conduct URL linked in community onboarding message. */
  codeOfConductUrl: string | null;
}

export const EMPTY_BEEHIIV_COMMUNITY_CONFIG: BeehiivCommunityConfig = {
  publicationId: null,
  communityUrl: null,
  inviteOnRegistration: false,
  segmentId: null,
  channelId: null,
  sessionDiscussBaseUrl: null,
  eventsTabMode: "deep_link",
  lumaCalendarUrl: null,
  codeOfConductUrl: null,
};

function truthyString(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "on";
}

function nullIfEmpty(value: string | undefined): string | null {
  const t = value?.trim() ?? "";
  return t || null;
}

function parseEventsTabMode(raw: string | undefined): CommunityEventsTabMode {
  const v = raw?.trim().toLowerCase();
  if (v === "luma") return "luma";
  return "deep_link";
}

/**
 * Parse EventIntegration.config (or a plain map) into a typed community config.
 * Tolerant of missing/partial maps — safe defaults.
 */
export function parseBeehiivCommunityConfig(
  raw: unknown,
): BeehiivCommunityConfig {
  const map = parseStoredIntegrationConfig(raw);
  return {
    publicationId: nullIfEmpty(map.publicationId),
    communityUrl: nullIfEmpty(map.communityUrl),
    inviteOnRegistration: truthyString(map.inviteOnRegistration),
    segmentId: nullIfEmpty(map.segmentId),
    channelId: nullIfEmpty(map.channelId),
    sessionDiscussBaseUrl: nullIfEmpty(map.sessionDiscussBaseUrl),
    eventsTabMode: parseEventsTabMode(map.eventsTabMode),
    lumaCalendarUrl: nullIfEmpty(map.lumaCalendarUrl),
    codeOfConductUrl: nullIfEmpty(map.codeOfConductUrl),
  };
}

/**
 * Serialize a partial community config update to the string map that
 * EventIntegration.config stores. Booleans become "true"/"false".
 */
export function serializeBeehiivCommunityConfig(
  config: Partial<BeehiivCommunityConfig>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (config.publicationId != null) {
    const v = config.publicationId.trim();
    if (v) out.publicationId = v;
  }
  if (config.communityUrl != null) {
    const v = config.communityUrl.trim();
    if (v) out.communityUrl = v;
  }
  if (config.inviteOnRegistration != null) {
    out.inviteOnRegistration = config.inviteOnRegistration ? "true" : "false";
  }
  if (config.segmentId != null) {
    const v = config.segmentId.trim();
    if (v) out.segmentId = v;
  }
  if (config.channelId != null) {
    const v = config.channelId.trim();
    if (v) out.channelId = v;
  }
  if (config.sessionDiscussBaseUrl != null) {
    const v = config.sessionDiscussBaseUrl.trim();
    if (v) out.sessionDiscussBaseUrl = v;
  }
  if (config.eventsTabMode != null) {
    out.eventsTabMode = config.eventsTabMode;
  }
  if (config.lumaCalendarUrl != null) {
    const v = config.lumaCalendarUrl.trim();
    if (v) out.lumaCalendarUrl = v;
  }
  if (config.codeOfConductUrl != null) {
    const v = config.codeOfConductUrl.trim();
    if (v) out.codeOfConductUrl = v;
  }
  // Run through the shared sanitizer so secret keys never slip in.
  return sanitizeIntegrationConfig(BEEHIIV_COMMUNITY_INTEGRATION_ID, out)
    .config;
}

/**
 * Resolve publication id: per-event config wins, then deployment env.
 */
export function resolveCommunityPublicationId(
  config: Pick<BeehiivCommunityConfig, "publicationId">,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return (
    config.publicationId?.trim() ||
    env.BEEHIIV_PUBLICATION_ID?.trim() ||
    null
  );
}

/**
 * Build a "Discuss in the community" URL for a session.
 * Prefer sessionDiscussBaseUrl + session id; else communityUrl.
 */
export function buildSessionDiscussUrl(options: {
  config: BeehiivCommunityConfig;
  sessionId: string;
  sessionTitle?: string | null;
}): string | null {
  const base =
    options.config.sessionDiscussBaseUrl?.trim() ||
    options.config.communityUrl?.trim() ||
    "";
  if (!base) return null;

  try {
    const url = new URL(base);
    // If base looks like a path-only discuss root, append session id as query.
    if (!url.searchParams.has("session") && !url.pathname.includes(options.sessionId)) {
      url.searchParams.set("session", options.sessionId);
    }
    if (options.sessionTitle?.trim() && !url.searchParams.has("title")) {
      url.searchParams.set("title", options.sessionTitle.trim().slice(0, 120));
    }
    return url.toString();
  } catch {
    // Relative or non-URL base — append as query string best-effort.
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}session=${encodeURIComponent(options.sessionId)}`;
  }
}

export type EventIntegrationCommunityRow = {
  enabled: boolean;
  config: unknown;
};

/**
 * Load typed community config from an EventIntegration row (or null).
 * Disabled / missing rows yield empty defaults with enabled=false.
 */
export function communityConfigFromIntegration(
  row: EventIntegrationCommunityRow | null | undefined,
): { enabled: boolean; config: BeehiivCommunityConfig } {
  if (!row) {
    return { enabled: false, config: { ...EMPTY_BEEHIIV_COMMUNITY_CONFIG } };
  }
  return {
    enabled: row.enabled === true,
    config: parseBeehiivCommunityConfig(row.config),
  };
}
