/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from "vitest";
import {
  EventbriteApiError,
  EventbriteClient,
  EventbriteRateLimitError,
  parseRateLimitResetSeconds,
  resolveEventbriteToken,
} from "../../src/lib/eventbrite";

describe("EventbriteClient", () => {
  it("rejects empty tokens", () => {
    expect(() => new EventbriteClient({ token: "  " })).toThrow(/token is required/);
  });

  it("lists attendees across pages using the injected fetch", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          attendees: [{ id: "1", profile: { email: "a@example.com" } }],
          pagination: {
            object_count: 2,
            page_number: 1,
            page_size: 1,
            page_count: 2,
            has_more_items: true,
          },
        }),
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          attendees: [{ id: "2", profile: { email: "b@example.com" } }],
          pagination: {
            object_count: 2,
            page_number: 2,
            page_size: 1,
            page_count: 2,
            has_more_items: false,
          },
        }),
        text: async () => "",
      });

    const client = new EventbriteClient({
      token: "test-token",
      fetchImpl,
      pageDelayMs: 0,
    });
    const attendees = await client.listEventAttendees("evt-1");
    expect(attendees.map((a) => a.id)).toEqual(["1", "2"]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const firstUrl = String(fetchImpl.mock.calls[0][0]);
    expect(firstUrl).toContain("/events/evt-1/attendees/");
    // page_size is not a valid parameter on this endpoint — EventBrite
    // returns 400 ARGUMENTS_ERROR if it's sent (confirmed live 2026-08-08).
    // Fixtures alone never caught this; assert it directly so it can't
    // silently regress.
    expect(firstUrl).not.toContain("page_size");
    expect(fetchImpl.mock.calls[0][1]?.headers?.Authorization).toBe(
      "Bearer test-token",
    );
  });

  it("throws EventbriteApiError on non-OK responses", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({}),
      text: async () => "bad token",
    });
    const client = new EventbriteClient({
      token: "bad",
      fetchImpl,
      pageDelayMs: 0,
    });
    await expect(client.getOrder("ord-1")).rejects.toBeInstanceOf(
      EventbriteApiError,
    );
  });

  it("resolveEventbriteToken reads documented env names", () => {
    expect(resolveEventbriteToken({})).toBeNull();
    expect(
      resolveEventbriteToken({ EVENTBRITE_API_TOKEN: " abc " }),
    ).toBe("abc");
    expect(
      resolveEventbriteToken({ EVENTBRITE_OAUTH_TOKEN: "xyz" }),
    ).toBe("xyz");
    expect(
      resolveEventbriteToken({ EVENTBRITE_PRIVATE_TOKEN: "pvt" }),
    ).toBe("pvt");
  });

  it("resolveEventbriteToken applies the documented precedence order", () => {
    expect(
      resolveEventbriteToken({
        EVENTBRITE_API_TOKEN: "api",
        EVENTBRITE_OAUTH_TOKEN: "oauth",
        EVENTBRITE_PRIVATE_TOKEN: "pvt",
      }),
    ).toBe("api");
    expect(
      resolveEventbriteToken({
        EVENTBRITE_OAUTH_TOKEN: "oauth",
        EVENTBRITE_PRIVATE_TOKEN: "pvt",
      }),
    ).toBe("oauth");
  });

  it("retries a transient 429 and succeeds without exhausting the budget", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "TOO MANY REQUESTS",
        json: async () => ({}),
        text: async () => '{"error":"HIT_RATE_LIMIT"}',
        headers: { get: () => "token:X 1999/2000 reset=5s" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ id: "ord-1" }),
        text: async () => "",
      });
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const client = new EventbriteClient({
      token: "test-token",
      fetchImpl,
      sleepImpl,
    });
    const order = await client.getOrder("ord-1");
    expect(order).toEqual({ id: "ord-1" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl).toHaveBeenCalledWith(2000);
  });

  it("gives up after maxRateLimitRetries and throws EventbriteRateLimitError with the parsed reset window", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "TOO MANY REQUESTS",
      json: async () => ({}),
      text: async () => '{"error":"HIT_RATE_LIMIT"}',
      headers: {
        get: () => "token:X 2000/2000 reset=1963s, key:Y 2000/2000 reset=1963s",
      },
    });
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const client = new EventbriteClient({
      token: "test-token",
      fetchImpl,
      sleepImpl,
      maxRateLimitRetries: 2,
    });
    const error = await client.getOrder("ord-1").catch((e) => e);
    expect(error).toBeInstanceOf(EventbriteRateLimitError);
    expect(error).toBeInstanceOf(EventbriteApiError);
    expect(error.resetSeconds).toBe(1963);
    expect(error.message).toMatch(/33 min/);
    // 1 initial attempt + 2 retries = 3 total fetch calls, 2 sleeps.
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleepImpl).toHaveBeenCalledTimes(2);
    expect(sleepImpl.mock.calls.map((c) => c[0])).toEqual([2000, 4000]);
  });

  it("does not retry non-429 errors — genuine errors still fail immediately", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "BAD REQUEST",
      json: async () => ({}),
      text: async () => '{"error":"ARGUMENTS_ERROR"}',
    });
    const sleepImpl = vi.fn();
    const client = new EventbriteClient({
      token: "test-token",
      fetchImpl,
      sleepImpl,
    });
    const error = await client.getOrder("ord-1").catch((e) => e);
    expect(error).toBeInstanceOf(EventbriteApiError);
    expect(error).not.toBeInstanceOf(EventbriteRateLimitError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl).not.toHaveBeenCalled();
  });

  describe("parseRateLimitResetSeconds", () => {
    // Earlier versions of this test in the published history show
    // EXAMPLETOKEN/EXAMPLEKEY placeholders where #1227 had pasted a real
    // Eventbrite header. That token is revoked: it authenticated in August
    // 2026, and Eventbrite rejected it as INVALID_AUTH on 2026-11-04.
    it("parses the reset= token out of an x-rate-limit header (shape copied from Eventbrite, values fake)", () => {
      expect(
        parseRateLimitResetSeconds(
          "token:EXAMPLETOKEN0000000A 2000/2000 reset=1963s, key:EXAMPLEKEY00000000 2000/2000 reset=1963s",
        ),
      ).toBe(1963);
    });

    it("returns null for missing or unparseable headers", () => {
      expect(parseRateLimitResetSeconds(null)).toBeNull();
      expect(parseRateLimitResetSeconds(undefined)).toBeNull();
      expect(parseRateLimitResetSeconds("no reset info here")).toBeNull();
    });
  });
});
