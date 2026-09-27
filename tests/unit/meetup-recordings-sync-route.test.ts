/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncMeetupRecordings: vi.fn(),
  requireAdminApi: vi.fn(),
  enabled: vi.fn(),
}));

vi.mock("@/lib/meetup-recordings", async () => {
  const errors = await import("@/lib/meetup-recordings/source/errors.mjs");
  return {
    syncMeetupRecordings: mocks.syncMeetupRecordings,
    isMeetupRecordingsSyncEnabled: mocks.enabled,
    MEETUP_RECORDINGS_SYNC_ENV: "MEETUP_RECORDINGS_SYNC_ENABLED",
    describeError: errors.describeError,
  };
});

vi.mock("@/lib/db", () => ({ prisma: { tag: "prisma" } }));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
}));

import { GET, POST } from "@/app/api/meetup/recordings-sync/route";
import { ContentSyncError } from "@/lib/meetup-recordings/source/errors.mjs";

const SENSITIVE_DETAIL = "fetch failed: https://internal.example/feed?token=super-secret-abc";
const OK_RESULT = { dryRun: false, backfilled: [], added: [], unmatched: [] };

function makeRequest(method: "GET" | "POST" = "GET", query = "") {
  return new NextRequest(`http://localhost/api/meetup/recordings-sync${query}`, { method });
}

describe("GET/POST /api/meetup/recordings-sync", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdminApi.mockResolvedValue(null);
    mocks.enabled.mockReturnValue(true);
    mocks.syncMeetupRecordings.mockResolvedValue(OK_RESULT);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    consoleErrorSpy.mockRestore();
  });

  it("returns the sync result on success (GET and POST)", async () => {
    for (const handler of [GET, POST]) {
      const res = await handler(makeRequest(handler === GET ? "GET" : "POST"));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, enabled: true, ...OK_RESULT });
    }
    expect(mocks.syncMeetupRecordings).toHaveBeenCalledWith({ db: { tag: "prisma" }, dryRun: false });
  });

  it("passes ?dryRun=1 through as a dry run", async () => {
    await GET(makeRequest("GET", "?dryRun=1"));
    expect(mocks.syncMeetupRecordings).toHaveBeenCalledWith({ db: { tag: "prisma" }, dryRun: true });
  });

  it("does nothing until the deployment opts in", async () => {
    mocks.enabled.mockReturnValue(false);
    const res = await GET(makeRequest());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, enabled: false });
    expect(mocks.syncMeetupRecordings).not.toHaveBeenCalled();
  });

  it("returns the auth error untouched and never syncs when unauthorized", async () => {
    mocks.requireAdminApi.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
    expect(mocks.syncMeetupRecordings).not.toHaveBeenCalled();
  });

  it("a fetch/parse failure is a 502 with a code, never 'no recordings'", async () => {
    mocks.syncMeetupRecordings.mockRejectedValue(
      new ContentSyncError("FEED_STATUS", { source: "youtube", status: 500 }),
    );
    const res = await GET(makeRequest());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      success: false,
      error: "Meetup recordings sync failed",
      code: "FEED_STATUS",
    });
  });

  it("never echoes an unexpected error's message", async () => {
    mocks.syncMeetupRecordings.mockRejectedValue(new Error(SENSITIVE_DETAIL));
    const res = await POST(makeRequest("POST"));
    const raw = JSON.stringify(await res.json());
    expect(res.status).toBe(502);
    expect(raw).toContain("INTERNAL_ERROR");
    expect(raw).not.toContain("super-secret-abc");
    expect(raw).not.toContain("internal.example");
  });
});
