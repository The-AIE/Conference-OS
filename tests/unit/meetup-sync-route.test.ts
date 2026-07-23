/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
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

function makeRequest(method: "GET" | "POST" = "POST") {
  return new NextRequest("http://localhost/api/meetup/sync", { method });
}

describe("POST/GET /api/meetup/sync (#509)", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    // Authorized path: admin session ok (null = no auth error response).
    mocks.requireAdminApi.mockResolvedValue(null);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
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
