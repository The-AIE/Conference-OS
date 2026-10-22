/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { apiKey: { findUnique: db.findUnique } } }));

import { whoami } from "@/lib/mcp-tools/handlers";
import { authorizeToolCall, type McpAuthContext } from "@/lib/mcp-acl";
import { BY_NAME, toolsForRole } from "@/lib/mcp-tools/registry";

const apiCtx: McpAuthContext = {
  keyId: "key_1",
  eventId: null,
  scopes: ["mcp"],
  role: "event_admin",
};

describe("whoami", () => {
  beforeEach(() => {
    db.findUnique.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
  });

  it("reports an OAuth sign-in's expiry and time remaining", async () => {
    db.findUnique.mockResolvedValue({
      name: "MCP OAuth · mcp_oauth_abc",
      createdAt: new Date("2026-10-22T09:00:00Z"),
      expiresAt: new Date("2026-10-22T15:30:00Z"),
    });
    const out = (await whoami({}, apiCtx)) as Record<string, unknown>;
    expect(out).toMatchObject({
      principal: "API_KEY",
      role: "event_admin",
      keyId: "key_1",
      expiresAt: "2026-10-22T15:30:00.000Z",
      secondsRemaining: 3.5 * 3600,
    });
  });

  it("says so when a key never expires", async () => {
    db.findUnique.mockResolvedValue({
      name: "ci",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      expiresAt: null,
    });
    const out = (await whoami({}, apiCtx)) as Record<string, unknown>;
    expect(out).toMatchObject({
      expiresAt: null,
      secondsRemaining: null,
      note: "This key does not expire.",
    });
  });

  it("floors time remaining at zero for an already-expired key", async () => {
    db.findUnique.mockResolvedValue({
      name: "old",
      createdAt: new Date("2026-10-20T00:00:00Z"),
      expiresAt: new Date("2026-10-21T00:00:00Z"),
    });
    const out = (await whoami({}, apiCtx)) as Record<string, unknown>;
    expect(out.secondsRemaining).toBe(0);
  });

  it("reports a Clerk session without touching the database", async () => {
    const out = (await whoami(
      {},
      { ...apiCtx, keyId: "user_9", principalType: "CLERK", clerkUserId: "user_9" }
    )) as Record<string, unknown>;
    expect(db.findUnique).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      principal: "CLERK",
      userId: "user_9",
      expiresAt: null,
    });
  });

  it("never returns key material", async () => {
    db.findUnique.mockResolvedValue({
      name: "k",
      createdAt: new Date("2026-10-22T00:00:00Z"),
      expiresAt: null,
    });
    const json = JSON.stringify(await whoami({}, apiCtx));
    expect(json).not.toMatch(/keyHash|keyPrefix|cos_/);
  });
});

describe("whoami access", () => {
  it("is a read-tier tool every principal can call with no event argument", () => {
    expect(BY_NAME.get("whoami")?.tier).toBe("read");
    // Even the lowest role sees it in tools/list.
    expect(toolsForRole("speaker_admin").map((t) => t.name)).toContain("whoami");
    for (const ctx of [
      apiCtx,
      { ...apiCtx, role: "speaker_admin" as const, eventId: "evt_1" },
      { ...apiCtx, role: "event_admin" as const, principalType: "CLERK" as const },
    ]) {
      expect(authorizeToolCall("read", ctx, null).ok).toBe(true);
    }
  });
});
