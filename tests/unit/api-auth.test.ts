/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  update: vi.fn(),
  compare: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    apiKey: {
      findMany: mocks.findMany,
      update: mocks.update,
    },
  },
}));

vi.mock("bcryptjs", () => ({
  default: {
    compare: mocks.compare,
  },
}));

import { validateApiKey } from "@/lib/api-auth";

const VALID_TOKEN = `cos_${"a".repeat(48)}`;
const KEY_PREFIX = VALID_TOKEN.slice(0, 12);

function requestWithToken(token: string): NextRequest {
  return new NextRequest("http://localhost/api/v1/events", {
    headers: { authorization: `Bearer ${token}` },
  });
}

function apiKey(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    eventId: "event-1",
    keyHash: "hash-1",
    scopes: ["events:read"],
    mcpRole: "event_admin",
    ...overrides,
  };
}

async function responseDetails(result: unknown) {
  expect(result).toBeInstanceOf(NextResponse);
  const response = result as NextResponse;
  return {
    status: response.status,
    body: await response.json(),
  };
}

describe("validateApiKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findMany.mockResolvedValue([]);
    mocks.update.mockResolvedValue({});
    mocks.compare.mockResolvedValue(false);
  });

  it("rejects a malformed token before database or bcrypt work", async () => {
    const result = await validateApiKey(
      requestWithToken("cos_not-a-generated-token"),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(401);
    expect(body.error).toBe("Invalid API key");
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects an invalid token after checking only its prefix candidates", async () => {
    mocks.findMany.mockResolvedValue([apiKey()]);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(401);
    expect(body.error).toBe("Invalid API key");
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        keyPrefix: KEY_PREFIX,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
      select: {
        id: true,
        eventId: true,
        keyHash: true,
        scopes: true,
        mcpRole: true,
      },
    });
    expect(mocks.compare).toHaveBeenCalledTimes(1);
    expect(mocks.compare).toHaveBeenCalledWith(VALID_TOKEN, "hash-1");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects expired or absent candidates without bcrypt work", async () => {
    mocks.findMany.mockResolvedValue([]);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(401);
    expect(body.error).toBe("Invalid API key");
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          keyPrefix: KEY_PREFIX,
          isActive: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
        }),
      })
    );
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("checks a prefix collision set until the matching hash is found", async () => {
    mocks.findMany.mockResolvedValue([
      apiKey({ id: "collision", keyHash: "collision-hash" }),
      apiKey({
        id: "matching-key",
        eventId: "event-2",
        keyHash: "matching-hash",
        scopes: ["events:read", "mcp"],
        mcpRole: "cos_admin",
      }),
    ]);
    mocks.compare.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );

    expect(result).toEqual({
      keyId: "matching-key",
      eventId: "event-2",
      scopes: ["events:read", "mcp"],
      mcpRole: "cos_admin",
    });
    expect(mocks.compare).toHaveBeenCalledTimes(2);
    expect(mocks.compare).toHaveBeenNthCalledWith(
      1,
      VALID_TOKEN,
      "collision-hash"
    );
    expect(mocks.compare).toHaveBeenNthCalledWith(
      2,
      VALID_TOKEN,
      "matching-hash"
    );
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "matching-key" },
      data: { lastUsedAt: expect.any(Date) },
    });
  });

  it("returns the existing auth result and records valid key use", async () => {
    mocks.findMany.mockResolvedValue([apiKey()]);
    mocks.compare.mockResolvedValue(true);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );

    expect(result).toEqual({
      keyId: "key-1",
      eventId: "event-1",
      scopes: ["events:read"],
      mcpRole: "event_admin",
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "key-1" },
      data: { lastUsedAt: expect.any(Date) },
    });
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty("data.token");
  });

  it("denies a missing scope without recording key use", async () => {
    mocks.findMany.mockResolvedValue([
      apiKey({ scopes: ["registrations:read"] }),
    ]);
    mocks.compare.mockResolvedValue(true);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(403);
    expect(body.error).toBe("Missing required scope: events:read");
    expect(mocks.compare).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
