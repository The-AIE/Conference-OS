/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  EventbriteApiError,
  EventbriteClient,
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
  });
});
