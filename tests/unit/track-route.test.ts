/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  encodeUtmTouch,
} from "@/lib/marketing-attribution";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  pageViewCreate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    pageView: { create: mocks.pageViewCreate },
  },
}));

import { POST } from "@/app/api/track/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pageViewCreate.mockResolvedValue({ id: "view-1" });
});

function request(body: Record<string, unknown>, cookies: string[]) {
  return new NextRequest("https://conference.example/api/track", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      "user-agent": "ConferenceOS browser test",
      cookie: cookies.join("; "),
    },
  });
}

describe("page-view attribution tracking", () => {
  it("records a stored last touch without extending its cookie lifetime", async () => {
    const response = await POST(
      request(
        { path: "/events/demo" },
        [
          `${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`,
          `${ATTRIBUTION_FIRST_COOKIE}=${encodeUtmTouch({ source: "newsletter" })}`,
          `${ATTRIBUTION_LAST_COOKIE}=${encodeUtmTouch({ source: "linkedin", medium: "social" })}`,
        ],
      ),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        visitorId: "visitor-1",
        utmSource: "linkedin",
        utmMedium: "social",
      }),
    });
  });

  it("refreshes first and last cookies only for a new UTM touch", async () => {
    const response = await POST(
      request(
        {
          path: "/events/demo",
          utm: { source: "google", medium: "cpc", campaign: "launch" },
        },
        [
          `${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`,
          `${ATTRIBUTION_FIRST_COOKIE}=${encodeUtmTouch({ source: "newsletter" })}`,
        ],
      ),
    );

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ATTRIBUTION_FIRST_COOKIE}=`);
    expect(setCookie).toContain(`${ATTRIBUTION_LAST_COOKIE}=`);
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "launch",
      }),
    });
  });

  it("persists allowlisted click-ID keys from the track body", async () => {
    const response = await POST(
      request(
        {
          path: "/events/demo/c/ops",
          eventSlug: "demo",
          clickIds: { gclid: "Cjw123", fbclid: "IwAR456", keyword: "ai+conf" },
        },
        [`${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`],
      ),
    );

    expect(response.status).toBe(204);
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        visitorId: "visitor-1",
        path: "/events/demo/c/ops",
        gclid: "Cjw123",
        fbclid: "IwAR456",
        keyword: "ai+conf",
      }),
    });
  });
});
