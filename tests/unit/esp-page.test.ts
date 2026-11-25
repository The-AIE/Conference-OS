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
  espSyncFindMany: vi.fn(),
  registrationQuestionFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  resolveEspBinding: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  EspDashboard: vi.fn(
    (props: {
      stats: {
        totalRegistrations: number;
        syncedRegistrations: number;
        unsyncedRegistrations: number;
      };
      apiKeyConfigured?: boolean;
      apiKeyLabel?: string;
      initialConnectionStatus?: string;
    }) =>
      createElement(
        "div",
        { "data-testid": "esp-dashboard" },
        `total=${props.stats.totalRegistrations} synced=${props.stats.syncedRegistrations} unsynced=${props.stats.unsyncedRegistrations}`,
      ),
  ),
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
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    espSync: { findMany: mocks.espSyncFindMany },
    registrationQuestion: { findMany: mocks.registrationQuestionFindMany },
    eventIntegration: { findUnique: mocks.eventIntegrationFindUnique },
  },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/esp/esp-dashboard",
  () => ({
    default: mocks.EspDashboard,
  }),
);
vi.mock("@/lib/site-integration-settings", () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

import EspPage from "../../src/app/(admin)/organizer/events/[slug]/esp/page";

describe("ESP page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt_cuid_abc123",
      name: "Demo Event",
      slug: "demo-event",
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "list-1",
      registrations: [
        { id: "r1", espSynced: true },
        { id: "r2", espSynced: false },
      ],
    });
    mocks.espSyncFindMany.mockResolvedValue([]);
    mocks.registrationQuestionFindMany.mockResolvedValue([]);
    mocks.eventIntegrationFindUnique.mockResolvedValue(null);
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "list-1",
    });
  });

  it("requires admin before reading event state (#728)", async () => {
    const result = await EspPage({
      params: Promise.resolve({ slug: "demo-event" }),
    });
    renderToStaticMarkup(result);

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0],
    );
  });

  it("stops before database access when authorization fails (#728)", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(
      EspPage({ params: Promise.resolve({ slug: "demo-event" }) }),
    ).rejects.toThrow("Unauthorized");
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventSlug: "demo-event",
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.espSyncFindMany).not.toHaveBeenCalled();
  });

  it("queries recent EspSync rows by event cuid id, not slug", async () => {
    const result = await EspPage({
      params: Promise.resolve({ slug: "demo-event" }),
    });
    renderToStaticMarkup(result);

    expect(mocks.espSyncFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: "evt_cuid_abc123" },
        orderBy: { syncedAt: "desc" },
        take: 10,
      }),
    );
    const call = mocks.espSyncFindMany.mock.calls[0]?.[0] as {
      where: { eventId: string };
    };
    expect(call.where.eventId).toBe("evt_cuid_abc123");
    expect(call.where.eventId).not.toBe("demo-event");
  });

  it("passes real sync stats derived from registration.espSynced", async () => {
    const result = await EspPage({
      params: Promise.resolve({ slug: "demo-event" }),
    });
    const markup = renderToStaticMarkup(result);

    expect(mocks.EspDashboard).toHaveBeenCalledWith(
      expect.objectContaining({
        stats: {
          totalRegistrations: 2,
          syncedRegistrations: 1,
          unsyncedRegistrations: 1,
        },
        apiKeyConfigured: expect.any(Boolean),
        apiKeyLabel: expect.stringMatching(/^API key: /),
        initialConnectionStatus: expect.stringMatching(
          /^(connected|not_configured|error)$/,
        ),
      }),
      undefined,
    );
    expect(markup).toContain("total=2");
    expect(markup).toContain("synced=1");
    expect(markup).toContain("unsynced=1");
  });

  it("passes only env-gated key status labels, never a key value", async () => {
    const result = await EspPage({
      params: Promise.resolve({ slug: "demo-event" }),
    });
    renderToStaticMarkup(result);

    const props = mocks.EspDashboard.mock.calls[0]?.[0] as {
      apiKeyConfigured: boolean;
      apiKeyLabel: string;
    };
    expect(props.apiKeyLabel).toMatch(
      /^API key: (configured via deployment environment|not configured)$/,
    );
    expect(JSON.stringify(props)).not.toMatch(/bh_|sk_|api[_-]?key\s*[:=]/i);
  });

  it("returns not-found when the event is missing", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);

    await expect(
      EspPage({ params: Promise.resolve({ slug: "missing" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.espSyncFindMany).not.toHaveBeenCalled();
  });
});
