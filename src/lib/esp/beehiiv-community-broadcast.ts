/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Post a conference broadcast into Beehiiv Community (#21).
 * Env-gated no-op when BEEHIIV_API_KEY unset or API not_supported.
 * Never throws — broadcast email/SMS must remain the primary path.
 */

import { prisma } from "@/lib/db";
import {
  BEEHIIV_COMMUNITY_INTEGRATION_ID,
  communityConfigFromIntegration,
  resolveCommunityPublicationId,
} from "@/lib/esp/beehiiv-community-config";
import {
  createBeehiivCommunityClient,
  type BeehiivCommunityClient,
  type BeehiivCommunityClientOptions,
} from "@/lib/esp/beehiiv-community";
import { detectDisallowedContent } from "@/lib/moderation";

export type CommunityBroadcastPostResult =
  | { status: "posted"; postId: string }
  | { status: "skipped"; reason: string; message?: string }
  | { status: "error"; message: string };

export async function postBroadcastToCommunity(input: {
  eventId: string;
  subject?: string | null;
  bodyText: string;
  clientFactory?: (
    options: BeehiivCommunityClientOptions,
  ) => BeehiivCommunityClient;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<CommunityBroadcastPostResult> {
  try {
    const bodyText = input.bodyText?.trim();
    if (!bodyText) {
      return { status: "skipped", reason: "empty_body" };
    }

    // Re-check moderation for the community path (defense in depth).
    if (detectDisallowedContent(bodyText).flagged) {
      return {
        status: "skipped",
        reason: "moderation",
        message: "Community post blocked by content moderation",
      };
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
    if (!enabled) {
      return { status: "skipped", reason: "integration_disabled" };
    }

    const env = input.env ?? process.env;
    const publicationId = resolveCommunityPublicationId(config, env);
    const clientFactory = input.clientFactory ?? createBeehiivCommunityClient;
    const client = clientFactory({ env, publicationId });

    if (client.getStatus() === "not_configured") {
      return {
        status: "skipped",
        reason: "not_configured",
        message: "BEEHIIV_API_KEY unset — community post no-op",
      };
    }

    const result = await client.saveCommunityPost({
      title: input.subject?.trim() || undefined,
      body: bodyText,
      channelId: config.channelId,
    });

    if (result.status === "not_configured") {
      return {
        status: "skipped",
        reason: "not_configured",
        message: result.message,
      };
    }
    if (result.status === "not_supported") {
      return {
        status: "skipped",
        reason: "not_supported",
        message: result.message,
      };
    }
    if (result.status === "error") {
      return { status: "error", message: result.message };
    }

    return { status: "posted", postId: result.data.id };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Failed to post broadcast to community",
    };
  }
}
