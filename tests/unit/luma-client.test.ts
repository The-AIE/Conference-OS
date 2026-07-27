/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  LUMA_API_BASE,
  LUMA_API_KEY_ENV,
  LUMA_CALENDAR_RATE_LIMIT_PER_MINUTE,
  LUMA_INTEGRATION_ID,
  LumaClient,
  computeBackoffMs,
  createLumaClient,
  getLumaEnvStatus,
  isLumaConfigured,
  parseLumaEventConfig,
  parseRetryAfterMs,
  type LumaClientOptions,
} from "@/lib/luma";

const SECRET_KEY = "luma_secret_test_key_do_not_leak_abc123";

const CONFIGURED_ENV = {
  [LUMA_API_KEY_ENV]: SECRET_KEY,
};

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/luma_secret/i);
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name: string) {
        const key = Object.keys(headers).find(
          (k) => k.toLowerCase() === name.toLowerCase(),
        );
        return key ? headers[key] : null;
      },
    },
    json: async () => body,
  } as unknown as Response;
}

function clientWithFetch(
  fetchImpl: LumaClientOptions["fetchImpl"],
  extras: Omit<LumaClientOptions, "fetchImpl" | "env"> = {},
) {
  return createLumaClient({
    env: CONFIGURED_ENV,
    fetchImpl,
    sleepImpl: async () => {},
    ...extras,
  });
}

describe("Luma constants / env gating (#781)", () => {
  it("documents the calendar rate limit and integration id", () => {
    expect(LUMA_CALENDAR_RATE_LIMIT_PER_MINUTE).toBe(200);
    expect(LUMA_INTEGRATION_ID).toBe("luma");
    expect(LUMA_API_BASE).toBe("https://public-api.luma.com");
  });

  it("treats missing or placeholder keys as not configured", () => {
    expect(isLumaConfigured({})).toBe(false);
    expect(getLumaEnvStatus({})).toBe("not_configured");
    expect(isLumaConfigured({ LUMA_API_KEY: "  " })).toBe(false);
    expect(
      isLumaConfigured({ LUMA_API_KEY: "replace-me" }),
    ).toBe(false);
    expect(isLumaConfigured(CONFIGURED_ENV)).toBe(true);
    expect(getLumaEnvStatus(CONFIGURED_ENV)).toBe("connected");
  });

  it("never puts the API key into status outputs", () => {
    assertNoSecretLeak(getLumaEnvStatus(CONFIGURED_ENV));
    assertNoSecretLeak(isLumaConfigured(CONFIGURED_ENV));
  });

  it("parses non-secret per-event config only", () => {
    expect(parseLumaEventConfig(undefined)).toEqual({
      lumaEventId: null,
      lumaCalendarId: null,
    });
    expect(
      parseLumaEventConfig({
        lumaEventId: "  evt-abc  ",
        lumaCalendarId: "cal-1",
        notes: "ignored",
      }),
    ).toEqual({ lumaEventId: "evt-abc", lumaCalendarId: "cal-1" });
  });
});

describe("backoff helpers", () => {
  it("parses Retry-After seconds and HTTP-date", () => {
    expect(parseRetryAfterMs("2")).toBe(2000);
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs("")).toBeNull();

    const now = Date.parse("2026-07-27T12:00:00.000Z");
    const later = "Mon, 27 Jul 2026 12:00:05 GMT";
    expect(parseRetryAfterMs(later, now)).toBe(5000);
  });

  it("computes exponential backoff with jitter bounds", () => {
    const low = computeBackoffMs(0, { baseMs: 1000, maxMs: 60_000, jitter: 0 });
    const high = computeBackoffMs(0, {
      baseMs: 1000,
      maxMs: 60_000,
      jitter: 1,
    });
    expect(low).toBe(500);
    expect(high).toBe(1500);

    const capped = computeBackoffMs(20, {
      baseMs: 1000,
      maxMs: 60_000,
      jitter: 1,
    });
    expect(capped).toBeLessThanOrEqual(60_000);
  });
});

describe("LumaClient — not_configured (no network)", () => {
  it("returns not_configured without calling fetch", async () => {
    const fetchImpl = vi.fn();
    const client = createLumaClient({ env: {}, fetchImpl });
    const result = await client.getSelf();
    expect(result.status).toBe("not_configured");
    expect(fetchImpl).not.toHaveBeenCalled();
    assertNoSecretLeak(result);
  });
});

