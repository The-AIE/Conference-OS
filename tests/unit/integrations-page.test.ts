/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  buildIntegrationCatalog: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/db", () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/lib/integrations/catalog", () => ({
  INTEGRATION_CATEGORIES: ["Communications"],
  buildIntegrationCatalog: mocks.buildIntegrationCatalog,
}));

import IntegrationsPage from "../../src/app/(admin)/organizer/events/[slug]/integrations/page";

const safeCard = {
  id: "slack",
  name: "Slack",
  category: "Communications",
  description: "Event notifications",
  status: "connected",
  statusLabel: "Connected",
  statusDetail: "A saved webhook is configured.",
  requiredEnv: [],
  missingEnv: [],
  enabledForEvent: true,
  capabilities: {
    configure: {
      mode: "in_app",
      label: "Configure Slack",
      href: "/organizer/events/demo/settings?tab=slack",
    },
    test: {
      mode: "in_app",
      label: "Test in settings",
      href: "/organizer/events/demo/settings?tab=slack",
    },
    toggle: {
      mode: "in_app",
      label: "Manage event toggle",
      href: "/organizer/events/demo/settings?tab=slack",
    },
  },
};

describe("integrations page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({
      name: "Demo Event",
      slug: "demo",
      espEnabled: false,
      espProvider: null,
      espListId: null,
      agentEnabled: true,
      slackIntegration: { enabled: true },
    });
    mocks.buildIntegrationCatalog.mockReturnValue([safeCard]);
  });

  it("authorizes before reading event state and selects no secret fields", async () => {
    const result = await IntegrationsPage({
      params: Promise.resolve({ slug: "demo" }),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0],
    );
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: "demo" },
      select: {
        name: true,
        slug: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
        agentEnabled: true,
        slackIntegration: { select: { enabled: true } },
      },
    });
    expect(JSON.stringify(mocks.eventFindUnique.mock.calls)).not.toMatch(
      /webhookUrl|webinarApiKey|stripe|secret/i,
    );
    expect(markup).toContain("limited to platform administrators");
    expect(markup).toContain("Credentials stay in deployment");
    expect(markup).toContain("Slack status: Connected");
    expect(markup).toContain("/organizer/events/demo/settings?tab=slack");
  });

  it("stops before database or configuration access when authorization fails", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(
      IntegrationsPage({ params: Promise.resolve({ slug: "demo" }) }),
    ).rejects.toThrow("Unauthorized");
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.buildIntegrationCatalog).not.toHaveBeenCalled();
  });

  it("returns the not-found boundary for an unknown event", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);

    await expect(
      IntegrationsPage({ params: Promise.resolve({ slug: "missing" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.buildIntegrationCatalog).not.toHaveBeenCalled();
  });
});
