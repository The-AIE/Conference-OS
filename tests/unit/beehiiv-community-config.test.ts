/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  BEEHIIV_COMMUNITY_INTEGRATION_ID,
  buildSessionDiscussUrl,
  communityConfigFromIntegration,
  parseBeehiivCommunityConfig,
  resolveCommunityPublicationId,
  serializeBeehiivCommunityConfig,
} from "@/lib/esp/beehiiv-community-config";
import {
  getAllowlistedConfigKeys,
  isSecretLookingConfigKey,
  sanitizeIntegrationConfig,
} from "@/lib/integrations/config-fields";

describe("beehiiv community config (#21)", () => {
  it("uses the EventIntegration catalog key beehiiv_community", () => {
    expect(BEEHIIV_COMMUNITY_INTEGRATION_ID).toBe("beehiiv_community");
  });

  it("parses defaults from empty / invalid input", () => {
    expect(parseBeehiivCommunityConfig(null).inviteOnRegistration).toBe(false);
    expect(parseBeehiivCommunityConfig(undefined).eventsTabMode).toBe(
      "deep_link",
    );
    expect(parseBeehiivCommunityConfig("nope").communityUrl).toBeNull();
  });

  it("parses inviteOnRegistration truthy strings and eventsTabMode", () => {
    const cfg = parseBeehiivCommunityConfig({
      publicationId: " pub_abc ",
      communityUrl: "https://news.example.com/community",
      inviteOnRegistration: "true",
      eventsTabMode: "luma",
      lumaCalendarUrl: "https://lu.ma/demo",
      channelId: "ch_1",
      segmentId: "seg_1",
      sessionDiscussBaseUrl: "https://news.example.com/community",
      codeOfConductUrl: "https://example.com/coc",
    });
    expect(cfg.publicationId).toBe("pub_abc");
    expect(cfg.inviteOnRegistration).toBe(true);
    expect(cfg.eventsTabMode).toBe("luma");
    expect(cfg.lumaCalendarUrl).toBe("https://lu.ma/demo");
    expect(cfg.channelId).toBe("ch_1");
  });

  it("serializes booleans as strings and strips secrets via allowlist", () => {
    const serialized = serializeBeehiivCommunityConfig({
      inviteOnRegistration: true,
      publicationId: "pub_x",
      eventsTabMode: "deep_link",
    });
    expect(serialized.inviteOnRegistration).toBe("true");
    expect(serialized.publicationId).toBe("pub_x");

    const dirty = sanitizeIntegrationConfig("beehiiv_community", {
      publicationId: "pub_ok",
      apiKey: "bh_secret_should_die",
      BEEHIIV_API_KEY: "also_die",
      notes: "not allowlisted",
    });
    expect(dirty.config.publicationId).toBe("pub_ok");
    expect(dirty.config.apiKey).toBeUndefined();
    expect(dirty.rejectedKeys).toEqual(
      expect.arrayContaining(["apiKey", "BEEHIIV_API_KEY", "notes"]),
    );
  });

  it("allowlists expected community config keys", () => {
    const keys = getAllowlistedConfigKeys("beehiiv_community");
    expect(keys.has("communityUrl")).toBe(true);
    expect(keys.has("inviteOnRegistration")).toBe(true);
    expect(keys.has("channelId")).toBe(true);
    expect(isSecretLookingConfigKey("apiKey")).toBe(true);
  });

  it("resolves publication id from config then env", () => {
    expect(
      resolveCommunityPublicationId(
        { publicationId: "pub_cfg" },
        { BEEHIIV_PUBLICATION_ID: "pub_env" },
      ),
    ).toBe("pub_cfg");
    expect(
      resolveCommunityPublicationId(
        { publicationId: null },
        { BEEHIIV_PUBLICATION_ID: "pub_env" },
      ),
    ).toBe("pub_env");
    expect(
      resolveCommunityPublicationId({ publicationId: null }, {}),
    ).toBeNull();
  });

  it("builds session discuss URLs with session query", () => {
    const url = buildSessionDiscussUrl({
      config: parseBeehiivCommunityConfig({
        communityUrl: "https://news.example.com/community",
      }),
      sessionId: "sess_1",
      sessionTitle: "Keynote",
    });
    expect(url).toContain("session=sess_1");
    expect(url).toContain("title=Keynote");
    expect(
      buildSessionDiscussUrl({
        config: parseBeehiivCommunityConfig({}),
        sessionId: "x",
      }),
    ).toBeNull();
  });

  it("communityConfigFromIntegration respects enabled flag", () => {
    const disabled = communityConfigFromIntegration(null);
    expect(disabled.enabled).toBe(false);

    const enabled = communityConfigFromIntegration({
      enabled: true,
      config: { communityUrl: "https://c.example/community", inviteOnRegistration: "1" },
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.config.inviteOnRegistration).toBe(true);
    expect(enabled.config.communityUrl).toContain("c.example");
  });
});
