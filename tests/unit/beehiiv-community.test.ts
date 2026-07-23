/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  BEEHIIV_COMMUNITY_API_CAPABILITIES,
  BeehiivCommunityClient,
  createBeehiivCommunityClient,
  getBeehiivCommunityEnvStatus,
  isBeehiivCommunityConfigured,
  isBeehiivCommunityOperationSupported,
  type BeehiivCommunityClientOptions,
  type BeehiivCommunityOperation,
} from "@/lib/esp/beehiiv-community";

const SECRET_KEY = "bh_secret_test_key_do_not_leak";
const PUBLICATION_ID = "pub_test_community";

const CONFIGURED_ENV = {
  BEEHIIV_API_KEY: SECRET_KEY,
  BEEHIIV_PUBLICATION_ID: PUBLICATION_ID,
};

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/bh_secret/i);
}

function enabled(
  operation: BeehiivCommunityOperation,
): BeehiivCommunityClientOptions["capabilities"] {
  return {
    [operation]: {
      ...BEEHIIV_COMMUNITY_API_CAPABILITIES[operation],
      supported: true,
    },
  };
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("Beehiiv Community capability documentation (#21)", () => {
  it("documents community ops and defaults them to unsupported", () => {
    const ops: BeehiivCommunityOperation[] = [
      "create_community_invite",
      "list_community_posts",
      "save_community_post",
      "list_community_channels",
      "update_community_member_roles",
    ];
    for (const op of ops) {
      expect(BEEHIIV_COMMUNITY_API_CAPABILITIES[op]).toBeDefined();
      expect(BEEHIIV_COMMUNITY_API_CAPABILITIES[op].supported).toBe(false);
      expect(BEEHIIV_COMMUNITY_API_CAPABILITIES[op].pathTemplate).toContain(
        "{publicationId}",
      );
      expect(isBeehiivCommunityOperationSupported(op)).toBe(false);
    }
  });
});

describe("env gating", () => {
  it("treats missing credentials as not configured (no-op gate)", () => {
    expect(isBeehiivCommunityConfigured({})).toBe(false);
    expect(getBeehiivCommunityEnvStatus({})).toBe("not_configured");
  });

  it("requires API key and a publication id", () => {
    expect(isBeehiivCommunityConfigured({ BEEHIIV_API_KEY: SECRET_KEY })).toBe(
      false,
    );
    expect(
      isBeehiivCommunityConfigured({
        BEEHIIV_PUBLICATION_ID: PUBLICATION_ID,
      }),
    ).toBe(false);
    expect(isBeehiivCommunityConfigured(CONFIGURED_ENV)).toBe(true);
    expect(
      isBeehiivCommunityConfigured(
        { BEEHIIV_API_KEY: SECRET_KEY },
        "pub_override",
      ),
    ).toBe(true);
    expect(getBeehiivCommunityEnvStatus(CONFIGURED_ENV)).toBe("connected");
  });

  it("never puts the API key into status outputs", () => {
    assertNoSecretLeak(getBeehiivCommunityEnvStatus(CONFIGURED_ENV));
    assertNoSecretLeak(isBeehiivCommunityConfigured(CONFIGURED_ENV));
  });
});

describe("BeehiivCommunityClient — not_configured (no network)", () => {
  it("returns not_configured for every method when env is empty", async () => {
    const fetchImpl = vi.fn();
    const client = createBeehiivCommunityClient({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const results = await Promise.all([
      client.createCommunityInvite({ email: "a@example.com" }),
      client.listCommunityPosts(),
      client.saveCommunityPost({ body: "Hello" }),
      client.listCommunityChannels(),
      client.updateCommunityMemberRoles({
        memberId: "m1",
        roles: ["moderator"],
      }),
    ]);

    for (const result of results) {
      expect(result.status).toBe("not_configured");
      if (result.status === "not_configured") {
        expect(result.message).toMatch(/BEEHIIV_API_KEY/i);
      }
      assertNoSecretLeak(result);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.getStatus()).toBe("not_configured");
  });
});

describe("BeehiivCommunityClient — not_supported (default capabilities)", () => {
  it("returns not_supported without calling fetch when credentials exist", async () => {
    const fetchImpl = vi.fn();
    const client = new BeehiivCommunityClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const invite = await client.createCommunityInvite({
      email: "a@example.com",
      segmentId: "seg_1",
      sendReminder: true,
    });
    expect(invite.status).toBe("not_supported");
    if (invite.status === "not_supported") {
      expect(invite.operation).toBe("create_community_invite");
    }
    assertNoSecretLeak(invite);

    const posts = await client.listCommunityPosts();
    expect(posts.status).toBe("not_supported");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("BeehiivCommunityClient — HTTP when capability enabled", () => {
  it("createCommunityInvite posts email + segment source", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: { id: "inv_1", email: "a@example.com", status: "pending" },
      }),
    );
    const client = createBeehiivCommunityClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: enabled("create_community_invite"),
    });

    const result = await client.createCommunityInvite({
      email: "A@Example.com",
      firstName: "Ada",
      segmentId: "seg_x",
      sendReminder: true,
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.inviteId).toBe("inv_1");
      expect(result.data.email).toBe("a@example.com");
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(`/publications/${PUBLICATION_ID}/community/invites`);
    expect(init.method).toBe("POST");
    const payload = JSON.parse(String(init.body));
    expect(payload.email).toBe("a@example.com");
    expect(payload.source).toBe("segment");
    expect(payload.segment_id).toBe("seg_x");
    expect(payload.send_reminder).toBe(true);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    assertNoSecretLeak(result);
  });

  it("saveCommunityPost and listCommunityPosts map DTOs", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: {
            id: "post_1",
            body: "Broadcast body",
            channel_id: "ch_1",
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [
            {
              id: "post_2",
              title: "Hi",
              body: "Latest",
              created_at: "2026-07-01T00:00:00Z",
            },
          ],
        }),
      );

    const client = createBeehiivCommunityClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: {
        ...enabled("save_community_post"),
        ...enabled("list_community_posts"),
      },
    });

    const saved = await client.saveCommunityPost({
      body: "Broadcast body",
      channelId: "ch_1",
      title: "Announcement",
    });
    expect(saved.status).toBe("ok");
    if (saved.status === "ok") {
      expect(saved.data.id).toBe("post_1");
      expect(saved.data.channelId).toBe("ch_1");
    }

    const listed = await client.listCommunityPosts({ limit: 5 });
    expect(listed.status).toBe("ok");
    if (listed.status === "ok") {
      expect(listed.data).toHaveLength(1);
      expect(listed.data[0].title).toBe("Hi");
    }
    assertNoSecretLeak(saved);
    assertNoSecretLeak(listed);
  });

  it("rejects empty email / body without network", async () => {
    const fetchImpl = vi.fn();
    const client = createBeehiivCommunityClient({
      env: CONFIGURED_ENV,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      capabilities: {
        ...enabled("create_community_invite"),
        ...enabled("save_community_post"),
      },
    });
    expect((await client.createCommunityInvite({ email: "  " })).status).toBe(
      "error",
    );
    expect((await client.saveCommunityPost({ body: "" })).status).toBe("error");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
