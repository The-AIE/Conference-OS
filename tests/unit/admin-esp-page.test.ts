/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindMany: vi.fn(),
  getBeehiivApiKeyStatus: vi.fn(),
  getBeehiivEnvConnectionStatus: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
  },
}));

vi.mock("@/lib/esp/beehiiv-connection", () => ({
  getBeehiivApiKeyStatus: mocks.getBeehiivApiKeyStatus,
  getBeehiivEnvConnectionStatus: mocks.getBeehiivEnvConnectionStatus,
}));

import AdminEspPage from "../../src/app/(admin)/organizer/admin/esp/page";

describe("Site Admin ESP hub (#728)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.getBeehiivApiKeyStatus.mockReturnValue({
      configured: true,
      label: "API key: configured via deployment environment",
    });
    mocks.getBeehiivEnvConnectionStatus.mockReturnValue("connected");
    mocks.eventFindMany.mockResolvedValue([
      {
        id: "evt_1",
        name: "AI Space Jam",
        slug: "ai-space-jam",
        status: "PUBLISHED",
        startDate: new Date("2026-06-01"),
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_demo",
      },
      {
        id: "evt_2",
        name: "Other Event",
        slug: "other",
        status: "DRAFT",
        startDate: new Date("2026-07-01"),
        espEnabled: false,
        espProvider: null,
        espListId: null,
      },
    ]);
  });

  it("requires admin before listing events", async () => {
    const result = await AdminEspPage();
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindMany.mock.invocationCallOrder[0],
    );
    expect(markup).toContain("ESP (email service providers)");
    expect(markup).toContain("AI Space Jam");
    expect(markup).toContain("/organizer/events/ai-space-jam/esp");
    expect(markup).toContain("API key: configured via deployment environment");
    expect(markup).toContain("1 enabled · 2 events");
    // Never dump secret material.
    expect(markup).not.toMatch(/bh_live_|sk_live_/i);
  });

  it("stops before database access when authorization fails", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(AdminEspPage()).rejects.toThrow("Unauthorized");
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it("selects only non-secret event ESP fields", async () => {
    await AdminEspPage();

    expect(mocks.eventFindMany).toHaveBeenCalledWith({
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        startDate: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
      },
    });
    expect(JSON.stringify(mocks.eventFindMany.mock.calls)).not.toMatch(
      /apiKey|webhook|secret|token/i,
    );
  });
});