describe("LumaClient — happy path reads", () => {
  it("authenticates with x-luma-api-key and never returns the key", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(`${LUMA_API_BASE}/v1/users/get-self`);
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-luma-api-key"]).toBe(SECRET_KEY);
      return jsonResponse(200, {
        id: "usr_1",
        name: "Host",
        email: "host@example.com",
        first_name: "Ho",
        last_name: "St",
        avatar_url: "https://example.com/a.png",
      });
    });

    const result = await clientWithFetch(fetchImpl).getSelf();
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.id).toBe("usr_1");
      expect(result.data.email).toBe("host@example.com");
    }
    assertNoSecretLeak(result);
  });

  it("maps getEvent and listTicketTypes", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("/v1/events/get")) {
        return jsonResponse(200, {
          id: "evt-1",
          name: "Summit",
          url: "https://lu.ma/x",
          start_at: "2027-01-01T00:00:00.000Z",
          end_at: "2027-01-02T00:00:00.000Z",
          timezone: "America/New_York",
          calendar_id: "cal-1",
          visibility: "public",
        });
      }
      if (url.includes("/v1/events/ticket-types/list")) {
        return jsonResponse(200, {
          entries: [
            {
              id: "tt-1",
              name: "GA",
              cents: 29900,
              currency: "usd",
              is_hidden: false,
            },
          ],
        });
      }
      throw new Error(`unexpected url ${url}`);
    });

    const client = clientWithFetch(fetchImpl);
    const event = await client.getEvent("evt-1");
    expect(event.status).toBe("ok");
    if (event.status === "ok") {
      expect(event.data.name).toBe("Summit");
      expect(event.data.calendarId).toBe("cal-1");
    }

    const types = await client.listTicketTypes("evt-1");
    expect(types.status).toBe("ok");
    if (types.status === "ok") {
      expect(types.data).toHaveLength(1);
      expect(types.data[0].id).toBe("tt-1");
      expect(types.data[0].price).toBe(29900);
    }
  });
});

describe("LumaClient — pagination", () => {
  it("follows next_cursor across guest list pages", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      if (!url.includes("pagination_cursor")) {
        return jsonResponse(200, {
          entries: [
            {
              id: "gst-1",
              user_email: "a@example.com",
              user_name: "A",
              approval_status: "approved",
              registered_at: "2026-01-01T00:00:00.000Z",
            },
          ],
          has_more: true,
          next_cursor: "cursor-page-2",
        });
      }
      expect(url).toContain("pagination_cursor=cursor-page-2");
      return jsonResponse(200, {
        entries: [
          {
            id: "gst-2",
            user_email: "b@example.com",
            approval_status: "approved",
          },
        ],
        has_more: false,
        next_cursor: null,
      });
    });

    const result = await clientWithFetch(fetchImpl).listAllGuests("evt-99", {
      paginationLimit: 1,
    });

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.map((g) => g.id)).toEqual(["gst-1", "gst-2"]);
      expect(result.data[0].email).toBe("a@example.com");
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(calls[0]).toContain("event_id=evt-99");
    expect(calls[0]).toContain("pagination_limit=1");
    assertNoSecretLeak(result);
  });

  it("paginates calendar events via listAllEvents", async () => {
    let page = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      page += 1;
      if (page === 1) {
        expect(url).not.toContain("pagination_cursor");
        return jsonResponse(200, {
          entries: [{ event: { id: "evt-a", name: "A" } }],
          has_more: true,
          next_cursor: "c2",
        });
      }
      expect(url).toContain("pagination_cursor=c2");
      return jsonResponse(200, {
        entries: [{ id: "evt-b", name: "B" }],
        has_more: false,
      });
    });

    const result = await clientWithFetch(fetchImpl).listAllEvents({
      paginationLimit: 10,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.map((e) => e.id)).toEqual(["evt-a", "evt-b"]);
    }
  });

  it("stops at maxPages even when has_more remains true", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        entries: [{ id: "gst-x", user_email: "x@example.com" }],
        has_more: true,
        next_cursor: "keep-going",
      }),
    );

    const result = await clientWithFetch(fetchImpl).listAllGuests("evt-1", {
      maxPages: 2,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toHaveLength(2);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("LumaClient — 429 backoff", () => {
  it("backs off on 429 using Retry-After then succeeds", async () => {
    const sleeps: number[] = [];
    let attempt = 0;
    const fetchImpl = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse(429, { error: "rate limited" }, { "Retry-After": "1" });
      }
      return jsonResponse(200, {
        id: "usr_ok",
        name: "Ok",
        email: "ok@example.com",
      });
    });

    const client = createLumaClient({
      env: CONFIGURED_ENV,
      fetchImpl,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    });

    const result = await client.getSelf();
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.id).toBe("usr_ok");
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
    assertNoSecretLeak(result);
  });

  it("uses exponential backoff when Retry-After is absent and marks rateLimited after exhaustion", async () => {
    const sleeps: number[] = [];
    const fetchImpl = vi.fn(async () =>
      jsonResponse(429, { error: "slow down" }),
    );

    const client = new LumaClient({
      env: CONFIGURED_ENV,
      fetchImpl,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      maxAttempts: 3,
      backoffBaseMs: 100,
      backoffMaxMs: 10_000,
    });

    const result = await client.listGuests("evt-1");
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.httpStatus).toBe(429);
      expect(result.rateLimited).toBe(true);
      expect(result.message).toMatch(/200 req\/min/i);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // Two sleeps between three attempts.
    expect(sleeps).toHaveLength(2);
    for (const ms of sleeps) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(10_000);
    }
    assertNoSecretLeak(result);
  });

  it("does not leak the API key on unauthorized responses", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(401, { message: `bad key ${SECRET_KEY}` }),
    );
    const result = await clientWithFetch(fetchImpl).getCalendar();
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.httpStatus).toBe(401);
      expect(result.message).toMatch(/unauthorized/i);
    }
    assertNoSecretLeak(result);
  });
});
