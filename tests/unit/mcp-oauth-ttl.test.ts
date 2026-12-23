/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findMany: vi.fn() }));
const users = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { apiKey: { findMany: db.findMany } } }));
vi.mock("@/lib/mcp-admin-users", () => ({
  lookupAccessAccountsByIds: users.lookup,
}));

import {
  MCP_OAUTH_ACCESS_TOKEN_TTL_MS,
  MCP_OAUTH_CODE_TTL_MS,
  formatDuration,
  formatTimeLeft,
  resolveAccessTokenTtlMs,
} from "@/lib/mcp-oauth-ttl";
import {
  MCP_OAUTH_KEY_NAME_PREFIX,
  connectionStatus,
  listMcpOAuthConnections,
} from "@/lib/mcp-oauth-connections";

describe("mcp oauth lifetimes", () => {
  it("keeps the documented defaults", () => {
    // #24: connector sign-ins default to a year; access is re-checked per call.
    expect(formatDuration(MCP_OAUTH_ACCESS_TOKEN_TTL_MS)).toBe("365 days");
    expect(formatDuration(MCP_OAUTH_CODE_TTL_MS)).toBe("10 minutes");
  });

  it("formats the largest whole unit with correct plurals", () => {
    expect(formatDuration(24 * 3600_000 * 7)).toBe("7 days");
    expect(formatDuration(24 * 3600_000)).toBe("24 hours");
    expect(formatDuration(3600_000)).toBe("1 hour");
    expect(formatDuration(60_000)).toBe("1 minute");
    expect(formatDuration(90_000)).toBe("90 seconds");
  });

  it("formats time left", () => {
    expect(formatTimeLeft(0)).toBe("expired");
    expect(formatTimeLeft(-5)).toBe("expired");
    expect(formatTimeLeft(30_000)).toBe("less than a minute left");
    expect(formatTimeLeft(42 * 60_000)).toBe("42 minutes left");
    expect(formatTimeLeft(3 * 3600_000 + 5 * 60_000)).toBe(
      "3 hours 5 minutes left"
    );
    expect(formatTimeLeft(2 * 24 * 3600_000)).toBe("2 days left");
  });
});

describe("access token lifetime override", () => {
  const H = 3600_000;

  it("falls back to the 365-day default when unset, blank or unparseable", () => {
    for (const raw of [undefined, "", "   ", "abc", "NaN", "Infinity", "0x10", "1e3", "1e309", "-5"]) {
      expect(resolveAccessTokenTtlMs(raw)).toBe(MCP_OAUTH_ACCESS_TOKEN_TTL_MS);
    }
  });

  it("honours a valid value in hours", () => {
    expect(resolveAccessTokenTtlMs("48")).toBe(48 * H);
    expect(resolveAccessTokenTtlMs("1.5")).toBe(1.5 * H);
  });

  it("clamps into 1h–8760h and never yields zero or no-expiry", () => {
    expect(resolveAccessTokenTtlMs("0")).toBe(1 * H);
    expect(resolveAccessTokenTtlMs("0.001")).toBe(1 * H);
    expect(resolveAccessTokenTtlMs("100000")).toBe(8760 * H);
  });
});

describe("mcp oauth connections", () => {
  const now = Date.parse("2026-10-22T12:00:00Z");

  beforeEach(() => {
    db.findMany.mockReset();
    users.lookup.mockReset();
  });

  it("classifies active, expired and revoked keys", () => {
    const future = new Date(now + 1000);
    const past = new Date(now - 1000);
    expect(connectionStatus({ isActive: true, expiresAt: future }, now)).toBe("active");
    expect(connectionStatus({ isActive: true, expiresAt: past }, now)).toBe("expired");
    expect(connectionStatus({ isActive: true, expiresAt: null }, now)).toBe("active");
    expect(connectionStatus({ isActive: false, expiresAt: future }, now)).toBe("revoked");
  });

  it("lists only OAuth-minted keys, newest first, with the person's name", async () => {
    db.findMany.mockResolvedValue([
      {
        id: "k1",
        name: `${MCP_OAUTH_KEY_NAME_PREFIX}mcp_oauth_abc`,
        createdBy: "user_1",
        createdAt: new Date(now - 3600_000),
        expiresAt: new Date(now + 3600_000),
        lastUsedAt: null,
        isActive: true,
      },
    ]);
    users.lookup.mockResolvedValue([
      { id: "user_1", firstName: "Alex", lastName: "Example", email: "m@example.com" },
    ]);

    const rows = await listMcpOAuthConnections(now);

    expect(db.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX } },
        orderBy: { createdAt: "desc" },
      })
    );
    expect(rows).toEqual([
      expect.objectContaining({
        clientId: "mcp_oauth_abc",
        person: "Alex Example",
        status: "active",
        timeLeftMs: 3600_000,
      }),
    ]);
  });

  it("still lists sign-ins when the Clerk lookup fails", async () => {
    db.findMany.mockResolvedValue([
      {
        id: "k1",
        name: `${MCP_OAUTH_KEY_NAME_PREFIX}c`,
        createdBy: "user_9",
        createdAt: new Date(now),
        expiresAt: null,
        lastUsedAt: null,
        isActive: false,
      },
    ]);
    users.lookup.mockRejectedValue(new Error("clerk down"));

    const rows = await listMcpOAuthConnections(now);

    expect(rows[0]).toMatchObject({ person: "user_9", status: "revoked" });
  });
});
