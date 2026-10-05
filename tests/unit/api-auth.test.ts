/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const OTHER_TOKEN = `cos_${"b".repeat(48)}`;
const OTHER_PREFIX = OTHER_TOKEN.slice(0, 12);
const FROZEN_MS = Date.parse("2026-09-16T12:00:00.000Z");

type ApiKeyRow = {
  id: string;
  eventId: string | null;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  mcpRole: string | null;
  isActive: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
};

function hashFor(token: string): string {
  return `hash:${token}`;
}

function requestWithToken(
  token: string,
  ip = "203.0.113.88"
): NextRequest {
  return new NextRequest("http://localhost/api/v1/events", {
    headers: {
      authorization: `Bearer ${token}`,
      "x-forwarded-for": ip,
    },
  });
}

function apiKeyRow(overrides: Partial<ApiKeyRow> = {}): ApiKeyRow {
  return {
    id: "key-1",
    eventId: "event-1",
    keyPrefix: KEY_PREFIX,
    keyHash: hashFor(VALID_TOKEN),
    scopes: ["events:read"],
    mcpRole: "event_admin",
    isActive: true,
    expiresAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function createApiKeyStore(seed: ApiKeyRow[]) {
  const table: ApiKeyRow[] = seed.map((row) => ({ ...row }));

  const findMany = async (args: {
    where?: {
      keyPrefix?: string;
      isActive?: boolean;
      OR?: Array<{ expiresAt: null | { gt: Date } }>;
    };
    select?: Record<string, boolean>;
  } = {}) => {
    const where = args.where ?? {};
    const matched = table.filter((row) => {
      if (
        where.keyPrefix !== undefined &&
        row.keyPrefix !== where.keyPrefix
      ) {
        return false;
      }
      if (where.isActive !== undefined && row.isActive !== where.isActive) {
        return false;
      }
      if (where.OR) {
        const ok = where.OR.some((clause) => {
          if (clause.expiresAt === null) return row.expiresAt === null;
          if (clause.expiresAt && "gt" in clause.expiresAt) {
            return (
              row.expiresAt instanceof Date &&
              row.expiresAt.getTime() > clause.expiresAt.gt.getTime()
            );
          }
          return false;
        });
        if (!ok) return false;
      }
      return true;
    });
    if (!args.select) return matched.map((row) => ({ ...row }));
    return matched.map((row) => {
      const picked: Record<string, unknown> = {};
      for (const [key, on] of Object.entries(args.select ?? {})) {
        if (on) picked[key] = row[key as keyof ApiKeyRow];
      }
      return picked;
    });
  };

  const update = async (args: {
    where: { id: string };
    data: Partial<ApiKeyRow>;
  }) => {
    const idx = table.findIndex((row) => row.id === args.where.id);
    if (idx < 0) throw new Error("not found");
    table[idx] = { ...table[idx], ...args.data };
    return { ...table[idx] };
  };

  return { table, findMany, update };
}

function bindStore(store: ReturnType<typeof createApiKeyStore>) {
  mocks.findMany.mockImplementation(store.findMany);
  mocks.update.mockImplementation(store.update);
  mocks.compare.mockImplementation(
    async (token: string, hash: string) => hash === hashFor(token)
  );
  return store;
}

const PREFIX_LOOKUP = {
  where: {
    keyPrefix: KEY_PREFIX,
    isActive: true,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(FROZEN_MS) } }],
  },
  select: {
    id: true,
    eventId: true,
    keyHash: true,
    scopes: true,
    mcpRole: true,
  },
};

async function responseDetails(result: unknown) {
  expect(result).toBeInstanceOf(NextResponse);
  const response = result as NextResponse;
  return {
    status: response.status,
    body: await response.json(),
  };
}

function unrestrictedLookups() {
  return mocks.findMany.mock.calls.filter((call) => {
    const arg = call[0] as { where?: { keyPrefix?: string } } | undefined;
    return !arg?.where?.keyPrefix;
  });
}

