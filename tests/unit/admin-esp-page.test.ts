/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eventFindMany: vi.fn(),
  getBeehiivApiKeyStatus: vi.fn(),
  getBeehiivEnvConnectionStatus: vi.fn(),
  getSiteIntegrationSettingsForAdmin: vi.fn(),
  SiteEspSettingsClient: vi.fn(
    (props: {
      mode: string;
      initial?: unknown;
      divergenceGroups?: Array<{ hasWebinarApiKey: boolean }>;
    }) =>
      createElement(
        "div",
        { "data-testid": "site-esp-client" },
        `mode=${props.mode}`,
      ),
  ),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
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

vi.mock("@/lib/site-integration-settings", () => ({
  getSiteIntegrationSettingsForAdmin: mocks.getSiteIntegrationSettingsForAdmin,
  espConfigFingerprintKey: (fp: { espListId: string | null }) =>
    `fp:${fp.espListId}`,
}));

vi.mock(
  "../../src/app/(admin)/organizer/admin/esp/site-esp-settings-client",
  () => ({
    default: (props: {
      mode: string;
      initial?: unknown;
      divergenceGroups?: Array<{ hasWebinarApiKey: boolean }>;
    }) => mocks.SiteEspSettingsClient(props),
  }),
);

import AdminEspPage from "../../src/app/(admin)/organizer/admin/esp/page";

describe("Site Admin ESP hub (#728 / #658)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.getBeehiivApiKeyStatus.mockReturnValue({
      configured: true,
      label: "API key: configured via deployment environment",
    });
    mocks.getBeehiivEnvConnectionStatus.mockReturnValue("connected");
    mocks.getSiteIntegrationSettingsForAdmin.mockResolvedValue({
      status: "ready",
      autoBackfilled: false,
      settings: {
        id: "sis_1",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_demo",
        webinarApiKeyConfigured: true,
        webinarApiKeyLast4: "wkey",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    mocks.eventFindMany.mockResolvedValue([
      {
        id: "evt_1",
        name: "AI Space Jam",
        slug: "ai-space-jam",
        status: "PUBLISHED",
        startDate: new Date("2026-06-01"),
      },
    ]);
  });

  it("requires admin before loading site settings", async () => {
    const result = await AdminEspPage();
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getSiteIntegrationSettingsForAdmin.mock.invocationCallOrder[0],
    );
    expect(markup).toContain("ESP (email service providers)");
    expect(markup).toContain("AI Space Jam");
    expect(markup).toContain("/organizer/events/ai-space-jam/esp");
    expect(markup).toContain("deployment-wide");
    // Never dump secret material (full webinar key).
    expect(markup).not.toMatch(/bh_live_|sk_live_|whsec_/i);
  });

  it("stops before database access when authorization fails", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(AdminEspPage()).rejects.toThrow("Unauthorized");
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
    expect(mocks.getSiteIntegrationSettingsForAdmin).not.toHaveBeenCalled();
  });

  it("never selects webinarApiKey on the event list query", async () => {
    await AdminEspPage();

    expect(mocks.eventFindMany).toHaveBeenCalledWith({
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        startDate: true,
      },
    });
    expect(JSON.stringify(mocks.eventFindMany.mock.calls)).not.toMatch(
      /webinarApiKey|apiKey|webhook|secret|token/i,
    );
  });

  it("surfaces divergence mode without auto-picking", async () => {
    mocks.getSiteIntegrationSettingsForAdmin.mockResolvedValue({
      status: "divergent",
      autoBackfilled: false,
      settings: null,
      groups: [
        {
          fingerprint: {
            espEnabled: true,
            espProvider: "BEEHIIV",
            espListId: "pub_a",
            hasWebinarApiKey: false,
          },
          events: [{ id: "1", slug: "a", name: "A" }],
          webinarApiKeyPlain: null,
        },
        {
          fingerprint: {
            espEnabled: true,
            espProvider: "BEEHIIV",
            espListId: "pub_b",
            hasWebinarApiKey: true,
          },
          events: [{ id: "2", slug: "b", name: "B" }],
          webinarApiKeyPlain: null,
        },
      ],
    });

    const result = await AdminEspPage();
    renderToStaticMarkup(result);

    expect(mocks.SiteEspSettingsClient).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "divergent" }),
    );
    const props = mocks.SiteEspSettingsClient.mock.calls[0]![0] as {
      mode: string;
      initial?: unknown;
      divergenceGroups?: Array<{ hasWebinarApiKey: boolean }>;
    };
    expect(props.divergenceGroups).toHaveLength(2);
    // Client props must not carry plaintext keys.
    expect(JSON.stringify(props)).not.toMatch(/secret|whsec|enc:v1/i);
  });
});
