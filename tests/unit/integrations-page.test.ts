/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  buildIntegrationCatalog: vi.fn(),
  resolveEspBinding: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/lib/integrations/catalog", () => ({
  buildIntegrationCatalog: mocks.buildIntegrationCatalog,
}));
vi.mock("@/lib/site-integration-settings", () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

// Client inventory imports server actions; stub them for static render.
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/integrations/actions",
  () => ({
    setEventIntegrationEnabledAction: vi.fn(),
    saveEventIntegrationConfigAction: vi.fn(),
  }),
);

import IntegrationsPage from "../../src/app/(admin)/organizer/events/[slug]/integrations/page";
import IntegrationsInventory from "../../src/app/(admin)/organizer/events/[slug]/integrations/integrations-inventory";
import type { IntegrationCardDto } from "../../src/lib/integrations/catalog-shared";

const safeCard: IntegrationCardDto = {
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

const envCard: IntegrationCardDto = {
  id: "beehiiv",
  name: "Beehiiv",
  category: "ESP & Community",
  description: "Synchronize event contacts with a Beehiiv publication.",
  status: "not_configured",
  statusLabel: "Not configured",
  statusDetail: "No configuration is detected.",
  requiredEnv: ["BEEHIIV_API_KEY", "BEEHIIV_PUBLICATION_ID"],
  missingEnv: ["BEEHIIV_API_KEY", "BEEHIIV_PUBLICATION_ID"],
  enabledForEvent: false,
  capabilities: {
    configure: {
      mode: "in_app",
      label: "Configure event ESP",
      href: "/organizer/events/demo/esp",
    },
    test: { mode: "unavailable", label: "No in-app test" },
    toggle: {
      mode: "in_app",
      label: "Manage event toggle",
      href: "/organizer/events/demo/esp",
    },
  },
};

const mailchimpCard: IntegrationCardDto = {
  ...envCard,
  id: "mailchimp",
  name: "Mailchimp",
  description: "Synchronize event contacts with a Mailchimp audience.",
  requiredEnv: [
    "MAILCHIMP_API_KEY",
    "MAILCHIMP_SERVER_PREFIX",
    "MAILCHIMP_LIST_ID",
  ],
  missingEnv: [
    "MAILCHIMP_API_KEY",
    "MAILCHIMP_SERVER_PREFIX",
    "MAILCHIMP_LIST_ID",
  ],
};

const resendCard: IntegrationCardDto = {
  id: "resend",
  name: "Resend",
  category: "Communications",
  description: "Deliver transactional and organizer-authored email.",
  status: "connected",
  statusLabel: "Connected",
  statusDetail: "Required configuration is detected.",
  requiredEnv: ["RESEND_API_KEY"],
  missingEnv: [],
  enabledForEvent: null,
  capabilities: {
    configure: { mode: "deployment", label: "Manage in deployment" },
    test: { mode: "unavailable", label: "No in-app test" },
    toggle: { mode: "unavailable", label: "Deployment managed" },
  },
};

describe("integrations page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      name: "Demo Event",
      slug: "demo",
      espEnabled: false,
      espProvider: null,
      espListId: null,
      agentEnabled: true,
      slackIntegration: { enabled: true },
      discordIntegration: { enabled: false },
      integrations: [
        {
          integrationId: "resend",
          enabled: true,
          config: { fromEmail: "events@example.com" },
        },
      ],
    });
    mocks.buildIntegrationCatalog.mockReturnValue([safeCard]);
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: false,
      espProvider: null,
      espListId: null,
    });
  });

  it("authorizes with requireEventPermission before reading event state and selects no secret fields", async () => {
    const result = await IntegrationsPage({
      params: Promise.resolve({ slug: "demo" }),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo",
    });
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0],
    );
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: "demo" },
      select: {
        id: true,
        name: true,
        slug: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
        agentEnabled: true,
        slackIntegration: { select: { enabled: true } },
        discordIntegration: { select: { enabled: true } },
        integrations: {
          select: {
            integrationId: true,
            enabled: true,
            config: true,
          },
        },
      },
    });
    expect(JSON.stringify(mocks.eventFindUnique.mock.calls)).not.toMatch(
      /webhookUrl|webinarApiKey|stripe|secret/i,
    );
    expect(markup).toContain("Platform administrators only");
    expect(markup).toContain("Credentials stay in deployment");
    expect(markup).toContain("/organizer/admin/integrations");
    expect(markup).toContain("Communications");
    expect(markup).toContain("1 connected");
    // Sole visible category expands so Configure/Test links stay reachable.
    expect(markup).toContain("Slack status: Connected");
    expect(markup).toContain("/organizer/events/demo/settings?tab=slack");
    expect(markup).toContain("Configure");
    expect(markup).toContain('role="switch"');
  });

  it("stops before database or configuration access when authorization fails", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(
      IntegrationsPage({ params: Promise.resolve({ slug: "demo" }) }),
    ).rejects.toThrow("Unauthorized");
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo",
    });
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