describe("validateApiKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: FROZEN_MS });
    mocks.findMany.mockResolvedValue([]);
    mocks.update.mockResolvedValue({});
    mocks.compare.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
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

  it("rejects a correctly sized token containing a nonhex character before database or bcrypt work", async () => {
    const token = `cos_${"a".repeat(47)}g`;
    expect(token).toHaveLength(52);
    const result = await validateApiKey(
      requestWithToken(token),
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
    const store = bindStore(
      createApiKeyStore([
        apiKeyRow({ keyHash: "hash-1" }),
        apiKeyRow({
          id: "other-prefix",
          keyPrefix: OTHER_PREFIX,
          keyHash: hashFor(OTHER_TOKEN),
          scopes: ["events:write"],
        }),
      ])
    );
    mocks.compare.mockResolvedValue(false);

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(401);
    expect(body.error).toBe("Invalid API key");
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany).toHaveBeenCalledWith(PREFIX_LOOKUP);
    expect(unrestrictedLookups()).toHaveLength(0);
    expect(mocks.compare).toHaveBeenCalledTimes(1);
    expect(mocks.compare).toHaveBeenCalledWith(VALID_TOKEN, "hash-1");
    expect(mocks.compare).not.toHaveBeenCalledWith(
      VALID_TOKEN,
      hashFor(OTHER_TOKEN)
    );
    expect(mocks.update).not.toHaveBeenCalled();
    expect(store.table.find((row) => row.id === "key-1")?.lastUsedAt).toBeNull();
  });

  it("rejects expired or absent candidates without bcrypt work", async () => {
    const store = bindStore(
      createApiKeyStore([
        apiKeyRow({
          id: "expired",
          expiresAt: new Date(FROZEN_MS - 1),
        }),
        apiKeyRow({
          id: "expires-exactly-now",
          expiresAt: new Date(FROZEN_MS),
        }),
        apiKeyRow({
          id: "inactive",
          isActive: false,
          expiresAt: new Date(FROZEN_MS + 60_000),
        }),
      ])
    );

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(401);
    expect(body.error).toBe("Invalid API key");
    expect(mocks.findMany).toHaveBeenCalledWith(PREFIX_LOOKUP);
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(store.table.every((row) => row.lastUsedAt === null)).toBe(true);
  });

  it("rejects inactive keys and keys expiring at or before now, and accepts expiry one millisecond after now", async () => {
    bindStore(
      createApiKeyStore([
        apiKeyRow({
          id: "eligible",
          expiresAt: new Date(FROZEN_MS + 1),
        }),
      ])
    );

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );

    expect(result).toEqual({
      keyId: "eligible",
      eventId: "event-1",
      scopes: ["events:read"],
      mcpRole: "event_admin",
    });
    expect(mocks.compare).toHaveBeenCalledTimes(1);
  });

  it("checks a prefix collision set until the matching hash is found", async () => {
    bindStore(
      createApiKeyStore([
        apiKeyRow({ id: "collision", keyHash: "collision-hash" }),
        apiKeyRow({
          id: "matching-key",
          eventId: "event-2",
          keyHash: hashFor(VALID_TOKEN),
          scopes: ["events:read", "mcp"],
          mcpRole: "cos_admin",
        }),
        apiKeyRow({ id: "after-match", keyHash: "after-hash" }),
      ])
    );
    mocks.compare
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);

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
      hashFor(VALID_TOKEN)
    );
    expect(mocks.compare).not.toHaveBeenCalledWith(VALID_TOKEN, "after-hash");
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "matching-key" },
      data: { lastUsedAt: new Date(FROZEN_MS) },
    });
  });

  it("returns the existing auth result and records valid key use", async () => {
    const store = bindStore(createApiKeyStore([apiKeyRow()]));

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
      data: { lastUsedAt: new Date(FROZEN_MS) },
    });
    expect(store.table[0]?.lastUsedAt).toEqual(new Date(FROZEN_MS));
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty("data.token");
  });

  it("denies a missing scope without recording key use", async () => {
    const store = bindStore(
      createApiKeyStore([apiKeyRow({ scopes: ["events:read"] })])
    );

    const result = await validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:write"
    );
    const { status, body } = await responseDetails(result);

    expect(status).toBe(403);
    expect(body.error).toBe("Missing required scope: events:write");
    expect(mocks.compare).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(store.table[0]?.lastUsedAt).toBeNull();
  });

  it("maps null, missing, and unknown MCP roles to mcpRole null", async () => {
    for (const mcpRole of [null, undefined, "not_a_role"] as const) {
      vi.clearAllMocks();
      bindStore(createApiKeyStore([apiKeyRow({ mcpRole: mcpRole as never })]));

      const result = await validateApiKey(
        requestWithToken(VALID_TOKEN),
        "events:read"
      );

      expect(result).toEqual({
        keyId: "key-1",
        eventId: "event-1",
        scopes: ["events:read"],
        mcpRole: null,
      });
    }
  });

  it("never returns successful authorization after apiKey.update rejects", async () => {
    vi.useRealTimers();
    bindStore(createApiKeyStore([apiKeyRow()]));
    let rejectUpdate!: (error: Error) => void;
    mocks.update.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectUpdate = reject;
        })
    );

    let settled: "fulfilled" | "rejected" | "pending" = "pending";
    const pending = validateApiKey(
      requestWithToken(VALID_TOKEN),
      "events:read"
    );
    const tracked = pending.then(
      (value) => {
        settled = "fulfilled";
        return value;
      },
      (error: unknown) => {
        settled = "rejected";
        throw error;
      }
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe("pending");

    rejectUpdate(new Error("lastUsedAt write failed"));
    await expect(tracked).rejects.toThrow("lastUsedAt write failed");
    expect(settled).toBe("rejected");
  });

  it("replaces ordinary denial with the limiter response after the failure budget is exhausted", async () => {
    vi.resetModules();
    vi.stubEnv("RATE_LIMIT_DISABLED", "false");
    const { validateApiKey: validateWithLimiter } = await import("@/lib/api-auth");
    const { _resetRateLimitForTests } = await import("@/lib/rate-limit");
    _resetRateLimitForTests();
    bindStore(createApiKeyStore([]));
    mocks.compare.mockResolvedValue(false);
    const req = () => requestWithToken(VALID_TOKEN, "198.51.100.9");
    for (let i = 0; i < 20; i += 1) {
      const prior = await responseDetails(await validateWithLimiter(req(), "events:read"));
      expect(prior.status).toBe(401);
      expect(prior.body.error).toBe("Invalid API key");
    }
    const limited = await responseDetails(await validateWithLimiter(req(), "events:read"));
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("Too many authentication failures. Try again later.");
    expect(mocks.update).not.toHaveBeenCalled();
    _resetRateLimitForTests();
  });
});

