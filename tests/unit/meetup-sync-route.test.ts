/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncMeetupEvents: vi.fn(),
  requireAdminApi: vi.fn(),
}));

vi.mock("@/lib/meetup", () => ({
  syncMeetupEvents: mocks.syncMeetupEvents,
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
}));

import { GET, POST } from "@/app/api/meetup/sync/route";

const SENSITIVE_DETAIL =
  "fetch failed: https://internal.example/meetup?token=super-secret-abc";

const VALID_ICAL = "https://www.meetup.com/example-conf/events/ical/";

function makeRequest(method: "GET" | "POST" = "POST") {
  return new NextRequest("http://localhost/api/meetup/sync", { method });
}

describe("POST/GET /api/meetup/sync (#509)", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    // Authorized path: admin session ok (null = no auth error response).
    mocks.requireAdminApi.mockResolvedValue(null);
    process.env.MEETUP_ICAL_URL = VALID_ICAL;
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    delete process.env.MEETUP_ICAL_URL;
  });

  it("returns success payload when sync succeeds", async () => {
    mocks.syncMeetupEvents.mockResolvedValue({
      fetched: 2,
      upserted: 2,
      skipped: 0,
    });

    const res = await POST(makeRequest("POST"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      success: true,
      fetched: 2,
      upserted: 2,
      skipped: 0,
    });
    expect(mocks.syncMeetupEvents).toHaveBeenCalledWith(VALID_ICAL);
  });

  it("returns the auth response before reading the iCal configuration", async () => {
    delete process.env.MEETUP_ICAL_URL;
    const denied = NextResponse.json({ error: "unauthorized" }, { status: 401 });
    mocks.requireAdminApi.mockResolvedValue(denied);

    const res = await POST(makeRequest());

    expect(res.status).toBe(401);
    expect(mocks.syncMeetupEvents).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["a non-meetup host", "https://evil.example/events/ical/"],
    ["missing the trailing slash", "https://www.meetup.com/example-conf/events/ical"],
    ["an uppercase group", "https://www.meetup.com/Example-Conf/events/ical/"],
  ])("a %s MEETUP_ICAL_URL is 503 and does not sync", async (_label, value) => {
    if (value === undefined) delete process.env.MEETUP_ICAL_URL;
    else process.env.MEETUP_ICAL_URL = value;

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toEqual({
      success: false,
      error: "Meetup sync is not configured",
      code: "MEETUP_NOT_CONFIGURED",
    });
    expect(mocks.syncMeetupEvents).not.toHaveBeenCalled();
  });

  it("does not return raw err.message on sync failure (GET or POST)", async () => {
    mocks.syncMeetupEvents.mockRejectedValue(new Error(SENSITIVE_DETAIL));

    for (const handler of [POST, GET]) {
      const res = await handler(makeRequest(handler === GET ? "GET" : "POST"));
      const body = await res.json();
      const raw = JSON.stringify(body);

      expect(res.status).toBe(502);
      expect(body.success).toBe(false);
      expect(body.error).toBe("Meetup sync failed");
      expect(raw).not.toContain(SENSITIVE_DETAIL);
      expect(raw).not.toContain("super-secret-abc");
      expect(raw).not.toContain("internal.example");
    }

    expect(consoleErrorSpy).toHaveBeenCalled();
    const logged = consoleErrorSpy.mock.calls.flat();
    expect(
      logged.some((arg: unknown) => arg instanceof Error && arg.message === SENSITIVE_DETAIL)
    ).toBe(true);
  });

  it("returns a generic message when a non-Error is thrown", async () => {
    mocks.syncMeetupEvents.mockRejectedValue("string-leak-should-not-appear");

    const res = await POST(makeRequest());
    const body = await res.json();
    const raw = JSON.stringify(body);

    expect(res.status).toBe(502);
    expect(body).toEqual({ success: false, error: "Meetup sync failed" });
    expect(raw).not.toContain("string-leak-should-not-appear");
  });
});
