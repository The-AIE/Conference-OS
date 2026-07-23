/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public community surface data loader (#21).
 * Behind the `community` feature flag. Env-gated list_community_posts;
 * always can deep-link to communityUrl when configured.
 */

import { prisma } from "@/lib/db";
import {
  BEEHIIV_COMMUNITY_INTEGRATION_ID,
  buildSessionDiscussUrl,
  communityConfigFromIntegration,
  resolveCommunityPublicationId,
  type BeehiivCommunityConfig,
} from "@/lib/esp/beehiiv-community-config";
import {
  createBeehiivCommunityClient,
  type BeehiivCommunityPost,
} from "@/lib/esp/beehiiv-community";
import {
  COMMUNITY_FLAG,
  isFeatureEnabled,
} from "@/lib/event-features";

export type PublicCommunitySurface = {
  enabled: boolean;
  featureOn: boolean;
  integrationOn: boolean;
  config: BeehiivCommunityConfig;
  communityUrl: string | null;
  posts: Array<{
    id: string;
    title: string | null;
    body: string | null;
    authorName: string | null;
    createdAt: string | null;
    url: string | null;
  }>;
  postsStatus: "ok" | "skipped" | "error";
  postsMessage?: string;
  eventsTabMode: BeehiivCommunityConfig["eventsTabMode"];
  lumaCalendarUrl: string | null;
};

function mapPosts(posts: BeehiivCommunityPost[]) {
  return posts.map((p) => ({
    id: p.id,
    title: p.title ?? null,
    body: p.body ?? null,
    authorName: p.authorName ?? null,
    createdAt: p.createdAt ?? null,
    url: p.url ?? null,
  }));
}

/**
 * Load community surface for an event slug. Returns null when event missing.
 * When feature flag or integration is off, enabled=false (caller may 404).
 */
export async function loadPublicCommunitySurface(
  eventSlug: string,
  options: { postLimit?: number } = {},
): Promise<PublicCommunitySurface | null> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      slug: true,
      features: true,
      websiteUrl: true,
    },
  });
  if (!event) return null;

  const featureOn = isFeatureEnabled(event, COMMUNITY_FLAG);
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId: event.id,
        integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
      },
    },
    select: { enabled: true, config: true },
  });
  const { enabled: integrationOn, config } =
    communityConfigFromIntegration(row);

  const communityUrl =
    config.communityUrl?.trim() ||
    (event.websiteUrl?.trim()
      ? `${event.websiteUrl.replace(/\/$/, "")}/community`
      : null);

  const base: PublicCommunitySurface = {
    enabled: featureOn && integrationOn,
    featureOn,
    integrationOn,
    config,
    communityUrl,
    posts: [],
    postsStatus: "skipped",
    eventsTabMode: config.eventsTabMode,
    lumaCalendarUrl: config.lumaCalendarUrl,
  };

  if (!base.enabled) {
    return base;
  }

  const publicationId = resolveCommunityPublicationId(config);
  const client = createBeehiivCommunityClient({ publicationId });

  if (client.getStatus() === "not_configured") {
    return {
      ...base,
      postsStatus: "skipped",
      postsMessage: "Beehiiv API not configured — showing community link only",
    };
  }

  const listed = await client.listCommunityPosts({
    channelId: config.channelId,
    limit: options.postLimit ?? 10,
  });

  if (listed.status === "ok") {
    return {
      ...base,
      posts: mapPosts(listed.data),
      postsStatus: "ok",
    };
  }

  if (listed.status === "not_supported" || listed.status === "not_configured") {
    return {
      ...base,
      postsStatus: "skipped",
      postsMessage: listed.message,
    };
  }

  return {
    ...base,
    postsStatus: "error",
    postsMessage: listed.message,
  };
}

/**
 * Resolve discuss URL for a session when community is enabled for the event.
 */
export async function loadSessionDiscussLink(input: {
  eventId: string;
  eventFeatures: unknown;
  sessionId: string;
  sessionTitle?: string | null;
}): Promise<string | null> {
  if (!isFeatureEnabled({ features: input.eventFeatures }, COMMUNITY_FLAG)) {
    return null;
  }
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId: input.eventId,
        integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
      },
    },
    select: { enabled: true, config: true },
  });
  const { enabled, config } = communityConfigFromIntegration(row);
  if (!enabled) return null;
  return buildSessionDiscussUrl({
    config,
    sessionId: input.sessionId,
    sessionTitle: input.sessionTitle,
  });
}

/**
 * Community URL for onboarding checklist (prefer EventIntegration config).
 */
export async function loadCommunityUrlForEvent(
  eventId: string,
  fallback?: string | null,
): Promise<string | null> {
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
      },
    },
    select: { enabled: true, config: true },
  });
  const { enabled, config } = communityConfigFromIntegration(row);
  if (enabled && config.communityUrl?.trim()) {
    return config.communityUrl.trim();
  }
  return fallback?.trim() || null;
}
