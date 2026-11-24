/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eventFindMany: vi.fn(),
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
  prisma: { event: { findMany: mocks.eventFindMany } },
}));

import AdminIntegrationsHubPage from "../../src/app/(admin)/organizer/admin/integrations/page";

describe("admin integrations hub (#730)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindMany.mockResolvedValue([
      {
        id: "evt_1",
        name: "AI Space Jam",
        slug: "ai-space-jam",
        startDate: new Date("2026-06-01"),
        status: "PUBLISHED",
        slackIntegration: { enabled: true },
        discordIntegration: null,
      },
    ]);
  });

  it("requires admin before listing events", async () => {
    const result = await AdminIntegrationsHubPage();
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindMany.mock.invocationCallOrder[0],
    );
    expect(markup).toContain("Integrations");
    expect(markup).toContain("AI Space Jam");
    expect(markup).toContain("/organizer/events/ai-space-jam/integrations");
    expect(markup).toContain("/organizer/admin");
    expect(markup).toMatch(/Slack.*Discord connection status/);
    expect(markup).toContain("Enabled");
    // Never render webhook credentials.
    expect(markup).not.toMatch(/hooks\.slack\.com|webhookUrl|discord\.com\/api\/webhooks/i);
  });

  it("selects only non-secret slack/discord status fields", async () => {
    await AdminIntegrationsHubPage();
    expect(mocks.eventFindMany).toHaveBeenCalledWith({
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        slug: true,
        startDate: true,
        status: true,
        slackIntegration: { select: { enabled: true } },
        discordIntegration: { select: { enabled: true } },
      },
    });
    expect(JSON.stringify(mocks.eventFindMany.mock.calls)).not.toMatch(
      /webhookUrl|webinarApiKey|token|secret/i,
    );
  });

  it("fails closed without reading events when not admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(AdminIntegrationsHubPage()).rejects.toThrow("Unauthorized");
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it("shows empty state when there are no events", async () => {
    mocks.eventFindMany.mockResolvedValue([]);
    const markup = renderToStaticMarkup(await AdminIntegrationsHubPage());
    expect(markup).toContain("No events yet");
    expect(markup).toContain("/organizer/events/new");
  });
});

describe("site admin landing surfaces Integrations (#730)", () => {
  it("links Integrations under Available now and drops Planned Global integrations", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/admin/page.tsx",
      "utf8",
    );
    expect(source).toContain('href="/organizer/admin/integrations"');
    expect(source).toContain("Integrations");
    expect(source).not.toContain("Global integrations");
  });
});

describe("organizer nav no longer registers Integrations (#730)", () => {
  it("generated barrel and shell omit integrations segment", async () => {
    const generated = await readFile(
      "src/app/(admin)/organizer/_nav/generated.ts",
      "utf8",
    );
    expect(generated).not.toMatch(/integrations\.nav/);
    expect(generated).not.toMatch(/\bintegrations\b/);

    const { ORGANIZER_NAV_REGISTRATIONS } = await import(
      "../../src/app/(admin)/organizer/_nav/generated"
    );
    expect(
      ORGANIZER_NAV_REGISTRATIONS.some((r) => r.segment === "integrations"),
    ).toBe(false);
    expect(
      ORGANIZER_NAV_REGISTRATIONS.some((r) => r.name === "Integrations"),
    ).toBe(false);
  });
});