describe("integrations inventory declutter", () => {
  it("renders category tabs, search, toggles, and configure without dumping env vars", () => {
    const markup = renderToStaticMarkup(
      createElement(IntegrationsInventory, {
        eventSlug: "demo",
        integrations: [safeCard, envCard, mailchimpCard, resendCard],
        enabledMap: { resend: true, slack: false },
        configMap: { resend: { fromEmail: "events@example.com" } },
      }),
    );

    expect(markup).toContain('role="tablist"');
    expect(markup).toContain("Search integrations");
    expect(markup).toContain("Filter by name, status, or variable");
    expect(markup).toContain("ESP &amp; Community");
    expect(markup).toContain("Communications");
    expect(markup).toContain("Beehiiv status: Not configured");
    expect(markup).toContain("Mailchimp status: Not configured");
    // Communications is collapsed by default (progressive disclosure) when ESP is open.
    // Slack + Resend both report connected in this fixture.
    expect(markup).toContain("2 connected");
    expect(markup).not.toContain("Slack status: Connected");
    expect(markup).toContain("Details");
    expect(markup).toContain("Deployment variables");
    // Env var names + verbose status live behind a closed <details> expander.
    expect(markup).toMatch(/<details[\s\S]*BEEHIIV_API_KEY/);
    expect(markup).not.toMatch(/<details open[\s\S]*BEEHIIV_API_KEY/);
    // Status detail is nested under Details, not a always-visible card paragraph.
    expect(markup).toMatch(
      /<details[\s\S]*No configuration is detected\.[\s\S]*<\/details>/,
    );
    expect(markup).not.toMatch(
      /line-clamp-2 text-xs leading-5 text-gray-500" title="No configuration is detected\."/,
    );
    // Every card exposes Configure + switch; secrets never appear as inputs.
    expect(markup).toContain("Configure");
    expect(markup).toContain('role="switch"');
    expect(markup).not.toMatch(/type="password"/i);
    expect(markup).not.toContain("sk_live_");
    expect(markup).not.toContain('name="apiKey"');
  });

  it("keeps F-18 ESP priority order Beehiiv then Mailchimp in the default open section", () => {
    const markup = renderToStaticMarkup(
      createElement(IntegrationsInventory, {
        eventSlug: "demo",
        integrations: [mailchimpCard, envCard],
      }),
    );

    const beehiivIndex = markup.indexOf("Beehiiv");
    const mailchimpIndex = markup.indexOf("Mailchimp");
    expect(beehiivIndex).toBeGreaterThan(-1);
    expect(mailchimpIndex).toBeGreaterThan(-1);
    expect(beehiivIndex).toBeLessThan(mailchimpIndex);
  });

  it("defaults ESP & Community open while collapsing other categories", () => {
    const markup = renderToStaticMarkup(
      createElement(IntegrationsInventory, {
        eventSlug: "demo",
        integrations: [safeCard, envCard],
      }),
    );

    // ESP section includes Beehiiv card content when open by default.
    expect(markup).toContain("Synchronize event contacts with a Beehiiv");
    // Communications (Slack) starts collapsed under progressive disclosure.
    expect(markup).toContain("Communications");
    expect(markup).not.toContain("Event notifications");
  });
});
